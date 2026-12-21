package dev.deskpet.minecraft.mixin;

import dev.deskpet.minecraft.god.GodWorldService;
import net.minecraft.entity.player.PlayerEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.screen.slot.FurnaceOutputSlot;
import net.minecraft.server.network.ServerPlayerEntity;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(FurnaceOutputSlot.class)
abstract class FurnaceWorldEvent {
    @Inject(method = "onTakeItem", at = @At("HEAD"))
    private void deskpet$smelted(PlayerEntity entity, ItemStack stack, CallbackInfo ci) {
        // Her mod body records what it took itself (Smelt): a quick-move hands this an emptied stack ("取出了Air").
        if (entity instanceof dev.deskpet.minecraft.life.HerBody || stack.isEmpty()) return;
        if (entity instanceof ServerPlayerEntity p && GodWorldService.isHer(p))
            GodWorldService.record(p, "smelt", "her", "从炉子里取出了" + stack.getName().getString(), false, null);
    }
}
