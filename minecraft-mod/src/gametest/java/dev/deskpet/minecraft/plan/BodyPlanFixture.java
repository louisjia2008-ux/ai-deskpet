package dev.deskpet.minecraft.plan;

import com.google.gson.JsonObject;
import com.mojang.authlib.GameProfile;
import dev.deskpet.minecraft.WorldIdentity;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.LifeChannel;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.wand.PlanCompiler;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.function.Supplier;
import net.minecraft.network.packet.c2s.common.SyncedClientOptions;

/** Per-call configuration isolation for parallel GameTests; no production authorization bypass. */
public final class BodyPlanFixture {
    private static final Field CONFIG;
    private static final Method DISPATCH;
    static {
        try {
            CONFIG = PlanService.class.getDeclaredField("config");
            CONFIG.setAccessible(true);
            DISPATCH = LifeChannel.class.getDeclaredMethod("skill", HerBody.class, String.class, JsonObject.class);
            DISPATCH.setAccessible(true);
        } catch (ReflectiveOperationException error) { throw new ExceptionInInitializerError(error); }
    }

    private BodyPlanFixture() {}

    private static UUID owner(HerBody body) {
        return UUID.nameUUIDFromBytes(("PlanOwner:" + body.getUuidAsString()).getBytes(StandardCharsets.UTF_8));
    }

    private static <T> T scope(HerBody body, Supplier<T> action) {
        try {
            Object previous = CONFIG.get(null);
            CONFIG.set(null, new PlanConfig(true, owner(body), body.getUuid(), body.getGameProfile().getName()));
            try { return action.get(); }
            finally { CONFIG.set(null, previous); }
        } catch (IllegalAccessException error) { throw new IllegalStateException(error); }
    }

    public static UUID approve(HerBody body, JsonObject supplied) {
        return scope(body, () -> {
            var document = supplied.deepCopy();
            document.addProperty("ownerUuid", owner(body).toString());
            document.addProperty("botUuid", body.getUuidAsString());
            document.addProperty("worldId", WorldIdentity.get(body.getWorld()).toString());
            document.addProperty("dimension", body.getWorld().getRegistryKey().getValue().toString());
            document.remove("planHash");
            document.addProperty("planHash", PlanCompiler.sha256(document));
            var player = new HerBody(body.getWorld().getServer(), body.getWorld(),
                new GameProfile(owner(body), "PlanOwner"), SyncedClientOptions.createDefault());
            PlanService.preview(player, document);
            UUID id = UUID.fromString(document.get("planId").getAsString());
            String result = PlanService.confirm(player, id);
            var plan = PlanStore.get(body.getWorld().getServer()).plans.get(id);
            if (plan == null || plan.status != SurveyPlan.Status.CONFIRMED) {
                throw new IllegalStateException("Real plan approval failed: " + result);
            }
            return id;
        });
    }

    public static JsonObject status(HerBody body) {
        return scope(body, () -> PlanService.bodyStatus(body.getWorld().getServer(), body).getAsJsonObject());
    }

    public static Skill scoped(HerBody body, Skill skill) {
        return new Skill() {
            @Override public String name() { return skill.name(); }
            @Override public Outcome start(HerBody ignored) { return scope(body, () -> skill.start(body)); }
            @Override public Outcome tick(HerBody ignored) { return scope(body, () -> skill.tick(body)); }
            @Override public void stop(HerBody ignored) { scope(body, () -> { skill.stop(body); return null; }); }
        };
    }

    /** Exercise the same argument decoder used by actual body requests. */
    public static Skill dispatch(HerBody body, String name, JsonObject args) {
        try {
            return scoped(body, (Skill) DISPATCH.invoke(null, body, name, args));
        } catch (InvocationTargetException error) {
            if (error.getCause() instanceof RuntimeException failure) throw failure;
            throw new IllegalStateException(error.getCause());
        } catch (ReflectiveOperationException error) { throw new IllegalStateException(error); }
    }
}
