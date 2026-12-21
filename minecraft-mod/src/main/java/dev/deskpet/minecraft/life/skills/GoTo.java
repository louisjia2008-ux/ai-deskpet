package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import net.minecraft.util.math.BlockPos;

/**
 * Walk to a place. Long trips go in legs of up to about 96 blocks, each planned when she gets there.
 * When a leg has no way through (a ravine, a lake, a cliff), she tries the next stop a little to either side.
 */
public final class GoTo implements Skill {
    private static final int LEG = 96;
    private final BlockPos target;
    private final double reach;
    private final Deque<BlockPos> alternatives = new ArrayDeque<>();
    private boolean finalLeg;
    private int legs;
    private int detours;
    private boolean triedShortLeg;
    private final boolean pasture;
    private int walkedTicks;
    private BlockPos departure;
    private final List<BlockPos> avoid;

    public GoTo(BlockPos target, double reach) {
        this(target, reach, false);
    }

    public GoTo(BlockPos target, double reach, boolean pasture) {
        this(target, reach, pasture, List.of());
    }

    public GoTo(BlockPos target, double reach, boolean pasture, List<BlockPos> avoid) {
        this.avoid = List.copyOf(avoid);
        this.target = target.toImmutable();
        this.reach = reach;
        this.pasture = pasture;
    }

    @Override public String name() { return "go_to"; }

    @Override
    public Outcome start(HerBody body) {
        if (Flee.unsafeArrival(body, target, false)) return Outcome.fail("interrupted", "refuge_occupied");
        if (pasture && Explore.exposed(body)) return Outcome.fail("interrupted", "danger");
        departure = body.navigator.feet();
        return leg(body);
    }

    private Outcome leg(HerBody body) {
        if (++legs > 40) return Outcome.fail("target", "too_far");
        double dx = target.getX() - body.getX(), dz = target.getZ() - body.getZ();
        double distance = Math.hypot(dx, dz);
        finalLeg = distance <= LEG + 8;
        alternatives.clear();
        triedShortLeg = false;
        if (finalLeg) {
            if (!pasture) return body.navigator.startAvoiding(target, reach, false, avoid);
            // Validate old sightings against loaded terrain before walking.
            if (!Navigator.loaded(body.getWorld(), target)) return Outcome.fail("environment", "target_unloaded");
            if (Things.surfaceY(body.getWorld(), target.getX(), target.getZ()) > target.getY() + 1)
                return Outcome.fail("target", "not_a_pasture");
            return body.navigator.startPasture(target, reach, departure, avoid);
        }
        // The stop straight ahead first, then nearer and to either side.
        var world = body.getWorld();
        double heading = Math.atan2(dz, dx);
        for (int step : new int[]{LEG, 64, 40}) for (double turn : new double[]{0, 0.4, -0.4, 0.8, -0.8}) {
            int x = (int) Math.floor(body.getX() + Math.cos(heading + turn) * step), z = (int) Math.floor(body.getZ() + Math.sin(heading + turn) * step);
            if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            BlockPos stop = new BlockPos(x, Things.surfaceY(world, x, z), z);
            if (Navigator.canStand(world, stop) && world.getFluidState(stop.down()).isEmpty()) alternatives.add(stop);
        }
        return nextAlternative(body);
    }

    private Outcome nextAlternative(HerBody body) {
        while (!alternatives.isEmpty()) {
            // A waypoint is provisional. Never drop into a one-way gorge before the next leg is known.
            var next = alternatives.poll();
            Outcome begun = pasture ? body.navigator.startPasture(next, 6, departure, avoid) : body.navigator.startAvoiding(next, 6, true, avoid);
            if (begun.running()) return begun;
            if (begun.status() == Outcome.Status.OK) return Outcome.fail("target", "no_progress");
        }
        // The samples above can all hit water or canopy. Try one short leg on
        // connected terrain, and only if it makes measurable headway.
        if (!triedShortLeg) {
            triedShortLeg = true;
            BlockPos here = body.navigator.feet();
            double remaining = Math.hypot(here.getX() - target.getX(), here.getZ() - target.getZ());
            BlockPos stop = Navigator.nearestLand(body.getWorld(), here, 1800, cell ->
                Math.hypot(cell.getX() - target.getX(), cell.getZ() - target.getZ()) <= remaining - 12
                && Math.abs(cell.getY() - here.getY()) <= 6 && body.getWorld().getFluidState(cell.down()).isEmpty());
            if (stop != null) return pasture ? body.navigator.startPasture(stop, 0, departure, avoid) : body.navigator.startAvoiding(stop, 0, true, avoid);
        }
        return Outcome.fail("target", "no_way_forward");
    }

    @Override
    public Outcome tick(HerBody body) {
        // An ordinary outdoor pursuit does not interrupt a retreat. A monster
        // in the room itself invalidates that destination, even behind a wall.
        if (Flee.unsafeArrival(body, target, false)) return Outcome.fail("interrupted", "refuge_occupied");
        if (pasture && ++walkedTicks % 5 == 0 && Explore.exposed(body)) return Outcome.fail("interrupted", "danger");
        Outcome step = body.navigator.tick();
        if (step.running()) return step;
        if (step.failed()) {
            if (finalLeg || !"target".equals(step.kind()) || ++detours > 12) return step;
            return nextAlternative(body);
        }
        if (finalLeg) return Outcome.ok(true);
        Outcome next = leg(body);
        return next.status() == Outcome.Status.OK ? Outcome.ok(true) : next;
    }
}
