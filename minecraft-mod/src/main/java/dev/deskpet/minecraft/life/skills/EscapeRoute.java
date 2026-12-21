package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.OwnerBlocks;
import java.util.Set;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

final class EscapeRoute {
    /** A solid neighbouring column can provide a descent even when our own floor floats. */
    static BlockPos stair(HerBody body, BlockPos feet, Set<BlockPos> walked) {
        var world = body.getWorld();
        if (!DigOut.safeToDig(world, feet.up(2))) return null;
        for (Direction side : Direction.Type.HORIZONTAL) {
            var base = feet.offset(side);
            if (walked.contains(base.up()) || OwnerBlocks.isOwners(base) || OwnerBlocks.inHome(base)
                || !world.getBlockState(base).isSolidBlock(world, base)) continue;
            if (DigOut.safeToDig(world, base.up()) && DigOut.safeToDig(world, base.up(2)))
                return base.up();
        }
        return null;
    }

    static boolean center(HerBody body, BlockPos floor) {
        if (!body.isOnGround() || !body.getBlockPos().equals(floor)) return false;
        var center = net.minecraft.util.math.Vec3d.ofBottomCenter(floor);
        if (body.getPos().squaredDistanceTo(center) < 0.025) return false;
        body.hands.aimAt(center);
        body.setMovement(0.4f, 0, false, false, false);
        return true;
    }

    static boolean clearCeiling(HerBody body, BlockPos roof) {
        var world = body.getWorld();
        return body.isOnGround() && body.hands.count(DigIn.COVER) > 0
            && !world.getBlockState(roof).getCollisionShape(world, roof).isEmpty()
            && DigOut.safeToDig(world, roof) && !OwnerBlocks.nearHome(roof, 0)
            && body.hands.startDig(roof, false);
    }
}
