package dev.deskpet.minecraft.life;

import net.minecraft.registry.tag.FluidTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Vec3d;

/** Clip voluntary travel before collision resolution, including momentum after a turn or jump. */
final class DropGuard {
    private double launch = Double.NaN;

    private boolean pushed;

    void knockedBack() { pushed = true; }

    Vec3d clip(HerBody body, Vec3d move) {
        if (pushed) {
            pushed = false;
            launch = Double.NaN;
            return move;
        }
        if (body.isTouchingWater() || body.isInLava() || body.hasVehicle()
                || body.isClimbing() || body.isSleeping()) {
            launch = Double.NaN;
            return move;
        }
        if (body.isOnGround()) launch = body.getY();
        if (Double.isNaN(launch) || move.horizontalLengthSquared() < 1e-10) return move;
        double x = move.x, z = move.z;
        if (safe(body, x, z)) return move;
        if (!safe(body, x, 0)) x = 0;
        if (!safe(body, 0, z)) z = 0;
        if (x != 0 && z != 0) {
            if (Math.abs(x) > Math.abs(z)) z = 0;
            else x = 0;
        }
        var velocity = body.getVelocity();
        body.setVelocity(x == 0 ? 0 : velocity.x, velocity.y, z == 0 ? 0 : velocity.z);
        return new Vec3d(x, move.y, z);
    }

    private boolean safe(HerBody body, double x, double z) {
        var world = body.getWorld();
        var feet = body.getBoundingBox().offset(x, 0, z).contract(0.01, 0, 0.01);
        double bottom = launch - Navigator.MAX_DROP - 0.001;
        if (feet.minY <= bottom) return true;
        var column = new Box(feet.minX, bottom, feet.minZ, feet.maxX, feet.minY, feet.maxZ);
        if (world.getBlockCollisions(body, column).iterator().hasNext()) return true;
        var at = BlockPos.ofFloored(body.getX() + x, feet.minY, body.getZ() + z);
        for (int i = 0; i < 32 && at.getY() >= world.getBottomY(); i++, at = at.down()) {
            if (world.getFluidState(at).isIn(FluidTags.WATER))
                return world.getFluidState(at.down()).isIn(FluidTags.WATER);
            if (!world.getBlockState(at).getCollisionShape(world, at).isEmpty()) break;
        }
        return false;
    }
}
