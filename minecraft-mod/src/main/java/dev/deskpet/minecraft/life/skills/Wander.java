package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.List;
import net.minecraft.entity.Entity;
import net.minecraft.entity.LivingEntity;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.random.Random;

/** Stroll somewhere nearby and look around for a bit: what she does when nothing needs doing. */
public final class Wander implements Skill {
    private final BlockPos centre;
    private final int radius;
    private final Random random = Random.create();
    private int lingering = -1;
    private Entity watching;
    private BlockPos departure;

    public Wander(BlockPos centre, int radius) {
        this.centre = centre;
        this.radius = Math.max(3, Math.min(32, radius));
    }

    @Override public String name() { return "wander"; }

    @Override
    public Outcome start(HerBody body) {
        var world = body.getWorld();
        BlockPos around = centre != null ? centre : body.getBlockPos();
        departure = body.getBlockPos();
        if (Math.abs(around.getX() - departure.getX()) > radius + 3
            || Math.abs(around.getZ() - departure.getZ()) > radius + 3)
            return Outcome.fail("start", "outside_stroll");
        // Do not start an idle outing into a ravine, or in the middle of a threat.
        if (Math.abs(around.getY() - body.getBlockY()) > 6) { departure = null; return linger(body); }
        if (!Things.threats(body, 12).isEmpty()) return Outcome.fail("start", "unsafe_stroll");
        for (int attempt = 0; attempt < 12; attempt++) {
            int x = around.getX() + random.nextBetween(-radius, radius), z = around.getZ() + random.nextBetween(-radius, radius);
            if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            BlockPos spot = new BlockPos(x, Things.surfaceY(world, x, z), z);
            if (!Navigator.canStand(world, spot) || !world.getFluidState(spot).isEmpty()) continue;
            if (spot.getSquaredDistance(departure) < 4 || Math.abs(spot.getY() - around.getY()) > 4) continue;
            Outcome walk = body.navigator.startSurface(spot, 0, around, radius);
            if (walk.running()) return walk;
        }
        return Outcome.fail("target", "no_stroll_spot");
    }

    private Outcome linger(HerBody body) {
        lingering = 60 + random.nextInt(140);
        List<LivingEntity> near = body.getWorld().getEntitiesByClass(LivingEntity.class, new Box(body.getBlockPos()).expand(10),
            entity -> entity != body && entity.isAlive());
        watching = near.isEmpty() ? null : near.get(random.nextInt(near.size()));
        return Outcome.RUNNING;
    }

    @Override
    public Outcome tick(HerBody body) {
        if (lingering < 0) {
            Outcome step = body.navigator.tick();
            if (step.running()) return step;
            if (step.failed()) return step;
            if (departure.getSquaredDistance(body.getBlockPos()) < 4) return Outcome.fail("start", "no_displacement");
            return linger(body);
        }
        if (--lingering <= 0) {
            var facts = new com.google.gson.JsonObject();
            facts.addProperty("lingered", true);
            return departure == null || departure.getSquaredDistance(body.getBlockPos()) < 4
                ? Outcome.fail("start", "no_displacement", facts) : Outcome.ok(true, facts);
        }
        if (watching != null && watching.isAlive() && watching.squaredDistanceTo(body) < 200) body.hands.aimAt(watching.getEyePos());
        else if (lingering % 40 == 0) body.look(body.getYaw() + random.nextBetween(-70, 70), random.nextBetween(-15, 10));
        return Outcome.RUNNING;
    }
}
