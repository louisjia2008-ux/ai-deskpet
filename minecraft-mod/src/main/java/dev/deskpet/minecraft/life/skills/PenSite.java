package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/** Scan outward a ring at a time, on loaded ground only. No levelling or digging a foundation. */
final class PenSite {
    static final int RANGE = 40;
    /** A bed will not let her sleep with a monster within 8 blocks of it. A pillager patrol that wanders in and is shut
     * in stays there for good, so no new pen cell comes that close to her bed. */
    static final int BEDSIDE = 10;
    private final BlockPos home, bed;
    private int radius = 5;

    PenSite(BlockPos home, BlockPos bed) { this.home = home; this.bed = bed; }
    boolean exhausted() { return radius > RANGE; }

    Pen next(HerBody body) {
        var world = body.getWorld();
        var allowed = PlanService.gatheringArea(body);
        int r = radius++;
        Pen best = null;
        double score = Double.MAX_VALUE;
        for (int x = -r; x <= r; x++) for (int z = -r; z <= r; z++) {
            if (Math.max(Math.abs(x), Math.abs(z)) != r || x*x + z*z > RANGE*RANGE) continue;
            var centre = home.add(x, 0, z);
            if (!world.isRegionLoaded(centre.add(-8, -1, -8), centre.add(8, 2, 8))) continue;
            centre = centre.withY(Things.surfaceY(world, centre.getX(), centre.getZ()));
            if (Math.abs(centre.getY() - home.getY()) > 8 || OwnerBlocks.nearHome(centre, 4)
                || !natural(world, centre.down())) continue;
            for (var in : Direction.Type.HORIZONTAL) {
                var pen = new Pen(centre.offset(in, -2), in);
                double cost = pen.gate().getSquaredDistance(home);
                if (cost >= score || besideBed(pen, bed) || !clear(body, pen, false, allowed) || !approach(world, pen)) continue;
                best = pen;
                score = cost;
            }
        }
        return best;
    }

    static boolean besideBed(Pen pen, BlockPos bed) {
        if (bed == null) return false;
        for (int z = 0; z <= 5; z++) for (int x = -2; x <= 2; x++) {
            var cell = pen.at(x, z);
            if (Math.abs(cell.getX() - bed.getX()) < BEDSIDE && Math.abs(cell.getZ() - bed.getZ()) < BEDSIDE) return true;
        }
        return false;
    }

    static boolean clear(HerBody body, Pen pen, boolean resume, Predicate<BlockPos> allowed) {
        var world = body.getWorld();
        if (!pen.loaded(world)) return false;
        for (int z = 0; z <= 5; z++) for (int x = -2; x <= 2; x++) {
            var cell = pen.at(x, z);
            if (!natural(world, cell.down()) || OwnerBlocks.nearHome(cell, 2)
                || OwnerBlocks.nearPlacement(cell) || !allowed.test(cell) || !allowed.test(cell.down())
                || !world.canEntityModifyAt(body, cell) || !empty(world.getBlockState(cell.up()))) return false;
            var here = world.getBlockState(cell);
            if (empty(here)) continue;
            if (!resume || !here.getFluidState().isEmpty()) return false;
            if (cell.equals(pen.gate()) ? !pen.hasGate(world) : !here.isIn(BlockTags.WOODEN_FENCES)
                || z != 0 && z != 5 && Math.abs(x) != 2) return false;
        }
        return true;
    }

    // One dry shoulder all round. Also require a level run-up so the herd can line up at the gate.
    static boolean approach(ServerWorld world, Pen pen) {
        for (int z = -1; z <= 6; z++) for (int x = -3; x <= 3; x++) {
            if (z != -1 && z != 6 && Math.abs(x) != 3) continue;
            var at = pen.at(x, z);
            int y = Things.surfaceY(world, at.getX(), at.getZ());
            if (Math.abs(y - at.getY()) > 1 || !natural(world, at.withY(y - 1))) return false;
        }
        for (int z = -1; z >= -3; z--) {
            var at = pen.at(0, z);
            if (!natural(world, at.down()) || !empty(world.getBlockState(at)) || !empty(world.getBlockState(at.up()))
                || !Navigator.canStand(world, at) || OwnerBlocks.nearPlacement(at)) return false;
        }
        return true;
    }

    static boolean empty(BlockState state) {
        return state.getFluidState().isEmpty() && (state.isAir() || state.isOf(Blocks.SHORT_GRASS)
            || state.isOf(Blocks.TALL_GRASS) || state.isOf(Blocks.FERN) || state.isOf(Blocks.LARGE_FERN)
            || state.isOf(Blocks.DEAD_BUSH) || state.isOf(Blocks.LEAF_LITTER) || state.isOf(Blocks.WILDFLOWERS)
            || state.isOf(Blocks.SHORT_DRY_GRASS) || state.isOf(Blocks.TALL_DRY_GRASS)
            || state.isIn(BlockTags.SMALL_FLOWERS) && !state.isOf(Blocks.WITHER_ROSE)
            || state == Blocks.SNOW.getDefaultState());
    }

    private static boolean natural(ServerWorld world, BlockPos soil) {
        var floor = world.getBlockState(soil);
        return floor.isSolidBlock(world, soil) && floor.getFluidState().isEmpty() && !OwnerBlocks.isKept(soil)
            && (floor.isIn(BlockTags.DIRT) || floor.isIn(BlockTags.BASE_STONE_OVERWORLD)
                || floor.isIn(BlockTags.SAND) || floor.isOf(Blocks.GRAVEL) || floor.isOf(Blocks.SNOW_BLOCK)
                || floor.isIn(BlockTags.TERRACOTTA));
    }
}
