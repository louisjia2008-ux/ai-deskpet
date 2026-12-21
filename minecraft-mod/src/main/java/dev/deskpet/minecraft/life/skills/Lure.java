package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import net.minecraft.entity.attribute.EntityAttributes;
import net.minecraft.entity.passive.AnimalEntity;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;

/** Only walk and hold food. The animals run their own vanilla TemptGoal and choose their own path. */
public final class Lure implements Skill {
    private enum Leg { EXIT, APPROACH, LEAD, TURN, CROSS, ALIGN, ENTER, REGROUP }
    private final String type;
    private final BlockPos sighting;
    private final List<BlockPos> avoid;
    private final Set<UUID> residents = new HashSet<>();
    private Pen pen;
    private AnimalEntity target;
    private BlockPos departure;
    private Leg leg = Leg.APPROACH;
    private int ticks, travel, waiting, entering, hidden;
    private boolean opened;
    private int turn, regroups, clearTicks, length;

    public Lure(String type, BlockPos sighting) {
        this(type, sighting, List.of());
    }

    public Lure(String type, BlockPos sighting, List<BlockPos> avoid) {
        this.type = type;
        this.sighting = sighting;
        this.avoid = List.copyOf(avoid);
    }

    @Override public String name() { return "lure"; }

    @Override public Outcome start(HerBody body) {
        var world = body.getWorld();
        pen = Pen.of(body);
        if (pen == null || !pen.intact(world) || pen.open(world)) return Outcome.fail("target", "pen_not_closed");
        if (!pen.gate().isWithinDistance(sighting, Herd.RETURN_RANGE) || !body.getBlockPos().isWithinDistance(sighting, 80))
            return Outcome.fail("target", "pasture_too_far");
        for (var animal : pen.animals(world)) residents.add(animal.getUuid());
        if (residents.size() >= Pen.CAPACITY) return Outcome.fail("target", "pen_full");
        target = world.getEntitiesByClass(AnimalEntity.class, new Box(sighting).expand(8, 5, 8),
            a -> Herd.matches(a, type) && Hunt.wild(a) && !pen.contains(a) && Hunt.grazing(body, a)
                && pen.gate().isWithinDistance(a.getBlockPos(), Herd.RETURN_RANGE))
            .stream().min(Comparator.comparingDouble(a -> a.getBlockPos().getSquaredDistance(sighting))).orElse(null);
        if (target == null) return Outcome.fail("target", "no_adult_nearby");
        if (body.hands.count(s -> Herd.food(type, s) && target.isBreedingItem(s)) == 0)
            return Outcome.fail("material", "no_bait");
        departure = body.navigator.feet();
        Herd.putAway(body);
        if (pen.covers(body.navigator.feet())) {
            leg = Leg.EXIT;
            return startWalk(body.navigator.startPlacement(pen.at(0, -2),
                p -> p.getY() == pen.gate().getY() && body.getWorld().getBlockState(p).getCollisionShape(body.getWorld(), p).isEmpty()
                    || p.equals(pen.gate())));
        }
        return Outcome.RUNNING;
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 1800 || !Hunt.wild(target) || target.isRemoved() || target.getWorld() != body.getWorld())
            return lost(body, "herd_lost");
        if (ticks % 5 == 1) {
            var patrol = Explore.checkPatrol(body);
            if (patrol != null) return patrol;
        }
        if (ticks % 10 == 1 && (!pen.intact(body.getWorld()) || Explore.exposed(body)))
            return Outcome.fail("interrupted", "pasture_unsafe");
        if (leg == Leg.EXIT) {
            if (body.navigator.active()) return walk(body);
            if (!pen.setOpen(body, false)) return Outcome.fail("target", "gate_not_shut");
            leg = Leg.APPROACH;
        }
        if (leg == Leg.APPROACH) return approach(body);
        if (!Herd.hold(body, type, target)) return Outcome.fail("material", "no_bait");
        double gap = target.distanceTo(body);
        if (gap > target.getAttributeValue(EntityAttributes.TEMPT_RANGE)) return lost(body, "herd_lost");
        if (leg == Leg.ENTER) return enter(body);
        if (leg == Leg.REGROUP) {
            if (body.navigator.active()) return walk(body);
            if (!pen.setOpen(body, false)) return Outcome.fail("target", "gate_not_shut");
            opened = false;
            leg = Leg.LEAD;
        }
        if (gap > 5 || !body.navigator.active() && gap > 3.6) {
            body.stopMovement();
            if (++waiting > 100) return lost(body, "herd_lost");
            return Outcome.RUNNING;
        }
        waiting = 0;
        if (body.navigator.active()) return walk(body);
        // Two cows abreast can wedge each other against the gateposts. Turn on dry ground so one leads.
        if (leg == Leg.LEAD && followers(body) > 1) {
            int first = turn == 0 ? 1 : -turn;
            for (int side : new int[] {first, -first}) {
                length = spaceToTurn(body, side);
                if (length < 6) continue;
                leg = Leg.TURN;
                turn = side;
                return startWalk(path(body, pen.at(3 * side, -1), 0));
            }
        }
        if (leg == Leg.TURN) {
            leg = Leg.CROSS;
            return startWalk(path(body, pen.at(3 * turn, -length), 0));
        }
        if (leg == Leg.CROSS) {
            leg = Leg.ALIGN;
            return startWalk(path(body, pen.at(0, -3), 0));
        }
        if (!pen.setOpen(body, true)) return Outcome.fail("target", "gate_unreachable");
        opened = true;
        leg = Leg.ENTER;
        return startWalk(body.navigator.start(pen.at(0, 4), 0));
    }

    private Outcome lost(HerBody body, String reason) {
        var facts = new JsonObject();
        facts.addProperty("stage", leg.name());
        facts.addProperty("elapsed", ticks);
        facts.addProperty("travel", travel);
        facts.addProperty("waiting", waiting);
        facts.addProperty("hidden", hidden);
        facts.addProperty("gap", body.distanceTo(target));
        return Outcome.fail("target", reason, facts);
    }

    private int spaceToTurn(HerBody body, int side) {
        var world = body.getWorld();
        for (int i = 1; i <= 6 + regroups; i++) {
            var cell = pen.at(3 * side, -i);
            if (!Navigator.canStand(world, cell) || !world.getFluidState(cell).isEmpty()
                || !world.getBlockState(cell.down()).isSolidBlock(world, cell.down())
                || OwnerBlocks.nearPlacement(cell)) return i - 1;
        }
        return 6 + regroups;
    }

    private int followers(HerBody body) {
        return body.getWorld().getEntitiesByClass(AnimalEntity.class, new Box(pen.gate()).expand(6),
            a -> Herd.matches(a, type) && Hunt.wild(a) && !pen.contains(a)).size();
    }

    private Outcome path(HerBody body, BlockPos spot, double reach) {
        return body.navigator.startHerd(spot, reach, departure, avoid, pos -> !pen.covers(pos));
    }

    private Outcome approach(HerBody body) {
        if (body.squaredDistanceTo(target) <= 16 && body.canSee(target)) {
            body.navigator.cancel();
            body.stopMovement();
            if (!Herd.hold(body, type, target)) return Outcome.fail("material", "no_bait");
            leg = Leg.LEAD;
            // A high gate is not the floor of a low meadow. Keep each leg's real starting height across replans.
            departure = body.navigator.feet();
            // Approach the entrance from outside. A shortcut through the pen would strand the animal at a fence.
            return startWalk(path(body, pen.at(0, -3), 0));
        }
        if (ticks > 800) return lost(body, "adult_unreachable");
        if (!Hunt.grazing(body, target)) {
            // A grazing animal may pass behind a ridge. Keep only the path to the last sighting.
            if (++hidden > 40) return lost(body, "adult_unreachable");
            if (body.navigator.active()) return walk(body);
            body.stopMovement();
            return Outcome.RUNNING;
        }
        hidden = 0;
        if (!body.navigator.active() || ticks % 60 == 0 && !body.navigator.searching()) {
            var route = path(body, target.getBlockPos(), ticks < 120 ? 3 : 1.8);
            if (route.failed()) return route;
        }
        return body.navigator.active() ? walk(body) : Outcome.RUNNING;
    }

    private Outcome startWalk(Outcome result) { return result.failed() ? result : Outcome.RUNNING; }
    private Outcome walk(HerBody body) {
        // Only the two long legs belong to the distance estimate. Waits and gate turns are work.
        if (leg == Leg.APPROACH || leg == Leg.LEAD) travel++;
        return startWalk(body.navigator.tick());
    }

    private Outcome enter(HerBody body) {
        var world = body.getWorld();
        if (++entering > 180) return Outcome.fail("target", "outside_gate");
        if (!pen.open(world) && !pen.setOpen(body, true)) return Outcome.fail("target", "gate_closed");
        if (body.navigator.active()) return walk(body);
        // The animal stops about 2.5 blocks behind. Wait at the back, within arm's reach of the gate.
        var herd = pen.animals(world);
        var threshold = new Box(pen.gate()).stretch(0, 1, 0);
        var newcomers = herd.stream().filter(a -> !residents.contains(a.getUuid()) && Herd.matches(a, type)
            && Hunt.wild(a) && a.isOnGround() && !a.getBoundingBox().intersects(threshold)).toList();
        // Only an actual queue at the gate justifies another turn. Never go back after a lost follower.
        if (entering > 75 && newcomers.isEmpty() && regroups < 2 && followers(body) > 1) {
            regroups++;
            entering = 0;
            leg = Leg.REGROUP;
            return startWalk(body.navigator.start(pen.at(0, -3), 0));
        }
        // The centre of the second animal can already be in the pen while its hind legs are in the gate.
        if (!world.getEntitiesByClass(AnimalEntity.class, threshold, AnimalEntity::isAlive).isEmpty()) {
            clearTicks = 0;
            return Outcome.RUNNING;
        }
        if (newcomers.isEmpty() || ++clearTicks < 5) return Outcome.RUNNING;
        if (newcomers.size() < 2 && entering < 110 && followers(body) > 0) return Outcome.RUNNING;
        if (!pen.setOpen(body, false) || !pen.intact(world)) return Outcome.fail("target", "gate_not_shut");
        opened = false;
        var facts = new JsonObject();
        facts.addProperty("type", type);
        facts.addProperty("arrived", newcomers.size());
        facts.add("pen", pen.survey(world));
        return Outcome.ok(true, facts).withFact("elapsed", ticks).withFact("travel", travel);
    }

    @Override public void stop(HerBody body) {
        Skill.super.stop(body);
        if ((opened || leg == Leg.EXIT) && body.isAlive()) pen.setOpen(body, false);
        Herd.putAway(body);
    }
}
