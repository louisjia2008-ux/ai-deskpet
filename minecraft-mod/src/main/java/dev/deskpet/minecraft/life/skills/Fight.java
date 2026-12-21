package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.List;
import net.minecraft.entity.Entity;
import net.minecraft.item.Items;
import net.minecraft.util.Hand;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;

/**
 * Fight the nearest monster that threatens her. She never melees a creeper, and she breaks off
 * when badly hurt so the brain can choose to run.
 */
public final class Fight implements Skill {
    private final double radius;
    private final float giveUpHealth;
    /** Cornered by a creeper: hitting it knocks it back and stops its fuse. Otherwise creepers are left alone. */
    private final boolean creepers;
    private Entity target;
    private boolean ignoredOnly;
    private boolean hitTarget;
    private int ticks;
    private int hits;
    private int kills;
    private BlockPos homeDoor;

    public Fight(double radius, float giveUpHealth) {
        this(radius, giveUpHealth, false);
    }

    public Fight(double radius, float giveUpHealth, boolean creepers) {
        this.radius = Math.max(4, Math.min(24, radius));
        // Zero is a last stand: the brain asks for it only once every way out has failed.
        this.giveUpHealth = Math.max(0, Math.min(14, giveUpHealth));
        this.creepers = creepers;
    }

    public Fight holdInside(BlockPos door) {
        homeDoor = door.toImmutable();
        return this;
    }

    @Override public String name() { return "fight"; }

    @Override
    public Outcome start(HerBody body) {
        if (homeDoor != null) {
            body.navigator.cancel();
            body.stopMovement();
            Rest.shutDoor(body, homeDoor);
        }
        body.hands.holdWeapon();
        return pick(body);
    }

    private Outcome pick(HerBody body) {
        List<Entity> threats = Things.threats(body, radius);
        boolean present = !threats.isEmpty() && !threats.contains(body.getAttacker());
        if (!creepers) threats.removeIf(Things::isCreeper);
        // A creaking takes no harm from her blows (only breaking its heart kills it): never stand and fight one.
        threats.removeIf(threat -> threat.getType() == net.minecraft.entity.EntityType.CREAKING);
        ignoredOnly = present && threats.isEmpty() && ticks == 0;
        if (homeDoor != null && ticks < 60 && seekCover(body, threats)) {
            target = null;
            return Outcome.RUNNING;
        }
        if (homeDoor != null) threats.removeIf(threat -> !body.canSee(threat) || threat.squaredDistanceTo(body) > 2.9 * 2.9);
        if (threats.isEmpty()) {
            // The server can still report the crowd on the other side.
            // Wait half a second rather than resubmitting on every tick.
            target = null;
            return homeDoor != null && ticks < 10 ? Outcome.RUNNING : finish(kills > 0);
        }
        if (target != threats.get(0)) hitTarget = false;
        target = threats.get(0);
        return Outcome.RUNNING;
    }

    @Override
    public Outcome tick(HerBody body) {
        if (++ticks > 600) return finish(false);
        if (homeDoor != null) {
            body.stopMovement();
            Rest.shutDoor(body, homeDoor);
            // Never follow a retreating target through a door, even if
            // it opens again while the server is processing the step.
            if (target != null && target.isAlive() && (!body.canSee(target) || target.squaredDistanceTo(body) > 2.9 * 2.9))
                return pick(body);
        }
        if (body.getHealth() <= giveUpHealth) {
            body.stopMovement();
            var facts = new JsonObject();
            facts.addProperty("health", body.getHealth());
            facts.addProperty("kills", kills);
            return Outcome.fail("start", "low_health", facts);
        }
        if (target == null || !target.isAlive() || target.squaredDistanceTo(body) > radius * radius * 2.25) {
            if (hitTarget && target instanceof net.minecraft.entity.LivingEntity mob && mob.isDead()) kills++;
            body.navigator.cancel();
            return pick(body);
        }
        double distance = Math.sqrt(target.squaredDistanceTo(body));
        boolean ready = body.getAttackCooldownProgress(0) >= 0.95f;
        // Against an archer: shield up while closing in and while the swing recharges, down only to strike.
        guard(body, shoots(target) && (distance > 2.9 || !ready));
        if (distance <= 2.9) {
            body.navigator.cancel();
            body.hands.aimAt(target.getBoundingBox().getCenter());
            // A strike while falling is a critical hit: hop as the swing comes ready, strike on the way down.
            if (ready && canHop(body)) {
                // A sprinting strike is a knockback hit, never a critical one.
                body.setSprinting(false);
                body.setMovement(0, 0, true, false, false);
                return Outcome.RUNNING;
            }
            boolean falling = !body.isOnGround() && body.fallDistance > 0;
            if (!ready || !falling) {
                // Back off a little while the swing recharges, like a careful player.
                boolean back = !ready && homeDoor == null && distance < 1.6;
                boolean edge = back && !levelPath(body, -1.25);
                body.setMovement(back && !edge ? -0.4f : 0, 0, false, edge && body.isOnGround() && !body.isTouchingWater(), false);
            }
            if (!falling && !body.isOnGround()) return Outcome.RUNNING;
            float before = vitality(target);
            if (body.hands.attack(target) && vitality(target) < before) {
                hitTarget = true;
                hits++;
            }
            return Outcome.RUNNING;
        }
        // Close, in the open and on her level: charge straight at it rather than waiting on a path (a skeleton strafes).
        if (distance < 7 && Math.abs(target.getY() - body.getY()) < 1.2 && target instanceof net.minecraft.entity.LivingEntity seen
            && body.canSee(seen) && levelPath(body, 2)) {
            body.navigator.cancel();
            body.hands.aimAt(target.getBoundingBox().getCenter());
            body.setMovement(1, 0, body.horizontalCollision && body.isOnGround(), false, true);
            return Outcome.RUNNING;
        }
        if (!body.navigator.active() || ticks % 20 == 0) {
            Outcome walk = body.navigator.start(target.getBlockPos(), 2.2);
            if (walk.failed()) {
                // Can't reach it (on a ledge, across water): face it and wait for it to come.
                Vec3d centre = target.getBoundingBox().getCenter();
                body.hands.aimAt(centre);
                body.stopMovement();
                return Outcome.RUNNING;
            }
        }
        body.navigator.tick();
        return Outcome.RUNNING;
    }

