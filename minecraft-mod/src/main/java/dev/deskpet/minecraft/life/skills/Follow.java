package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.god.GodWorldService;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.util.math.BlockPos;
import net.minecraft.world.GameMode;

/** Stay near the owner for a while, keeping a comfortable distance and looking at them when close. */
public final class Follow implements Skill {
    private final double distance;
    private final int duration;
    private BlockPos lastGoal;
    private int ticks;

    public Follow(double distance, int duration) {
        this.distance = Math.max(2, Math.min(8, distance));
        this.duration = Math.max(20, Math.min(20 * 60 * 30, duration));
    }

    @Override public String name() { return "follow"; }

    private static ServerPlayerEntity owner(HerBody body) {
        var owner = GodWorldService.owner(body.getWorld().getServer());
        return owner != null && owner.isAlive() && owner.getWorld() == body.getWorld() && owner.interactionManager.getGameMode() != GameMode.SPECTATOR ? owner : null;
    }

    @Override
    public Outcome start(HerBody body) {
        if (owner(body) == null) return Outcome.fail("target", "owner_away");
        return Outcome.RUNNING;
    }

    @Override
    public Outcome tick(HerBody body) {
        var owner = owner(body);
        if (owner == null) { body.navigator.cancel(); return Outcome.fail("target", "owner_away"); }
        if (++ticks >= duration) {
            body.navigator.cancel();
            var facts = new JsonObject();
            facts.addProperty("ticks", ticks);
            return Outcome.ok(true, facts);
        }
        double gap = Math.sqrt(owner.squaredDistanceTo(body));
        if (gap <= distance + 0.5) {
            body.navigator.cancel();
            body.hands.aimAt(owner.getEyePos());
            return Outcome.RUNNING;
        }
        BlockPos goal = owner.getBlockPos();
        if (!body.navigator.active() || lastGoal == null || lastGoal.getSquaredDistance(goal) > 9 || ticks % 60 == 0) {
            lastGoal = goal;
            Outcome walk = body.navigator.start(goal, distance);
            if (walk.failed() && gap > 48) return Outcome.fail("target", "owner_unreachable");
            if (gap > 6) body.navigator.sprint = true;
            return Outcome.RUNNING;
        }
        body.navigator.tick();
        return Outcome.RUNNING;
    }
}
