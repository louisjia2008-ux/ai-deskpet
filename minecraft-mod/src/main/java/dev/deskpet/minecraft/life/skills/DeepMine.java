package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Things;
import java.util.List;
import net.minecraft.block.BlockState;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/** Extra constraints on a diamond shift. The normal stair, cave and ownership checks still apply. */
final class DeepMine {
    static final int LEVEL = -58;
    private static final int FLIGHT = 8;

    private DeepMine() {}

    static boolean equipped(HerBody body) {
        return body.getEquippedStack(EquipmentSlot.CHEST).isOf(Items.IRON_CHESTPLATE)
            && body.hands.count(Items.SHIELD) > 0 && body.hands.count(Items.WATER_BUCKET) > 0
            && body.hands.count(s -> s.isOf(Items.IRON_PICKAXE) && s.getDamage() < s.getMaxDamage() - 1) > 0;
    }

    static boolean mineral(BlockState b) {
        return b.isIn(BlockTags.DIAMOND_ORES) || b.isIn(BlockTags.GOLD_ORES) || b.isIn(BlockTags.REDSTONE_ORES);
    }

    /** A clockwise flight of eight stairs, reversed at the outer limit or the protected central column. */
    static Direction spiral(BlockPos home, BlockPos last, Direction heading, int straight) {
        if (straight < FLIGHT && inside(last.offset(heading), home)) return heading;
        Direction right = heading.rotateYClockwise();
        for (int i = 1; i <= FLIGHT; i++) if (!inside(last.offset(right, i), home)) return right.getOpposite();
        return right;
    }

    private static boolean inside(BlockPos pos, BlockPos home) {
        int radius = Math.max(Math.abs(home.getX() - pos.getX()), Math.abs(home.getZ() - pos.getZ()));
        return radius >= 9 && radius <= 52;
    }

    /** Reserve the walk to the mouth, eight ticks per downhill block, fourteen uphill,
     * a complete cut and a margin. Re-evaluate at every landing against both clocks. */
    static boolean timeLeft(BlockPos home, List<BlockPos> trail, int walked, int ticks, long daylight) {
        if (trail.isEmpty()) return daylight >= 1000;
        double approach = Math.sqrt(home.getSquaredDistance(trail.getFirst()));
        int surface = (int) Math.ceil(approach * 14);
        int descent = Math.max(0, trail.size() - 1 - walked) * 8 + (ticks == 0 ? surface : 0);
        int reserve = descent + (trail.size() + 1) * 14 + surface + 320;
        return daylight > reserve && 5800 - ticks > reserve && 3600 - ticks > descent + 100;
    }

    /** Include diagonal lava under the floor as well as the two blocks directly below. */
    static boolean dryBelow(ServerWorld world, BlockPos feet) {
        for (int dx = -1; dx <= 1; dx++) for (int dz = -1; dz <= 1; dz++) {
            var below = feet.add(dx, -1, dz);
            if (!world.isChunkLoaded(below) || world.getFluidState(below).isIn(FluidTags.LAVA)) return false;
        }
        return !world.getFluidState(feet.down(2)).isIn(FluidTags.LAVA);
    }

    static boolean dryCut(ServerWorld world, BlockPos pos) {
        return world.getFluidState(pos).isEmpty() && !Things.nearFluid(world, pos);
    }

    /** Look only into open cells touching her body or one open block farther. */
    static BlockPos flow(HerBody body) {
        var world = body.getWorld();
        BlockPos feet = body.getBlockPos();
        for (int y = 0; y <= 1; y++) for (var side : Direction.Type.HORIZONTAL) {
            var p = feet.up(y).offset(side);
            if (flowing(world, p)) return p;
            if (!world.isChunkLoaded(p) || !world.isAir(p)) continue;
            for (var d : Direction.Type.HORIZONTAL) {
                if (d == side.getOpposite()) continue;
                var outlet = p.offset(d);
                if (flowing(world, outlet)) return outlet;
            }
        }
        return null;
    }

    private static boolean flowing(ServerWorld world, BlockPos p) {
        if (!world.isChunkLoaded(p)) return false;
        var fluid = world.getFluidState(p);
        return fluid.isIn(FluidTags.LAVA) && !fluid.isStill();
    }
}
