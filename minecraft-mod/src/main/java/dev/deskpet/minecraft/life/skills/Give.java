package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.god.GodWorldService;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import java.util.function.Predicate;
import net.minecraft.item.ItemStack;

/** Walk up to the owner and hand them something she carries. */
public final class Give implements Skill {
    private final Predicate<ItemStack> items;
    private final String label;
    private final int count;
    private int ticks;

    public Give(Predicate<ItemStack> items, String label, int count) {
        this.items = items;
        this.label = label;
        this.count = Math.max(1, Math.min(64 * 9, count));
    }

    @Override public String name() { return "give"; }

    @Override
    public Outcome start(HerBody body) {
        int carried = body.hands.count(items);
        if (carried < count) return Outcome.material(label, count, carried);
        var owner = GodWorldService.owner(body.getWorld().getServer());
        if (owner == null || !owner.isAlive() || owner.isSpectator() || owner.getWorld() != body.getWorld()) return Outcome.fail("target", "owner_away");
        return Outcome.RUNNING;
    }

    @Override
    public Outcome tick(HerBody body) {
        var owner = GodWorldService.owner(body.getWorld().getServer());
        if (owner == null || !owner.isAlive() || owner.isSpectator() || owner.getWorld() != body.getWorld()) { body.navigator.cancel(); return Outcome.fail("target", "owner_away"); }
        if (++ticks > 1200) return Outcome.fail("target", "owner_unreachable");
        if (owner.squaredDistanceTo(body) <= 2.8 * 2.8 && body.canSee(owner)) {
            body.navigator.cancel();
            body.hands.aimAt(owner.getEyePos().add(0, -0.6, 0));
            int given = body.hands.handOver(owner, items, count);
            var facts = new JsonObject();
            facts.addProperty("given", given);
            facts.addProperty("item", label);
            return Outcome.ok(given > 0, facts);
        }
        if (!body.navigator.active() || ticks % 40 == 0) {
            Outcome walk = body.navigator.start(owner.getBlockPos(), 2.2);
            if (walk.failed()) return walk;
        }
        body.navigator.tick();
        return Outcome.RUNNING;
    }
}
