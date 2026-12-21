package dev.deskpet.minecraft.gametest;

import java.lang.reflect.Field;
import java.util.ArrayList;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.SpawnReason;
import net.minecraft.entity.ai.brain.task.BreezeShootTask;
import net.minecraft.entity.ai.brain.task.CrossbowAttackTask;
import net.minecraft.entity.ai.brain.task.SonicBoomTask;
import net.minecraft.entity.ai.goal.BowAttackGoal;
import net.minecraft.entity.ai.goal.CrossbowAttackGoal;
import net.minecraft.entity.ai.goal.Goal;
import net.minecraft.entity.ai.goal.GoalSelector;
import net.minecraft.entity.ai.goal.ProjectileAttackGoal;
import net.minecraft.entity.attribute.EntityAttributes;
import net.minecraft.entity.boss.dragon.phase.StrafePlayerPhase;
import net.minecraft.entity.mob.AbstractSkeletonEntity;
import net.minecraft.entity.mob.GuardianEntity;
import net.minecraft.entity.mob.MobEntity;
import net.minecraft.entity.mob.ZombieEntity;
import net.minecraft.entity.projectile.ProjectileEntity;
import net.minecraft.item.CrossbowItem;
import net.minecraft.item.Items;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;

final class GoalParameters {
    private static Object field(Object object, String name) throws ReflectiveOperationException {
        Class<?> start = object instanceof Class<?> type ? type : object.getClass();
        for (Class<?> t = start; t != null; t = t.getSuperclass()) {
            Field f;
            try {
                f = t.getDeclaredField(name);
            } catch (NoSuchFieldException e) {
                continue;
            }
            f.setAccessible(true);
            return f.get(object instanceof Class<?> ? null : object);
        }
        throw new NoSuchFieldException(start + "." + name);
    }

    static int number(Object object, String name) throws ReflectiveOperationException {
        return ((Number) field(object, name)).intValue();
    }

    private static Object call(Object object, Class<?> type, String name) throws ReflectiveOperationException {
        var method = type.getDeclaredMethod(name);
        method.setAccessible(true);
        return method.invoke(object);
    }

    static boolean sunburn(MobEntity mob) throws ReflectiveOperationException {
        if (mob.isFireImmune() || !GoalCode.daylightIgnites(mob.getClass())) return false;
        return !(mob instanceof ZombieEntity) || (boolean) call(mob, ZombieEntity.class, "burnsInDaylight");
    }

    static void ranged(TestContext c, MobEntity mob, MechanicsTests.Facts f) throws ReflectiveOperationException {
        if (mob instanceof AbstractSkeletonEntity && mob.getType() != EntityType.WITHER_SKELETON) {
            var bow = field(mob, "bowAttackGoal");
            int regular = (int) call(mob, AbstractSkeletonEntity.class, "getRegularAttackInterval");
            int hard = (int) call(mob, AbstractSkeletonEntity.class, "getHardAttackInterval");
            f.attack("bow", Math.sqrt(number(bow, "squaredRange")), regular, regular, "goal");
            f.add("chargeTicks", GoalCode.bowDraw(BowAttackGoal.class), "goal");
            f.add("hardIntervalTicks", hard, "goal");
            return;
        }
        var selector = (GoalSelector) field(mob, "goalSelector");
        for (var entry : selector.getGoals()) {
            Goal goal = entry.getGoal();
            if (goal instanceof ProjectileAttackGoal) {
                f.attack("projectile", (float) field(goal, "maxShootRange"), number(goal, "minIntervalTicks"),
                    number(goal, "maxIntervalTicks"), "goal");
            } else if (goal instanceof BowAttackGoal<?>) {
                int ticks = number(goal, "attackInterval");
                f.attack("bow", Math.sqrt(number(goal, "squaredRange")), ticks, ticks, "goal");
                f.add("chargeTicks", GoalCode.bowDraw(BowAttackGoal.class), "goal");
            } else if (goal instanceof CrossbowAttackGoal<?>) {
                int[] delay = GoalCode.randomDelay(goal.getClass(), "tick", "chargedTicksLeft");
                crossbow(f, mob, Math.sqrt(number(goal, "squaredRange")), delay);
            } else switch (goal.getClass().getSimpleName()) {
                case "ShootFireballGoal" -> fireballs(c, mob, goal, f);
                case "FireBeamGoal" -> {
                    goal.start();
                    int ticks = ((GuardianEntity) mob).getWarmupTime() - number(goal, "beamTicks");
                    f.attack("beam", mob.getAttributeValue(EntityAttributes.FOLLOW_RANGE), ticks, ticks, "goal");
                    f.add("range", mob.getAttributeValue(EntityAttributes.FOLLOW_RANGE), "attribute");
                }
                case "ShootBulletGoal" -> {
                    int[] delay = GoalCode.randomDelay(goal.getClass(), "tick", "counter");
                    f.attack("bullet", GoalCode.distanceLimit(goal.getClass(), "tick"), delay[0], delay[1], "goal");
                }
                case "ConjureFangsGoal" -> {
                    int ticks = (int) call(goal, goal.getClass(), "startTimeDelay");
                    f.attack("fangs", GoalCode.fangLine(goal.getClass()), ticks, ticks, "goal");
                }
            }
        }
        brainAttacks(mob, f);
    }

