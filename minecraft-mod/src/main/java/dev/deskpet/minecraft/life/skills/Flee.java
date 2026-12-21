package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.List;
import net.minecraft.entity.Entity;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;

/** Run from nearby monsters toward open ground, or toward a safe place when she has one. */
public final class Flee implements Skill {
    private final BlockPos refuge;
    private double initialDistance;
    private int legs;
    private BlockPos departure;
    private int ticks;
    /** Ticks the current leg has spent planning before she moves. */
    private int planning;
    /** The way to her refuge took too long to find: just get away this time. */
    private boolean refugeGivenUp;
    /** How long she may stand still working out the way home while something is after her. */
    static final int PLAN_PATIENCE = 30;
    /** A spot to run to is near and known to be reachable: a way there that takes longer than this to find is not worth waiting for. */
    static final int LEG_PATIENCE = 10;
    /** Where the current leg goes when it is not her refuge. */
    private BlockPos spot;
    /** Spots she could not get to this time. */
    private final java.util.Set<BlockPos> avoid = new java.util.HashSet<>();
    private int failures;
    /** Health a tick ago, and hits taken from something right beside her while running. */
    private float lastHealth = -1;
    private int caught;
    /** Hit this often from close behind while running: it keeps up with her, and running only gives it her back. */
    static final int CAUGHT_HITS = 3;

    private final boolean interior;
    public Flee(BlockPos refuge) { this(refuge, false); }

    public Flee(BlockPos refuge, boolean interior) {
        this.refuge = refuge;
        this.interior = interior;
    }

    @Override public String name() { return "flee"; }

    // A threat one step beyond the goal is not "between" us and the goal.
    // Check the destination floor even if the walls block line of sight.
    private static boolean occupied(List<Entity> threats, BlockPos room, boolean center) {
        for (var mob : threats) {
            var pos = mob.getBlockPos();
            int dy = pos.getY() - room.getY();
            if (dy < 0 || dy > 1) continue;
            int margin = !center || mob instanceof net.minecraft.entity.mob.CreeperEntity ? 2 : 1;
            if (Math.max(Math.abs(pos.getX() - room.getX()), Math.abs(pos.getZ() - room.getZ())) <= margin) return true;
        }
        return false;
    }

    static boolean unsafeArrival(HerBody body, BlockPos goal, boolean bed) {
        return goal.isWithinDistance(body.getBlockPos(), 16) && (bed || OwnerBlocks.inHome(goal))
            && occupied(Things.threats(body, 16), goal, !bed);
    }

    @Override
    public Outcome start(HerBody body) {
        departure = body.getBlockPos();
        var threats = Things.threats(body, 16);
        if (threats.isEmpty()) return Outcome.ok(false);
        initialDistance = threats.getFirst().squaredDistanceTo(body);
        if (sheltered(body, threats)) return Outcome.fail("start", "already_sheltered");
        if (refuge != null && !cover(body, refuge)) refugeGivenUp = true;
        Outcome first = leg(body);
        body.navigator.sprint = true;
        return first;
    }

    private Outcome leg(HerBody body) {
        if (++legs > 24) return Outcome.fail("start", "cornered");
        var world = body.getWorld();
        List<Entity> threats = Things.threats(body, 16);
        body.navigator.rememberPursuit(threats);
        planning = 0;
        spot = null;
        if (refuge != null && occupied(threats, refuge, interior)) refugeGivenUp = true;
        if (refuge != null && !refugeGivenUp && !atRefuge(body)) {
            Vec3d toward = Vec3d.ofCenter(refuge).subtract(body.getPos());
            boolean throughThreat = threats.stream().anyMatch(threat -> threat.getPos().subtract(body.getPos()).normalize().dotProduct(toward.normalize()) > 0.8
                && threat.squaredDistanceTo(body) < toward.lengthSquared()) || creeperAhead(body, threats, toward);
            if (!throughThreat) {
                // Within 3 of it, as above. Reach is measured from her eyes, so 1.5 from a bed on the floor is
                // never met: the search ran out its whole budget while a skeleton shot her (seed 33, r15).
                Outcome walk = body.navigator.start(refuge, interior ? 0 : 3.0);
                if (!walk.failed()) {
                    if (walk.running()) return walk;
                    if (safe(body)) return finished(body, true);
                    refugeGivenUp = true;
                }
            }
        }
        spot = Navigator.escape(world, body.navigator.feet(), threats.stream().map(Entity::getPos).toList(),
            12, 900, avoid, departure.getSquaredDistance(body.getBlockPos()) >= 4);
        if (spot == null) {
            // At the edge of the passable terrain the retreat may have gained
            // space even though a distant pursuer is still following. Keep the
            // pursuit in the result, never count close quarters as success.
            boolean room = departure.getSquaredDistance(body.getBlockPos()) >= 4 && !body.isTouchingWater()
                && !threats.isEmpty() && threats.stream().allMatch(t -> t.squaredDistanceTo(body) >= 100);
            return finished(body, room || safe(body));
        }
        Outcome walk = body.navigator.start(spot, 1.5);
        if (!walk.failed()) return walk.running() ? walk : Outcome.RUNNING;
        avoid.add(spot);
        return ++failures > 4 ? Outcome.fail("start", "cornered") : leg(body);
    }

