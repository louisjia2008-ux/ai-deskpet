package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import java.io.ByteArrayOutputStream;
import java.time.Instant;
import java.util.Base64;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.CropBlock;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.world.Heightmap;

/** A north-up surface sample for the desktop. Never request a missing chunk or enumerate underground blocks. */
public final class WorldSurface {
    private WorldSurface() {}
    private static final int RADIUS = 40;

    // Wire order shared with world-terrain.ts. Each run has a length, a material and an elevation.
    // At most 81 * 81 * 4 base64 characters, including a worst-case checkerboard.
    public static JsonObject sample(ServerWorld world, BlockPos centre) {
        var cells = new int[81*81];
        var pos = new BlockPos.Mutable();
        int i = 0;
        for (int dz = -RADIUS; dz <= RADIUS; dz++) for (int dx = -RADIUS; dx <= RADIUS; dx++) {
            int column = column(world, centre.getX()+dx, centre.getZ()+dz, pos);
            cells[i++] = column == 0 ? 0 : ((column >>> 16) << 8) | Math.clamp((short)column - centre.getY() + 128, 0, 255);
        }
        var value = new JsonObject();
        value.addProperty("tiles", encode(cells));
        value.addProperty("section", encode(interior(world, centre)));
        value.addProperty("weather", world.isThundering() ? "thunder" : world.isRaining() ? "rain" : "clear");
        value.addProperty("at", Instant.now().toString());
        return value;
    }

    static int column(ServerWorld world, int x, int z, BlockPos.Mutable pos) {
        if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) return 0;
        int y = world.getTopY(Heightmap.Type.WORLD_SURFACE, x, z) - 1;
        if (y < world.getBottomY()) return 0;
        var state = world.getBlockState(pos.set(x, y, z));
        if (state.isOf(Blocks.SHORT_GRASS) || state.isOf(Blocks.TALL_GRASS) || state.isOf(Blocks.FERN)
                || state.isOf(Blocks.LARGE_FERN) || state.isOf(Blocks.LEAF_LITTER)) {
            y = world.getTopY(Heightmap.Type.MOTION_BLOCKING, x, z) - 1;
            state = world.getBlockState(pos.set(x, y, z));
        }
        return (material(state) << 16) | (y & 65535);
    }

    // A horizontal slice at her feet. Cast rays outwards and stop at walls, closed doors and missing chunks.
    static int[] interior(ServerWorld world, BlockPos centre) {
        int[] cells = new int[81*81];
        var pos = new BlockPos.Mutable();
        int y = centre.getY();
        for (int side = 0; side < 4; side++) for (int end = -48; end <= 48; end++) {
            int vx = side == 0 ? -48 : side == 1 ? 48 : end;
            int vz = side == 2 ? -48 : side == 3 ? 48 : end;
            for (int i = 0; i <= 24; i++) {
                int dx = Math.round(vx*i/48f), dz = Math.round(vz*i/48f);
                if (dx*dx + dz*dz > 24*24) break;
                int idx = (40+dz)*81+40+dx;
                if (cells[idx] != 0) {
                    if ((cells[idx] & 255) == 129) break;
                    continue;
                }
                int x = centre.getX()+dx, z = centre.getZ()+dz;
                if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) break;
                var foot = world.getBlockState(pos.set(x, y, z));
                int type = material(foot);
                boolean closed = foot.contains(net.minecraft.state.property.Properties.OPEN)
                    && !foot.get(net.minecraft.state.property.Properties.OPEN);
                var head = world.getBlockState(pos.set(x, y+1, z));
                if (i > 0 && (closed || head.isSolidBlock(world, pos) || foot.isSolidBlock(world, pos.set(x, y, z)))) {
                    cells[idx] = ((type >= 27 && type <= 32 ? type : 25) << 8) | 129;
                    break;
                }
                if (type != 0 && (!foot.isReplaceable() || !foot.getFluidState().isEmpty())) {
                    cells[idx] = (type << 8) | 128;
                } else {
                    var below = world.getBlockState(pos.set(x, y-1, z));
                    int floor = material(below);
                    cells[idx] = ((floor == 0 ? 26 : floor) << 8) | 127;
                }
            }
        }
        return cells;
    }

    private static String encode(int[] cells) {
        var bytes = new ByteArrayOutputStream();
        int previous = -1, run = 0;
        for (int cell : cells) {
            if (previous != cell || run == 255) {
                if (run > 0) { bytes.write(run); bytes.write(previous >> 8); bytes.write(previous); }
                previous = cell;
                run = 0;
            }
            run++;
        }
        bytes.write(run); bytes.write(previous >> 8); bytes.write(previous);
        return Base64.getEncoder().encodeToString(bytes.toByteArray());
    }

    private static int material(BlockState s) {
        if (s.isAir()) return 0;
        if (s.isOf(Blocks.NETHER_PORTAL) || s.isOf(Blocks.END_PORTAL) || s.isOf(Blocks.END_PORTAL_FRAME)) return 27;
        if (s.isOf(Blocks.REDSTONE_WIRE) || s.isOf(Blocks.REDSTONE_LAMP) || s.isOf(Blocks.LEVER) || s.isOf(Blocks.HOPPER)) return 28;
        if (s.isOf(Blocks.CHEST)) return 29;
        if (s.isOf(Blocks.FURNACE)) return 31;
        if (s.isOf(Blocks.CRAFTING_TABLE)) return 32;
        if (s.isIn(BlockTags.DOORS)) return 30;
        if (s.isOf(Blocks.GRASS_BLOCK) || s.isOf(Blocks.MOSS_BLOCK)) return 1;
        if (s.isIn(BlockTags.LEAVES)) return s.isOf(Blocks.SPRUCE_LEAVES) ? 4 : s.isOf(Blocks.CHERRY_LEAVES) ? 5 : 3;
        if (s.getFluidState().isIn(FluidTags.WATER)) return 2;
        if (s.isIn(BlockTags.SAND)) return 6;
        if (s.isOf(Blocks.DIRT_PATH)) return 7;
        if (s.isOf(Blocks.FARMLAND)) return 8;
        if (s.getBlock() instanceof CropBlock crop) return crop.isMature(s) ? 10 : 9;
        if (s.isIn(BlockTags.PLANKS)) return 11;
        if (s.isIn(BlockTags.LOGS)) return 12;
        if (s.isIn(BlockTags.DIRT)) return 13;
        if (s.isOf(Blocks.SNOW) || s.isOf(Blocks.SNOW_BLOCK) || s.isOf(Blocks.POWDER_SNOW)) return 14;
        if (s.isIn(BlockTags.ICE)) return 15;
        if (s.getFluidState().isIn(FluidTags.LAVA)) return 16;
        if (s.isOf(Blocks.GRAVEL)) return 17;
        if (s.isIn(BlockTags.FLOWERS)) return 18;
        if (s.isOf(Blocks.COBBLESTONE) || s.isOf(Blocks.STONE_BRICKS)) return 19;
        if (s.isOf(Blocks.NETHERRACK)) return 20;
        if (s.isOf(Blocks.END_STONE)) return 21;
        if (s.isOf(Blocks.STONE) || s.isOf(Blocks.DEEPSLATE)) return 22;
        if (s.isIn(BlockTags.BEDS)) return 23;
        return 24;
    }
}