    private static void brainAttacks(MobEntity mob, MechanicsTests.Facts f) throws ReflectiveOperationException {
        if (mob.getType() == EntityType.PIGLIN) {
            int[] delay = GoalCode.randomDelay(CrossbowAttackTask.class, "tickState", "chargingCooldown");
            crossbow(f, mob, ((CrossbowItem) Items.CROSSBOW).getRange(), delay);
        } else if (mob.getType() == EntityType.BREEZE) {
            Class<?> task = BreezeShootTask.class;
            int ticks = number(task, "SHOOT_COOLDOWN_EXPIRY");
            f.attack("wind", Math.sqrt(number(task, "MAX_SQUARED_RANGE")), ticks, ticks, "goal");
            f.add("chargeTicks", number(task, "SHOOT_CHARGING_EXPIRY"), "goal");
            f.add("recoverTicks", number(task, "RECOVER_EXPIRY"), "goal");
        } else if (mob.getType() == EntityType.WARDEN) {
            Class<?> task = SonicBoomTask.class;
            int ticks = number(task, "RUN_TIME") + number(task, "COOLDOWN");
            f.attack("sonic", number(task, "HORIZONTAL_RANGE"), ticks, ticks, "goal");
            f.add("verticalRange", number(task, "VERTICAL_RANGE"), "goal");
        } else if (mob.getType() == EntityType.ENDER_DRAGON) {
            Class<?> phase = StrafePlayerPhase.class;
            int aim = number(phase, "MINIMUM_TARGET_SPOT_AMOUNT");
            // A single shot per strafing phase. The inter-phase delay has no fixed maximum.
            f.attack("strafe", GoalCode.distanceLimit(phase, "serverTick"), aim, aim, "goal");
            f.add("maxIntervalTicks", null, "goal");
        }
    }

    private static void crossbow(MechanicsTests.Facts f, MobEntity mob, double range, int[] delay) {
        f.attack("crossbow", range, delay[0], delay[1], "goal");
        f.add("chargeTicks", CrossbowItem.getPullTime(Items.CROSSBOW.getDefaultStack(), mob), "goal");
    }

    /** Count actual releases in an uninterrupted volley. Remove each projectile before the world ticks. */
    private static void fireballs(TestContext c, MobEntity mob, Goal goal, MechanicsTests.Facts f)
        throws ReflectiveOperationException {
        var world = c.getWorld();
        var origin = c.getAbsolutePos(new BlockPos(5, 12, 5)).toCenterPos();
        var target = EntityType.COW.create(world, SpawnReason.COMMAND);
        mob.setPosition(origin);
        mob.setSilent(true);
        target.setPosition(origin.add(10, 0, 0));
        mob.setTarget(target);
        var shots = new ArrayList<Integer>();
        goal.start();
        for (int tick = 1; tick <= 400 && shots.size() < 4; tick++) {
            goal.tick();
            for (var projectile : world.getEntitiesByClass(ProjectileEntity.class,
                mob.getBoundingBox().expand(8), entity -> entity.getOwner() == mob)) {
                shots.add(tick);
                projectile.discard();
            }
        }
        goal.stop();
        if (shots.size() != 4) throw c.createError("No complete volley " + mob.getType() + ": " + shots);
        boolean blaze = mob.getType() == EntityType.BLAZE;
        double range = blaze ? (double) call(goal, goal.getClass(), "getFollowRange")
            : GoalCode.distanceLimit(goal.getClass(), "tick");
        int first = shots.get(1) - shots.get(0), last = shots.get(3) - shots.get(2);
        f.attack("fireball", range, Math.min(first, last), Math.max(first, last), "measured");
        f.add("range", range, "goal");
    }
}
