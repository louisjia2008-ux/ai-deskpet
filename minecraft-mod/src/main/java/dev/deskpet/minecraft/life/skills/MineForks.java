package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonArray;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Things;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.block.FallingBlock;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/** The first walked cell off a junction, never a destination and never an excavation permit. */
final class MineForks {
    private final Map<BlockPos, Direction> doorways = new LinkedHashMap<>();

    void read(JsonArray links, List<BlockPos> route) {
        if (links == null) return;
        if (links.size() > 32) throw new IllegalArgumentException("too many mine forks");
        for (var element : links) {
            var a = element.getAsJsonArray();
            if (a.size() != 4) throw new IllegalArgumentException("invalid mine fork");
            int i = a.get(0).getAsInt(), dx = a.get(1).getAsInt(), dy = a.get(2).getAsInt(), dz = a.get(3).getAsInt();
            if (i < 1 || i >= route.size() || Math.abs(dx) > 1 || Math.abs(dz) > 1
                || Math.abs(dx) + Math.abs(dz) != 1 || dy < -1 || dy > 0)
                throw new IllegalArgumentException("invalid side step");
            var p = route.get(i).add(dx, dy, dz);
            if (route.contains(p) || route.contains(p.up()) || route.contains(p.down())) continue;
            doorways.put(p, Direction.fromVector(dx, 0, dz, null));
        }
    }

    /** Recheck the floor, roof and both walls. A missing wall means the previous doorway
     * is no longer intact: leave it to the normal cave test, even on a known route. */
    void restore(ServerWorld world, Predicate<BlockPos> allowed, Set<BlockPos> retired) {
        doorways.forEach((pos, direction) -> {
            if (!world.isChunkLoaded(pos) || !Navigator.canStand(world, pos) || !allowed.test(pos)
                || !solid(world, pos.down()) || !solid(world, pos.up(3))) return;
            for (int y = 0; y < 3; y++) {
                var cell = pos.up(y);
                if (!world.getFluidState(cell).isEmpty() || Things.nearFluid(world, cell)
                    || !solid(world, cell.offset(direction.rotateYClockwise()))
                    || !solid(world, cell.offset(direction.rotateYCounterclockwise()))) return;
            }
            for (int y = -1; y <= 2; y++) retired.add(pos.up(y));
        });
    }

    private static boolean solid(ServerWorld world, BlockPos at) {
        if (!world.isChunkLoaded(at)) return false;
        var state = world.getBlockState(at);
        return state.isSolidBlock(world, at) && !(state.getBlock() instanceof FallingBlock)
            && !DigOut.belongings(state) && state.getFluidState().isEmpty() && !Things.nearFluid(world, at);
    }
}
