package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.LeavesBlock;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/** Find one short, level step along a canopy to a tree rooted in soil. */
final class CanopyExit {
    private record Route(BlockPos feet, BlockPos first) {}

    static boolean leaf(BlockState state) {
        return state.isIn(BlockTags.LEAVES) && state.contains(LeavesBlock.PERSISTENT)
            && !state.get(LeavesBlock.PERSISTENT) && state.getFluidState().isEmpty();
    }

    private static boolean rooted(ServerWorld world, BlockPos support, Predicate<BlockPos> permitted) {
        var wood = world.getBlockState(support);
        if (!wood.isIn(BlockTags.LOGS) || !world.getBlockState(support.down()).isOf(wood.getBlock())) return false;
        for (int depth = 0; depth < 24; depth++) {
            var log = support.down(depth);
            if (!permitted.test(log) || !DigOut.safeToDig(world, log)) return false;
            if (!world.getBlockState(log.down()).isOf(wood.getBlock()))
                return permitted.test(log.down()) && Things.naturalTreeBase(world, log);
        }
        return false;
    }

    static BlockPos towardTrunk(HerBody body, BlockPos feet, Set<BlockPos> tried) {
        var world = body.getWorld();
        if (!leaf(world.getBlockState(feet.down())) || !world.isRegionLoaded(feet.add(-6, -1, -6), feet.add(6, 2, 6))) return null;
        var outside = PlanService.gatheringArea(body);
        Predicate<BlockPos> permitted = pos -> !OwnerBlocks.isKept(pos) && !OwnerBlocks.nearPlacement(pos)
            && !OwnerBlocks.nearHome(pos, 2) && outside.test(pos);
        if (!permitted.test(feet.down())) return null;
        var queue = new ArrayDeque<Route>();
        var seen = new HashSet<BlockPos>(tried);
        seen.add(feet);
        queue.add(new Route(feet, null));
        while (!queue.isEmpty()) {
            var route = queue.poll();
            for (var side : Direction.Type.HORIZONTAL) {
                var at = route.feet().offset(side);
                if (!seen.add(at) || at.getSquaredDistance(feet) > 16 || !permitted.test(at.down())) continue;
                var support = world.getBlockState(at.down());
                boolean trunk = rooted(world, at.down(), permitted);
                if (!trunk && !leaf(support)) continue;
                if (!clearable(world, at, support, trunk, permitted) || !clearable(world, at.up(), support, trunk, permitted)) continue;
                var first = route.first() == null ? at : route.first();
                if (trunk) return first;
                queue.add(new Route(at, first));
            }
        }
        return null;
    }

    private static boolean clearable(ServerWorld world, BlockPos cell, BlockState support, boolean trunk, Predicate<BlockPos> permitted) {
        var state = world.getBlockState(cell);
        return permitted.test(cell) && (state.isAir() || state == Blocks.SNOW.getDefaultState()
            || (leaf(state) || trunk && state.isOf(support.getBlock())) && DigOut.safeToDig(world, cell));
    }
}
