package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.Navigator;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.SlabBlock;
import net.minecraft.block.enums.SlabType;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/** Additions use the original hut's coordinates. Nothing replaces its door, walls, roof or furniture. */
final class HomeDesign {
    enum Material {
        PLANK(s -> s.isIn(ItemTags.PLANKS), b -> b.isIn(BlockTags.PLANKS)),
        LOG(s -> s.isIn(ItemTags.LOGS), b -> b.isIn(BlockTags.LOGS)),
        STONE(s -> s.isOf(Items.COBBLESTONE), b -> b.isOf(Blocks.COBBLESTONE)),
        CLAY(s -> s.getItem() instanceof net.minecraft.item.BlockItem item
            && item.getBlock().getDefaultState().isIn(BlockTags.TERRACOTTA), b -> b.isIn(BlockTags.TERRACOTTA)),
        SLAB(s -> s.isOf(Items.COBBLESTONE_SLAB), b -> b.isOf(Blocks.COBBLESTONE_SLAB)
            && b.get(SlabBlock.TYPE) == SlabType.BOTTOM),
        TABLE(s -> s.isOf(Items.CRAFTING_TABLE), b -> b.isOf(Blocks.CRAFTING_TABLE)),
        BARREL(s -> s.isOf(Items.BARREL), b -> b.isOf(Blocks.BARREL)),
        WINDOW(s -> s.isOf(Items.GLASS) || s.isIn(ItemTags.WOODEN_FENCES),
            b -> b.isOf(Blocks.GLASS) || b.isIn(BlockTags.WOODEN_FENCES)),
        LIGHT(s -> s.isOf(Items.TORCH), b -> b.isOf(Blocks.TORCH) || b.isOf(Blocks.WALL_TORCH));

        final Predicate<ItemStack> item;
        final Predicate<BlockState> matches;

        Material(Predicate<ItemStack> item, Predicate<BlockState> matches) {
            this.item = item;
            this.matches = matches;
        }
    }

    record Part(BlockPos pos, Material material, int phase, boolean footing, boolean garden) {
        Part(BlockPos pos, Material material, int phase, boolean footing) {
            this(pos, material, phase, footing, false);
        }

        boolean present(ServerWorld world) {
            BlockState state = world.getBlockState(pos);
            return state.getFluidState().isEmpty() && (material.matches.test(state)
                || garden && !state.hasBlockEntity() && (phase == 2 && state.isIn(BlockTags.SAPLINGS)
                    || phase == 4 && lowFlowers(world, pos))
                || footing && state.isFullCube(world, pos) && !state.hasBlockEntity()
                    && (state.isIn(BlockTags.DIRT) || state.isIn(BlockTags.BASE_STONE_OVERWORLD)
                        || state.isIn(BlockTags.TERRACOTTA) || state.isIn(BlockTags.SAND) || state.isOf(Blocks.GRAVEL)
                        || state.isOf(Blocks.SNOW_BLOCK)));
        }
    }

    private final BlockPos origin;
    private final Direction facing;
    private final boolean gable;
    private final boolean terrace;
    final List<Part> parts = new ArrayList<>();
    final String wing;
    final int span;

    HomeDesign(BlockPos origin, Direction facing, String style, String wing, int span) {
        this.origin = origin;
        this.facing = facing;
        this.gable = style.equals("gable");
        this.terrace = style.equals("terrace");
        this.wing = wing;
        this.span = span;
    }

    BlockPos at(int x, int y, int z) {
        return origin.offset(facing.rotateYClockwise(), x - 2).offset(facing, -z).up(y);
    }

    int width() { return 5 + (wing.equals("back") ? 0 : span); }
    int depth() { return 7 + (wing.equals("back") ? span : 0); }

    BlockPos min() { return at(wing.equals("left") ? -span : 0, -2, -2); }
    BlockPos max() { return at(wing.equals("right") ? 4 + span : 4, 5, depth() - 3); }

