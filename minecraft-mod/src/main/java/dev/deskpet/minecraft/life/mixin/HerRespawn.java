package dev.deskpet.minecraft.life.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import com.llamalad7.mixinextras.sugar.Local;
import com.mojang.authlib.GameProfile;
import dev.deskpet.minecraft.life.HerBody;
import net.minecraft.network.packet.c2s.common.SyncedClientOptions;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.PlayerManager;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;

/** Vanilla respawn builds a fresh player object; hers must stay a body her skills can drive. */
@Mixin(PlayerManager.class)
abstract class HerRespawn {
    @WrapOperation(method = "respawnPlayer", at = @At(value = "NEW", target = "net/minecraft/server/network/ServerPlayerEntity"))
    private ServerPlayerEntity deskpet$keepHerBody(MinecraftServer server, ServerWorld world, GameProfile profile,
                                                   SyncedClientOptions options, Operation<ServerPlayerEntity> original,
                                                   @Local(argsOnly = true) ServerPlayerEntity previous) {
        return previous instanceof HerBody ? new HerBody(server, world, profile, options) : original.call(server, world, profile, options);
    }
}
