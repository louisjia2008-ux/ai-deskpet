package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonArray;
import dev.deskpet.minecraft.life.Things;
import java.util.HashSet;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/** Compact local coordinates and block identifiers from inspected cells only.
 * No entities, container contents, unseen terrain or generated preview blocks. */
final class HomeScan {
    private HomeScan() {}

    private static void append(JsonArray out, ServerWorld world, BlockPos pos, int x, int y, int z, int stage) {
        var state = world.getBlockState(pos);
        if (state.isAir()) return;
        String id = Things.id(state.getBlock());
        var cell = new JsonArray();
        cell.add(x);
        cell.add(y);
        cell.add(z);
        cell.add(stage);
        cell.add(id.startsWith("minecraft:") ? id.substring(10) : "other");
        out.add(cell);
    }

    static JsonArray interior(ServerWorld world, BlockPos origin, Direction facing) {
        var blocks = new JsonArray();
        for (int x = 0; x <= 4; x++) for (int y = 0; y <= 3; y++) for (int z = 0; z <= 4; z++) {
            var pos = origin.offset(facing.rotateYClockwise(), x - 2).offset(facing, -z).up(y);
            append(blocks, world, pos, x, y, z, 1);
        }
        return blocks;
    }

    static BlockPos local(BlockPos origin, Direction facing, BlockPos pos) {
        var right = facing.rotateYClockwise();
        var d = pos.subtract(origin);
        return new BlockPos(d.getX() * right.getOffsetX() + d.getZ() * right.getOffsetZ() + 2, d.getY(),
            -(d.getX() * facing.getOffsetX() + d.getZ() * facing.getOffsetZ()));
    }

    static JsonArray additions(ServerWorld world, BlockPos origin, Direction facing, HomeDesign design) {
        var blocks = new JsonArray();
        var seen = new HashSet<BlockPos>();
        for (var part : design.parts) {
            if (!part.present(world) || !seen.add(part.pos())) continue;
            var cell = local(origin, facing, part.pos());
            append(blocks, world, part.pos(), cell.getX(), cell.getY(), cell.getZ(), part.phase());
        }
        return blocks;
    }
}