    @Override
    public Outcome tick(HerBody body) {
        if (++ticks > 400) return finished(body, safe(body));
        // Something as fast as she is (a drowned, a wolf) right behind her: turn and fight instead (acceptance 4,
        // 20261209-1: a drowned hit her eight times in seven seconds while she ran, into water, until she died).
        if (lastHealth >= 0 && body.getHealth() < lastHealth && body.getRecentDamageSource() != null
            && body.getRecentDamageSource().getAttacker() instanceof net.minecraft.entity.mob.MobEntity attacker
            && attacker.squaredDistanceTo(body) < 16 && ++caught >= CAUGHT_HITS) return Outcome.fail("start", "caught");
        lastHealth = body.getHealth();
        // A creeper off to one side closes in while she runs home past it, and one blast at
        // full health is enough (tech8b 1178446168 day 9). Home is no longer the way: get away from it.
        if (spot == null && refuge != null && !refugeGivenUp && creeperClose(body)) {
            body.navigator.cancel();
            refugeGivenUp = true;
            Outcome next = leg(body);
            body.navigator.sprint = true;
            return next;
        }
        // An unoccupied room at departure can become dangerous on approach.
        // Cancel the path before the next movement or door interaction.
        if (spot == null && refuge != null && !refugeGivenUp && refuge.isWithinDistance(body.getBlockPos(), 16)
            && occupied(Things.threats(body, 16), refuge, interior)) {
            body.navigator.cancel();
            refugeGivenUp = true;
            Outcome next = leg(body);
            body.navigator.sprint = true;
            return next;
        }
        if (body.navigator.searching() && ++planning > (spot != null ? LEG_PATIENCE : PLAN_PATIENCE) && (spot != null || !refugeGivenUp && refuge != null)) {
            body.navigator.cancel();
            if (spot != null) { avoid.add(spot); failures++; } else refugeGivenUp = true;
            if (failures > 4) return Outcome.fail("start", "cornered");
            Outcome next = leg(body);
            body.navigator.sprint = true;
            return next;
        }
        Outcome step = body.navigator.tick();
        if (step.running()) return step;
        if (step.failed() && spot != null) { avoid.add(spot); failures++; }
        if (safe(body)) return finished(body, true);
        if (failures > 4) return Outcome.fail("start", "cornered");
        Outcome next = leg(body);
        body.navigator.sprint = true;
        return next;
    }

    /**
     * Nothing close, and nothing further off that is still after her (a skeleton shooting from 14 blocks). Or she is
     * at her refuge and nothing can see her there: running back out of her hut from a zombie in the yard is worse.
     */
    private boolean safe(HerBody body) {
        List<Entity> threats = Things.threats(body, 16);
        if (threats.isEmpty()) return true;
        if (threats.getFirst().squaredDistanceTo(body) > initialDistance && threats.stream().noneMatch(threat -> threat.squaredDistanceTo(body) < 100 || Things.targeting(threat, body)
            || body.getHealth() <= 6 && threat instanceof net.minecraft.entity.LivingEntity mob && mob.canSee(body))) return true;
        return sheltered(body, threats);
    }

    private boolean sheltered(HerBody body, List<Entity> threats) {
        return refuge != null && atRefuge(body) && cover(body, body.getBlockPos()) && !occupied(threats, refuge, interior)
            && threats.stream().noneMatch(threat -> threat instanceof net.minecraft.entity.LivingEntity living && living.canSee(body));
    }

    private boolean cover(HerBody body, BlockPos pos) {
        if (OwnerBlocks.inHome(pos)) return true;
        var world = body.getWorld();
        for (int y = 2; y <= 5; y++) {
            var roof = pos.up(y);
            if (!world.getBlockState(roof).isSolidBlock(world, roof)) continue;
            for (var block : BlockPos.iterate(pos.add(-4, -1, -4), pos.add(4, 1, 4)))
                if (world.getBlockState(block).getBlock() instanceof net.minecraft.block.DoorBlock) return true;
            break;
        }
        return false;
    }

    // A bed is a landmark. A hut interior is a walkable cell two blocks past the door.
    // Stopping three blocks short leaves her standing in the doorway (seed -1314722).
    /** A creeper within eight blocks anywhere in the half she would run toward. */
    private static boolean creeperAhead(HerBody body, List<Entity> threats, Vec3d toward) {
        return threats.stream().anyMatch(threat -> threat instanceof net.minecraft.entity.mob.CreeperEntity
            && threat.squaredDistanceTo(body) < 64 && threat.getPos().subtract(body.getPos()).dotProduct(toward) > 0);
    }

    /** Close enough to blow up on her, or already fusing nearby. */
    private static boolean creeperClose(HerBody body) {
        return Things.threats(body, 8).stream().anyMatch(threat -> threat instanceof net.minecraft.entity.mob.CreeperEntity creeper
            && (creeper.squaredDistanceTo(body) < 4.5 * 4.5 || creeper.getFuseSpeed() > 0));
    }

    private boolean atRefuge(HerBody body) {
        return interior ? body.getBlockPos().equals(refuge) : body.getBlockPos().getSquaredDistance(refuge) <= 9;
    }

    private Outcome finished(HerBody body, boolean completed) {
        var facts = new JsonObject();
        // A pursuer just outside ten blocks still matters, even after a
        // timeout. A motionless body must not report a successful retreat.
        facts.addProperty("threats", Things.threats(body, 16).stream()
            .filter(t -> t.squaredDistanceTo(body) <= 100 || Things.targeting(t, body)).count());
        facts.addProperty("health", body.getHealth());
        facts.addProperty("legs", legs);
        facts.addProperty("ticks", ticks);
        double moved = Math.sqrt(departure.getSquaredDistance(body.getBlockPos()));
        facts.addProperty("displacement", moved);
        var nearby = Things.threats(body, 16);
        if (completed && !nearby.isEmpty() && !sheltered(body, nearby)
            && (moved == 0 || nearby.getFirst().squaredDistanceTo(body) <= initialDistance))
            return Outcome.fail("start", "no_separation", facts);
        return completed ? Outcome.ok(moved > 0, facts) : Outcome.fail("start", "cornered", facts);
    }
}