    boolean overRoof(BlockPos pos) {
        var local = HomeScan.local(origin, facing, pos);
        int x = local.getX(), z = local.getZ();
        if (x >= 0 && x <= 4 && z >= -1 && z <= 4) return true;
        return switch (wing) {
            case "left" -> x < 0 && x >= -span && z >= 0 && z <= 4;
            case "right" -> x > 4 && x <= 4 + span && z >= 0 && z <= 4;
            case "back" -> z > 4 && z <= 4 + span && x >= 0 && x <= 4;
            default -> false;
        };
    }

    // Fill shallow gaps under a pier. Never span a ravine.
    private void foot(ServerWorld world, int x, int z, int phase) {
        BlockPos low = at(x, 0, z);
        while (low.getY() > origin.getY() - 2 && !world.getBlockState(low).isFullCube(world, low)
                && !world.getBlockState(low.down()).isFullCube(world, low.down())) low = low.down();
        for (int y = low.getY() - origin.getY(); y <= 0; y++)
            parts.add(new Part(at(x, y, z), Material.STONE, phase, true));
    }

    // Keep two existing single steps instead of raising the outer climb to two blocks.
    private boolean downhillStep(ServerWorld world) {
        var middle = at(2, 0, -2);
        var outside = at(2, -1, -3);
        int dx = facing.getOffsetX(), dz = facing.getOffsetZ();
        return world.getBlockState(middle.down()).isFullCube(world, middle.down())
            && world.getFluidState(middle).isEmpty() && world.getFluidState(outside).isEmpty()
            && Navigator.canStand(world, middle) && Navigator.canStand(world, outside)
            && outside.equals(Navigator.step(world, middle, dx, dz))
            && middle.equals(Navigator.step(world, outside, -dx, -dz))
            && at(2, 1, -1).equals(Navigator.step(world, middle, -dx, -dz));
    }

    /** Both front benches are also stairs onto the eaves, one block at a time.
     * Leave the whole centre open so she can jump onto rising ground beyond the door. */
    void porch(ServerWorld world) {
        if (downhillStep(world)) parts.add(new Part(at(2, -1, -2), Material.STONE, 2, true));
        else foot(world, 2, -2, 2);
        // A pair of short eaves leaves a natural nest and its flight path intact.
        boolean shortEaves = world.getBlockState(at(1, 3, -1)).isOf(Blocks.BEE_NEST)
            || world.getBlockState(at(3, 3, -1)).isOf(Blocks.BEE_NEST);
        for (int x : new int[] {0, 4}) {
            int inner = x == 0 ? 1 : 3;
            // The first outdoor workbench can be flush with the ground. Leave
            // that desktop exposed. The opposite bench still leads to the roof.
            var floor = at(inner, 0, -2);
            boolean bench = world.getBlockState(floor).isOf(Blocks.CRAFTING_TABLE);
            if (bench) parts.add(new Part(floor, Material.TABLE, 2, false));
            else foot(world, inner, -2, 2);
            foot(world, x, -2, 2);
            foot(world, x, -1, 2);
            // A replanted sapling can keep the inner seat as a planting bed.
            // Never count vegetation as the support of a post or as the doorstep.
            Material trim = terrace ? Material.CLAY : gable ? Material.PLANK : Material.STONE;
            if (!bench) parts.add(new Part(at(inner, 1, -2), trim, 2, true, true));
            parts.add(new Part(at(x, 1, -2), Material.STONE, 2, true));
            parts.add(new Part(at(x, 1, -1), Material.STONE, 2, true));
            // The lamp stands on the top step, not a timber post. Keep a
            // solid bank here just as on the lower step. Both still need
            // clearance and ownership checks before the first placement.
            parts.add(new Part(at(x, 2, -2), trim, 2, true));
            parts.add(new Part(at(x, 2, -1), Material.LOG, 2, false));
            parts.add(new Part(at(x, 3, -1), Material.LOG, 2, false));
            Part eave = new Part(at(inner, 3, -1), gable || terrace ? Material.PLANK : Material.STONE, 2, false);
            if (!shortEaves || eave.present(world)) parts.add(eave);
        }
    }

