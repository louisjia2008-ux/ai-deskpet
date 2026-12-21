package dev.deskpet.minecraft.life.mixin;

import dev.deskpet.minecraft.life.HerBody;
import net.minecraft.entity.mob.EndermanEntity;
import net.minecraft.entity.player.PlayerEntity;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * She never looks an enderman in the eye, as every player learns to: her head turns wherever her walking and work
 * take it, and a glance at one is a fight she cannot win (seed 20261209, r25: dead in three seconds at dawn).
 * Hitting one still angers it as usual.
 */
@Mixin(EndermanEntity.class)
abstract class HerEyesDown {
    @Inject(method = "isPlayerStaring", at = @At("HEAD"), cancellable = true)
    private void deskpet$notHer(PlayerEntity player, CallbackInfoReturnable<Boolean> result) {
        if (player instanceof HerBody) result.setReturnValue(false);
    }
}
