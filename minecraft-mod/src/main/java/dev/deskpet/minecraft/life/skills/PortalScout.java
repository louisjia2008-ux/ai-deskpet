package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.ArrayDeque;
import java.util.HashSet;
import net.minecraft.block.Blocks;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.World;

/** Walk into an already active portal, then survey a dry, reversible route from the landing.
 * Never teleport, generate a portal, move blocks or assume a route across the End void. */
public final class PortalScout implements Skill {
    private final String target;
    private String source;
    private BlockPos portal, landing;
    private int ticks, crossedAt = -1, seen;
    private boolean surveying;

    public PortalScout(String dimension) {
        if (!java.util.Set.of("overworld", "the_nether", "the_end").contains(dimension))
            throw new IllegalArgumentException("未知的目的地");
        target = "minecraft:" + dimension;
    }

    @Override public String name() { return "portal_scout"; }
    private static String dim(HerBody body) { return body.getWorld().getRegistryKey().getValue().toString(); }

    @Override public Outcome start(HerBody body) {
        source = dim(body);
        if (source.equals(target)) return Outcome.RUNNING;
        var world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD && !target.equals("minecraft:overworld"))
            return Outcome.fail("target", "return_first");
        if (!target.equals("minecraft:overworld") && (body.getHealth() < 16 || body.getHungerManager().getFoodLevel() < 14))
            return Outcome.fail("target", "not_ready");
        boolean end = world.getRegistryKey() == World.END || target.equals("minecraft:the_end");
        var origin = body.getBlockPos();
        double best = 24*24;
        for (var pos : BlockPos.iterate(origin.add(-24,-8,-24), origin.add(24,8,24))) {
            double distance = origin.getSquaredDistance(pos);
            if (distance > best || !world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4)) continue;
            if (!world.getBlockState(pos).isOf(end ? Blocks.END_PORTAL : Blocks.NETHER_PORTAL)) continue;
            if (!end && !Navigator.canStand(world, pos)) continue;
            portal = pos.toImmutable();
            best = distance;
        }
        if (portal == null) return Outcome.fail("target", "no_active_portal");
        // An End portal has no floor. Approach the nearest rim, then step towards its surface.
        Outcome approach = body.navigator.start(portal, end ? 2.4 : 0);
        return approach.failed() ? approach : Outcome.RUNNING;
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 1200) return Outcome.fail("target", "portal_timeout");
        if (!dim(body).equals(target)) {
            if (crossedAt >= 0 || !dim(body).equals(source) || portal == null) return Outcome.fail("target", "wrong_dimension");
            if (body.navigator.active()) {
                var walk = body.navigator.tick();
                if (walk.failed()) return walk;
            } else if (body.getWorld().getBlockState(portal).isOf(Blocks.END_PORTAL)) {
                if (!portal.isWithinDistance(body.getBlockPos(), 3)) return Outcome.fail("target", "portal_lost");
                body.setYaw((float)Math.toDegrees(Math.atan2(portal.getZ()+.5-body.getZ(), portal.getX()+.5-body.getX()))-90);
                body.setMovement(1,0,false,false,false);
            } else if (!body.getWorld().getBlockState(portal).isOf(Blocks.NETHER_PORTAL)) {
                return Outcome.fail("target", "portal_lost");
            }
            return Outcome.RUNNING;
        }
        if (crossedAt < 0) {
            crossedAt = ticks;
            body.navigator.cancel(); body.stopMovement();
        }
        if (ticks - crossedAt < 10 || !body.isOnGround() && !surveying) return Outcome.RUNNING;
        if (!surveying) {
            landing = body.getBlockPos();
            var goal = survey(body.getWorld(), landing, target.equals("minecraft:overworld") ? 4 : 12);
            if (goal == null) return Outcome.fail("target", "no_dry_route");
            var begun = body.navigator.startExploring(goal, 0);
            if (begun.failed()) return begun;
            surveying = true;
            return Outcome.RUNNING;
        }
        if (body.navigator.active()) {
            var result = body.navigator.tick();
            if (result.failed() || result.running()) return result;
        }
        if (landing.getSquaredDistance(body.getBlockPos()) < 1) return Outcome.fail("target", "no_dry_route");
        var facts = new JsonObject();
        facts.addProperty("dimension", target);
        facts.add("landing", Things.pos(landing));
        facts.add("at", Things.pos(body.getBlockPos()));
        facts.addProperty("surveyed", seen);
        return Outcome.ok(true, facts);
    }

    private BlockPos survey(ServerWorld world, BlockPos start, int radius) {
        var queue = new ArrayDeque<BlockPos>();
        var visited = new HashSet<BlockPos>();
        queue.add(start); visited.add(start);
        BlockPos farthest = null;
        while (!queue.isEmpty() && visited.size() < 512) {
            var cell = queue.remove();
            for (var dir : Direction.Type.HORIZONTAL) {
                int x = dir.getOffsetX(), z = dir.getOffsetZ();
                var next = Navigator.step(world, cell, x, z);
                if (next == null || visited.contains(next) || !next.isWithinDistance(start, radius+0.1)
                        || !Navigator.canStand(world, next) || !world.getFluidState(next).isEmpty()
                        || !cell.equals(Navigator.step(world, next, -x, -z))) continue;
                var state = world.getBlockState(next);
                if (state.isOf(Blocks.END_PORTAL) || state.isOf(Blocks.NETHER_PORTAL)) continue;
                visited.add(next); queue.add(next);
                if (world.getRegistryKey() == World.END && !hasMargin(world, next)) continue;
                if (farthest == null || next.getSquaredDistance(start) > farthest.getSquaredDistance(start)) farthest = next;
            }
        }
        seen = visited.size();
        return farthest;
    }

    private boolean hasMargin(ServerWorld world, BlockPos cell) {
        for (var side : Direction.Type.HORIZONTAL) if (!Navigator.canStand(world, cell.offset(side))) return false;
        return true;
    }
}