    /** Keep the centre clear. The low front corner is reached via the
     * porch steps. The raised corners shelter the far end of the deck. */
    private void terraceRoof() {
        for (int z = 4; z >= 0; z--) for (int x = 0; x < 5; x++) {
            if (x != 0 && x != 4 && z != 0 && z != 4) continue;
            parts.add(new Part(at(x, 4, z), x == 1 || x == 3 ? Material.LOG : Material.CLAY, 3, false));
        }
        for (int x : new int[] {0, 4}) parts.add(new Part(at(x, 5, 4), Material.CLAY, 3, false));
        parts.add(new Part(at(4, 5, 1), Material.CLAY, 3, false));
        parts.add(new Part(at(4, 5, 0), Material.CLAY, 3, false));
        parts.add(new Part(at(3, 5, 0), Material.CLAY, 3, false));
        for (int x : new int[] {1, 3}) parts.add(new Part(at(x, 5, 4), Material.LIGHT, 3, false));
    }

    /** In the badlands even cobble can be a long trip away. Substitute a
     * whole course only when the clay is in hand. Existing blocks always
     * decide the material on subsequent inspections, including after reload. */
    void localClay(ServerWorld world, int clay, int stone, int logs, int planks) {
        if (!terrace) return;
        int masonry = 0, timber = 0, eaves = 0;
        for (var part : parts) {
            if (part.present(world)) continue;
            if (part.material == Material.CLAY) clay--;
            if (part.phase > 3 || Material.CLAY.matches.test(world.getBlockState(part.pos))) continue;
            if (part.material == Material.STONE) masonry++;
            if (part.material == Material.LOG) timber++;
            if (part.phase == 2 && part.material == Material.PLANK) eaves++;
        }
        boolean clayBase = stone < masonry && clay >= masonry;
        if (clayBase) clay -= masonry;
        boolean clayPosts = logs < timber + 2 && clay >= timber;
        if (clayPosts) clay -= timber;
        // An isolated mesa sometimes has neither trees nor two spare
        // boards. Keep the last two logs and both steps up to the roof.
        boolean clayEaves = planks < eaves && logs <= 2 && clay >= eaves;
        parts.replaceAll(part -> {
            if (part.phase > 3) return part;
            boolean useClay;
            if (part.material == Material.LOG) useClay = clayPosts;
            else if (part.material == Material.STONE) useClay = clayBase;
            else if (part.phase == 2 && part.material == Material.PLANK) useClay = clayEaves;
            else return part;
            var state = world.getBlockState(part.pos);
            if (Material.CLAY.matches.test(state) || !part.present(world) && useClay)
                return new Part(part.pos, Material.CLAY, part.phase, part.footing, part.garden);
            return part;
        });
    }

    private void pitchedRoof() {
        for (int x : new int[] {2, 1, 3}) {
            for (int z = gable ? 4 : 3; z >= (gable ? -1 : 0); z--) {
                parts.add(new Part(at(x, 4, z), !gable && x != 2 ? Material.STONE : Material.PLANK, 3, false));
            }
        }
        if (!gable) parts.add(new Part(at(2, 4, -1), Material.LOG, 3, false));
        for (int z = gable ? 4 : 2; z >= (gable ? -1 : 1); z--)
            parts.add(new Part(at(2, 5, z), gable ? Material.LOG : Material.STONE, 3, false));
        // Cap the ends while both flanks are still full-height footholds.
        // A bottom slab raises her head into low leaves and can seal off
        // the last click on the rear ridge. The order also works on repairs.
        if (!gable) for (int z : new int[]{3, 0})
            parts.add(new Part(at(2, 5, z), Material.SLAB, 3, false));
        // A half-step on each roof face. Both designs use whole batches of six.
        for (int x : new int[]{1, 3}) for (int z = gable ? 4 : 2; z >= (gable ? -1 : 1); z--)
            parts.add(new Part(at(x, 5, z), Material.SLAB, 3, false));
    }

