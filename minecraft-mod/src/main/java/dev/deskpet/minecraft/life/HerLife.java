package dev.deskpet.minecraft.life;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.deskpet.minecraft.DeskPetMod;
import dev.deskpet.minecraft.god.GodWorldService;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.fabric.api.event.player.PlayerBlockBreakEvents;
import net.fabricmc.fabric.api.message.v1.ServerMessageEvents;
import net.minecraft.entity.Entity;
import net.minecraft.registry.Registries;
import net.minecraft.server.MinecraftServer;

/**
 * Runs her one current skill each server tick and reports what happens to her body: finished skills,
 * danger, death and coming back. Deciding what to do next is the brain's job, in DeskPet.
 */
public final class HerLife {
    private static final int MAX_SKILL_TICKS = 20 * 60 * 30;
    private record Task(String id, Skill skill, int started, MinecraftServer server) {}

    private static Task current;
    private static boolean wasAlive = true;
    private static float lastHealth = -1;
    private static int lastDanger = -1000;
    private static String lastDangerKey = "";

    private HerLife() {}

    public static void init() {
        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            current = null; wasAlive = true; lastHealth = -1;
            // She comes back when DeskPet's brain asks for her, never on her own: the older helper may be using her name.
            OwnerBlocks.load(server);
        });
        ServerLifecycleEvents.SERVER_STOPPING.register(server -> {
            HerBody body = HerPresence.find(server);
            if (current != null && body != null) current.skill().stop(body);
            current = null;
            OwnerBlocks.save();
        });
        ServerTickEvents.END_SERVER_TICK.register(HerLife::tick);
        PlayerBlockBreakEvents.AFTER.register((world, player, pos, state, entity) -> {
            OwnerBlocks.removed(pos);
            if (world instanceof net.minecraft.server.world.ServerWorld serverWorld
                && state.hasBlockEntity())
                FurnaceWork.release(serverWorld, pos);
        });
        net.fabricmc.fabric.api.event.player.UseBlockCallback.EVENT.register((player, world, hand, hit) -> {
            if (!(player instanceof HerBody) && world instanceof net.minecraft.server.world.ServerWorld serverWorld
                && world.getBlockState(hit.getBlockPos()).hasBlockEntity())
                FurnaceWork.release(serverWorld, hit.getBlockPos());
            return net.minecraft.util.ActionResult.PASS;
        });
        ServerMessageEvents.CHAT_MESSAGE.register((message, sender, parameters) -> {
            if (!GodWorldService.isOwner(sender)) return;
            var event = new JsonObject();
            event.addProperty("type", "chat");
            event.addProperty("from", sender.getGameProfile().getName());
            String text = message.getContent().getString();
            event.addProperty("text", text.length() > 256 ? text.substring(0, 256) : text);
            emit(event);
        });
        GodWorldService.listener = event -> {
            if ("her".equals(event.has("actor") ? event.get("actor").getAsString() : "")) return;
            var wrapped = new JsonObject();
            wrapped.addProperty("type", "world");
            wrapped.add("event", event);
            emit(wrapped);
        };
    }

    public static JsonObject hutProgress(net.minecraft.server.world.ServerWorld world) {
        return current != null && current.skill() instanceof dev.deskpet.minecraft.life.skills.BuildHut hut ? hut.liveProgress(world) : null;
    }

    static int constructionChanges() {
        if (current == null) return 0;
        if (current.skill() instanceof dev.deskpet.minecraft.life.skills.BuildHut hut) return hut.changes();
        if (current.skill() instanceof dev.deskpet.minecraft.life.skills.Renovate upgrade) return upgrade.changes();
        if (current.skill() instanceof dev.deskpet.minecraft.life.skills.BuildPen pen) return pen.changes();
        return 0;
    }

    static boolean covered(HerBody body) {
        return current != null && current.skill() instanceof dev.deskpet.minecraft.life.skills.DigIn shelter && shelter.covered(body);
    }

    static boolean exiting(HerBody body) {
        return current != null && current.skill() instanceof dev.deskpet.minecraft.life.skills.DigIn shelter && shelter.exiting(body);
    }

    static JsonObject currentMine(HerBody body) {
        return current != null && current.skill() instanceof dev.deskpet.minecraft.life.skills.ProspectIron shift
            ? shift.facts(body, "working") : null;
    }

    public static String currentTaskId() { return current == null ? null : current.id(); }
    public static String currentSkill() { return current == null ? null : current.skill().name(); }

    public static void start(MinecraftServer server, String id, Skill skill) {
        HerBody body = HerPresence.find(server);
        if (body == null || !body.isAlive()) throw new IllegalStateException("她现在不在世界里");
        if (current != null) {
            current.skill().stop(body);
            finish(Outcome.fail("interrupted", "replaced"));
        }
        current = new Task(id, skill, server.getTicks(), server);
        if (body.heat.tick(body, () -> finish(Outcome.fail("interrupted", "heat")))) return;
        Outcome first;
        try { first = skill.start(body); }
        catch (RuntimeException failure) { DeskPetMod.LOGGER.warn("Her skill {} failed to start", skill.name(), failure); first = Outcome.fail("environment", "skill_error"); }
        if (!first.running()) { skill.stop(body); finish(first); }
    }

    public static boolean cancel(MinecraftServer server, String reason) {
        if (current == null) return false;
        HerBody body = HerPresence.find(server);
        if (body != null) current.skill().stop(body);
        finish(Outcome.fail("interrupted", reason));
        return true;
    }

    private static void finish(Outcome outcome) {
        if (current == null) return;
        var event = new JsonObject();
        event.addProperty("type", "done");
        event.addProperty("taskId", current.id());
        event.addProperty("skill", current.skill().name());
        event.addProperty("elapsedTicks", Math.max(0, current.server().getTicks() - current.started()));
        event.add("outcome", outcome.toJson());
        current = null;
        emit(event);
    }

    private static void tick(MinecraftServer server) {
        if (GodWorldService.herUuid() == null) return;
        HerPresence.tick(server);
        if (server.getTicks() % 600 == 0) OwnerBlocks.save();
        HerBody body = HerPresence.find(server);
        if (body == null) {
            if (current != null) finish(Outcome.fail("interrupted", "body_unavailable"));
            return;
        }
        boolean alive = body.isAlive() && body.getHealth() > 0;
        if (!alive && wasAlive) died(body);
        if (alive && !wasAlive) {
            var event = new JsonObject();
            event.addProperty("type", "respawned");
            event.addProperty("tick", body.getWorld().getTime());
            event.add("at", Things.pos(body.getBlockPos()));
            emit(event);
            lastHealth = body.getHealth();
        }
        wasAlive = alive;
        if (!alive) return;
        if (body.heat.tick(body, () -> cancel(server, "heat"))) {
            if (server.getTicks() % 10 == 0) watchDanger(server, body);
            return;
        }
        if (server.getTicks() % 40 == 0 && (current == null || !Wardrobe.BUSY.contains(current.skill().name()))) Wardrobe.wearBest(body);
        if (current != null) {
            Outcome outcome;
            try {
                outcome = server.getTicks() - current.started() > MAX_SKILL_TICKS ? Outcome.fail("target", "took_too_long") : current.skill().tick(body);
            } catch (RuntimeException failure) {
                DeskPetMod.LOGGER.warn("Her skill {} failed", current.skill().name(), failure);
                outcome = Outcome.fail("environment", "skill_error");
            }
            if (!outcome.running()) { current.skill().stop(body); finish(outcome); }
        }
        if (server.getTicks() % 10 == 0) watchDanger(server, body);
    }

    private static void died(HerBody body) {
        var source = body.getRecentDamageSource();
        if (current != null) { current.skill().stop(body); finish(Outcome.fail("interrupted", "died")); }
        var event = new JsonObject();
        event.addProperty("type", "died");
        event.addProperty("cause", source == null ? "unknown" : source.getName());
        Entity attacker = source == null ? null : source.getAttacker();
        if (attacker != null) event.addProperty("attacker", Registries.ENTITY_TYPE.getId(attacker.getType()).toString());
        event.addProperty("message", body.getDamageTracker().getDeathMessage().getString());
        event.add("at", Things.pos(body.getBlockPos()));
        event.addProperty("dimension", body.getWorld().getRegistryKey().getValue().toString());
        emit(event);
    }

    private static void watchDanger(MinecraftServer server, HerBody body) {
        var threats = Things.threats(body, 10);
        float health = body.getHealth();
        float loss = lastHealth - health;
        boolean hurt = lastHealth >= 0 && loss > 0.01f;
        lastHealth = health;
        threats.removeIf(entity -> !Things.isCreeper(entity) && entity.squaredDistanceTo(body) > 64 && !hurt);
        boolean lowAir = body.isSubmergedInWater() && body.getAir() <= 220;
        if (threats.isEmpty() && !hurt && !lowAir) return;
        // The same creature rounding a corner or closing the gap needs a fresh decision.
        // Do not suppress that change for the entire five-second quiet period.
        String key = threats.stream().map(entity -> {
            if (!(entity instanceof net.minecraft.entity.mob.CreeperEntity creeper)) return entity.getUuidAsString();
            double d = creeper.squaredDistanceTo(body);
            return creeper.getUuidAsString() + (creeper.canSee(body) ? 'v' : 'h') + (d < 16 ? 3 : d < 36 ? 2 : d < 64 ? 1 : 0);
        }).sorted().reduce("", String::concat);
        if (lowAir) key += ":air";
        if (!hurt && key.equals(lastDangerKey) && server.getTicks() - lastDanger < (lowAir ? 30 : 100)) return;
        lastDanger = server.getTicks();
        lastDangerKey = key;
        var event = new JsonObject();
        event.addProperty("type", "danger");
        event.addProperty("health", health);
        event.addProperty("hurt", hurt);
        event.addProperty("tick", body.getWorld().getTime());
        if (lowAir) event.addProperty("lowAir", true);
        var source = body.getRecentDamageSource();
        if (hurt) event.addProperty("loss", loss);
        if (hurt && source != null) {
            event.addProperty("cause", source.getName());
            Entity attacker = source.getAttacker();
            if (attacker != null) event.addProperty("attacker", Registries.ENTITY_TYPE.getId(attacker.getType()).toString());
        }
        var list = new JsonArray();
        for (Entity threat : threats) {
            var item = new JsonObject();
            item.addProperty("type", Registries.ENTITY_TYPE.getId(threat.getType()).toString());
            item.addProperty("distance", Math.round(Math.sqrt(threat.squaredDistanceTo(body)) * 10) / 10.0);
            list.add(item);
        }
        event.add("threats", list);
        if (current != null) event.addProperty("during", current.skill().name());
        emit(event);
    }

    static void emit(JsonObject event) {
        DeskPetMod.LOGGER.info("DeskPet life event {}", event);
    }
}
