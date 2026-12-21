package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import net.minecraft.block.Blocks;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.util.math.BlockPos;

/** A single morning on a low, exposed mesa terrace, starting and ending near home.
 * Choose by walking elevation and the visible surface, never by buried blocks. */
public final class StoneQuarry implements Skill {
    private enum Phase { WALK, DIG, RETURN }
    private final BlockPos home;
    private final Mine quarry = Mine.lowerBench();
    private BlockPos lip;
    private Phase phase;
    private Outcome result;

    public StoneQuarry(BlockPos home) { this.home = home; }

    @Override public String name() { return "mine"; }

    public static int stoneUses(HerBody body) {
        int uses = 0;
        for (var stack : body.getInventory().getMainStacks()) {
            if (stack.isSuitableFor(Blocks.STONE.getDefaultState()))
                uses += Math.max(0, stack.getMaxDamage() - stack.getDamage() - 1);
        }
        return uses;
    }

    private boolean ready(HerBody body, boolean leaving) {
        var world = body.getWorld();
        long time = Math.floorMod(world.getTimeOfDay(), 24000L);
        for (var mob : Things.threats(body, leaving ? 16 : 10)) {
            if (!leaving || Things.targeting(mob, body) || mob.squaredDistanceTo(body) < 49
                || body.getBlockY() - mob.getBlockY() < 6 || !(mob instanceof net.minecraft.entity.mob.MobEntity living)
                || living.canSee(body) || (mob.getType() != net.minecraft.entity.EntityType.SKELETON
                    && mob.getType() != net.minecraft.entity.EntityType.ZOMBIE)
                || !Things.terrainScreen(world, mob.getEyePos(), body.getBlockPos())) return false;
        }
        return time >= 500 && time <= 6000 && !world.isRaining() && !world.isThundering()
            && body.getHealth() >= 18 && body.getHungerManager().getFoodLevel() >= 14
            && stoneUses(body) >= 40;
    }

    @Override public Outcome start(HerBody body) {
        var world = body.getWorld();
        BlockPos feet = body.navigator.feet();
        if (home == null || !feet.isWithinDistance(home, 33) || !OwnerBlocks.inHome(home) || !Navigator.canStand(world, home))
            return Outcome.fail("start", "unknown_home");
        if (!ready(body, true)) return Outcome.fail("interrupted", "not_ready");
        var outside = PlanService.gatheringArea(body);
        lip = Navigator.nearestDryRoundTrip(world, feet, 5600, spot -> {
            int drop = home.getY() - spot.getY();
            if (drop < 15 || drop > 23 || spot.getSquaredDistance(home) > 42 * 42 || OwnerBlocks.nearHome(spot, 8)) return false;
            var floor = spot.down();
            return world.getBlockState(floor).isIn(BlockTags.TERRACOTTA) && world.isSkyVisible(spot)
                && outside.test(floor) && !OwnerBlocks.isKept(floor) && !OwnerBlocks.nearPlacement(floor)
                && !Things.nearFluid(world, floor);
        });
        if (lip == null) return Outcome.fail("target", "no_lower_terrace");
        phase = Phase.WALK;
        var walk = body.navigator.startPasture(lip, 0, feet);
        return walk.running() || walk.failed() ? walk : begin(body);
    }

    private Outcome begin(HerBody body) {
        phase = Phase.DIG;
        if (!body.navigator.feet().equals(lip) || !ready(body, false))
            return headHome(body, Outcome.fail("interrupted", "quarry_unsafe"));
        var work = quarry.start(body);
        return work.running() ? work : headHome(body, work);
    }

    private Outcome headHome(HerBody body, Outcome work) {
        if (!body.navigator.feet().equals(lip)) return Outcome.fail("start", "stuck_in_pit");
        result = work;
        result.facts().add("terrace", Things.pos(lip));
        phase = Phase.RETURN;
        var walk = body.navigator.startExploring(home, 0);
        return walk.running() || walk.failed() ? walk : finished(body);
    }

    private Outcome finished(HerBody body) {
        if (!body.navigator.feet().equals(home)) return Outcome.fail("target", "return_incomplete");
        result.facts().addProperty("returned", true);
        return result;
    }

    @Override public Outcome tick(HerBody body) {
        if (phase == Phase.DIG) {
            var work = quarry.tick(body);
            return work.running() ? work : headHome(body, work);
        }
        var walk = body.navigator.tick();
        if (walk.running() || walk.failed()) return walk;
        return phase == Phase.WALK ? begin(body) : finished(body);
    }
}