    void roof() {
        if (terrace) terraceRoof();
        else pitchedRoof();
        for (int x : new int[]{0, 4}) parts.add(new Part(at(x, 3, -2), Material.LIGHT, 3, false));
    }

    BlockPos deckAt(int out, int y, int along) {
        return switch (wing) {
            case "left" -> at(-out, y, along);
            case "right" -> at(4 + out, y, along);
            case "back" -> at(along, y, 4 + out);
            default -> throw new IllegalStateException("No wing");
        };
    }

    private static boolean lowFlowers(ServerWorld world, BlockPos pos) {
        var flower = world.getBlockState(pos);
        var soil = world.getBlockState(pos.down());
        return (flower.isOf(Blocks.WILDFLOWERS) || flower.isOf(Blocks.PINK_PETALS))
            && soil.isIn(BlockTags.DIRT) && soil.isFullCube(world, pos.down()) && !soil.hasBlockEntity()
            && soil.getFluidState().isEmpty() && flower.getFluidState().isEmpty();
    }

    /** A raised, covered outdoor workshop. Two clear blocks between its floor and roof. */
    void workshop(ServerWorld world) {
        for (int end : new int[]{0, 4}) {
            int x = wing.equals("back") ? end : wing.equals("left") ? -span : 4 + span;
            int z = wing.equals("back") ? 4 + span : end;
            foot(world, x, z, 4);
        }
        for (int out = 1; out <= span; out++) for (int along = 0; along <= 4; along++) {
            var floor = deckAt(out, 1, along);
            // Keep a living flower bed at an inside corner. The entire next
            // row must remain solid all the way from one entrance to the other.
            boolean garden = span >= 3 && out == 1 && (along == 0 || along == 4) && lowFlowers(world, floor);
            if (garden) parts.add(new Part(floor.down(), Material.STONE, 4, true));
            parts.add(new Part(floor, Material.PLANK, 4, true, garden));
        }
        for (int end : new int[]{0, 4}) for (int y = 2; y <= 3; y++)
            parts.add(new Part(deckAt(span, y, end), Material.LOG, 4, false));
        // The terrace already has a complete parapet on the adjoining wall.
        for (int out = terrace ? 1 : 0; out <= span; out++) for (int along = 0; along <= 4; along++) {
            // The short gallery can sit one step below the hill. Leave room
            // to step in from above, keeping just the workbench end covered.
            if (span == 1 && out == 1 && (along == 1 || along == 2)) continue;
            var trim = out == span || !gable && (along == 0 || along == 4);
            Material rim = terrace ? Material.CLAY : Material.STONE;
            parts.add(new Part(deckAt(out, 4, along), trim ? rim : Material.PLANK, 4, false));
        }
        parts.add(new Part(deckAt(span, 2, 3), Material.TABLE, 4, false));
        parts.add(new Part(deckAt(span, 3, 3), Material.LIGHT, 4, false));
    }

    /** Close just the outside bay. The workbench stays lit and both ends
     * of the inner passage stay open. Never enclose the one-wide gallery. */
    List<Part> granary() {
        if (span < 2) return List.of();
        return List.of(
            new Part(deckAt(span, 2, 1), Material.BARREL, 5, false),
            new Part(deckAt(span, 2, 2), gable ? Material.LOG : Material.WINDOW, 5, false),
            new Part(deckAt(span, 3, 1), Material.WINDOW, 5, false),
            new Part(deckAt(span, 3, 2), Material.WINDOW, 5, false));
    }
}
