package dev.deskpet.minecraft.mixin;

import dev.deskpet.minecraft.god.GodWorldService;
import dev.deskpet.minecraft.life.HerBody;
import net.minecraft.component.type.FoodComponent;
import net.minecraft.component.type.ConsumableComponent;
import net.minecraft.entity.LivingEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.world.World;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(FoodComponent.class)
abstract class FoodWorldEvent {
    @Inject(method = "onConsume", at = @At("TAIL"))
    private void deskpet$ate(World world, LivingEntity entity, ItemStack stack, ConsumableComponent component, CallbackInfo ci) {
        if (entity instanceof HerBody body) body.consumedFood(stack.getItem());
        if (entity instanceof ServerPlayerEntity player && GodWorldService.isHer(player))
            GodWorldService.record(player, "eat", "her", "吃了" + stack.getName().getString(), false, null);
    }
}
