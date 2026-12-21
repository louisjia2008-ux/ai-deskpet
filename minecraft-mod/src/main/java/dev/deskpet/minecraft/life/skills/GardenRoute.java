package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.List;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EntityType;
import net.minecraft.util.math.BlockPos;
import net.minecraft.world.GameMode;
import net.minecraft.world.World;

/** Shared boundary for a single food trip. The anchor and health floor
 * stay fixed through planting, pickup, replanning and the walk back. */
record GardenRoute(BlockPos home, float health, boolean harvesting) {
    /** The nine floor cells inside the original walls. The doorstep is two blocks out. */
    boolean inside(HerBody body) {
        BlockPos feet = body.navigator.feet();
        return !body.isSleeping() && feet.getY() == home.getY() && feet.getSquaredDistance(home) <= 2
            && OwnerBlocks.coversHome(home, feet);
    }

    // Only a fully screened population well below the ridge can be present.
    // Check every planned step, then recheck her actual feet on each tick.
    private boolean screened(HerBody body, List<Entity> threats, BlockPos feet) {
        var world = body.getWorld();
        if (!world.isChunkLoaded(feet) || !world.getFluidState(feet).isEmpty()
                || Math.abs(feet.getY() - home.getY()) > 2 || feet.getSquaredDistance(home) > 22 * 22) return false;
        for (var mob : threats) {
            if (harvesting && health < 12 && body.getHungerManager().getFoodLevel() <= 6
                    && Things.ledgeBelow(body, mob, feet)) continue;
            if (mob.getType() != EntityType.SKELETON && mob.getType() != EntityType.ZOMBIE
                || Things.targeting(mob, body) || mob == body.getAttacker() || feet.getY() - mob.getBlockY() < 8
                || !(mob instanceof net.minecraft.entity.mob.MobEntity living) || living.canSee(body)) return false;
            if (mob.getEyePos().squaredDistanceTo(feet.toCenterPos()) <= 18 * 18
                    && !Things.terrainScreen(world, mob.getEyePos(), feet)) return false;
        }
        return true;
    }

    boolean safe(HerBody body) {
        var world = body.getWorld();
        return body.isAlive() && body.getHealth() >= health && !body.isSleeping() && !body.isTouchingWater()
            && body.interactionManager.getGameMode() == GameMode.SURVIVAL && world.getRegistryKey().equals(World.OVERWORLD)
            && world.isDay() && !world.isRaining() && !world.isThundering()
            && screened(body, Things.threats(body, 16), body.navigator.feet());
    }

    Outcome walk(HerBody body, BlockPos goal, double reach, boolean topFace) {
        var threats = Things.threats(body, 16);
        var outside = PlanService.gatheringArea(body);
        var checked = new java.util.HashMap<BlockPos, Boolean>();
        return body.navigator.startGarden(goal, reach, topFace, home,
            p -> checked.computeIfAbsent(p.toImmutable(),
                cell -> !OwnerBlocks.nearPlacement(cell) && (OwnerBlocks.inHome(cell) || outside.test(cell))
                    && Navigator.canStand(body.getWorld(), cell) && screened(body, threats, cell)));
    }
}
