package dev.deskpet.minecraft.god;

import net.minecraft.particle.ParticleTypes;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;

final class GodPreview {
    static void show(ServerPlayerEntity owner, ServerWorld world, BlockPos pos, int radius) {
        // An estimated outline, capped at 260 packets; vanilla structure generation decides the actual footprint.
        for (int step = -radius; step <= radius; step += Math.max(4, radius / 16)) {
            for (int side : new int[]{-radius, radius}) {
                world.spawnParticles(owner, ParticleTypes.END_ROD, true, false, pos.getX() + step, pos.getY() + 1, pos.getZ() + side, 1, 0, 0, 0, 0);
                world.spawnParticles(owner, ParticleTypes.END_ROD, true, false, pos.getX() + side, pos.getY() + 1, pos.getZ() + step, 1, 0, 0, 0, 0);
            }
        }
    }
}