    /** Direct movement bypasses pathfinding. Check the next few steps on every tick;
     * if there is a gap or a rise let the navigator choose an actual route instead. */
    private boolean levelPath(HerBody body, double length) {
        if (!body.isOnGround()) return false;
        double dx = target.getX() - body.getX(), dz = target.getZ() - body.getZ();
        double horizontal = Math.hypot(dx, dz);
        if (horizontal < 0.01) return false;
        BlockPos last = body.navigator.feet();
        int steps = (int)Math.ceil(Math.abs(length) * 4);
        for (int i = 1; i <= steps; i++) {
            double scale = (length / horizontal) * i / steps;
            BlockPos next = BlockPos.ofFloored(body.getX() + dx * scale, last.getY(), body.getZ() + dz * scale);
            if (next.equals(last)) continue;
            if (!Navigator.canStand(body.getWorld(), next)) return false;
            last = next;
        }
        return true;
    }

    private static float vitality(Entity target) {
        return target instanceof net.minecraft.entity.LivingEntity mob ? mob.getHealth() + mob.getAbsorptionAmount() : 0;
    }

    private boolean seekCover(HerBody body, List<Entity> threats) {
        for (Entity shooter : threats) {
            if (!(shooter instanceof net.minecraft.entity.mob.AbstractSkeletonEntity
                || shooter instanceof net.minecraft.entity.mob.PillagerEntity)
                || !(shooter instanceof net.minecraft.entity.LivingEntity living && living.canSee(body)) || shooter.squaredDistanceTo(body) <= 2.9 * 2.9) continue;
            var world = body.getWorld();
            for (var spot : BlockPos.iterateOutwards(body.getBlockPos(), 2, 0, 2)) {
                if (spot.equals(homeDoor) || !dev.deskpet.minecraft.life.OwnerBlocks.inHome(spot)
                    || !Navigator.canStand(world, spot)) continue;
                var eyes = Vec3d.ofBottomCenter(spot).add(0, body.getStandingEyeHeight(), 0);
                var ray = new net.minecraft.world.RaycastContext(shooter.getEyePos(), eyes,
                    net.minecraft.world.RaycastContext.ShapeType.COLLIDER,
                    net.minecraft.world.RaycastContext.FluidHandling.NONE, shooter);
                if (world.raycast(ray).getType() == net.minecraft.util.hit.HitResult.Type.MISS) continue;
                body.hands.aimAt(Vec3d.ofCenter(spot));
                body.setMovement(0.65f, 0, false, false, false);
                return true;
            }
        }
        return false;
    }

    /** Room to hop in place: on firm ground, dry, not climbing, two clear blocks overhead, not guarding a door. */
    private boolean canHop(HerBody body) {
        return homeDoor == null && body.isOnGround() && !body.isTouchingWater() && !body.isClimbing() && !body.isInLava()
            && body.getWorld().isSpaceEmpty(body, body.getBoundingBox().offset(0, 1.3, 0));
    }

    static boolean shoots(Entity entity) {
        return entity instanceof net.minecraft.entity.ai.RangedAttackMob;
    }

    /** Raise or lower the shield in her off hand. Does nothing without one. */
    static void guard(HerBody body, boolean up) {
        boolean raised = body.isUsingItem() && body.getActiveHand() == Hand.OFF_HAND;
        if (up && !raised && !body.isUsingItem() && body.getOffHandStack().isOf(Items.SHIELD)) body.setCurrentHand(Hand.OFF_HAND);
        else if (!up && raised) body.stopUsingItem();
    }

    private Outcome finish(boolean won) {
        var facts = new JsonObject();
        facts.addProperty("kills", kills);
        facts.addProperty("hits", hits);
        if (!ignoredOnly && hits == 0 && kills == 0) return Outcome.fail("target", "unreachable", facts);
        return Outcome.ok(won || hits > 0, facts);
    }
}
