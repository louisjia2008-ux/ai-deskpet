package dev.deskpet.minecraft.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import dev.deskpet.minecraft.god.GodWorldService;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.Registries;
import net.minecraft.server.network.ServerPlayerEntity;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;

@Mixin(ItemEntity.class)
abstract class ImportantPickupWorldEvent {
    @WrapOperation(method="onPlayerCollision",at=@At(value="INVOKE",target="Lnet/minecraft/entity/player/PlayerInventory;insertStack(Lnet/minecraft/item/ItemStack;)Z"))
    private boolean deskpet$importantPickup(PlayerInventory inventory,ItemStack stack,Operation<Boolean> original) {
        // Vanilla empties the stack before sendPickup; remember its identity before inventory insertion.
        var before=stack.copy(); int count=stack.getCount();
        boolean result=original.call(inventory,stack);
        int taken=count-stack.getCount();
        if(taken>0 && inventory.player instanceof ServerPlayerEntity player && GodWorldService.isHer(player)) {
            String id=Registries.ITEM.getId(before.getItem()).getPath();
            if(id.contains("diamond")||id.contains("emerald")||id.contains("netherite")||id.contains("elytra")||id.contains("ancient_debris")||id.contains("totem"))
                GodWorldService.record(player,"important_pickup","her","捡到了"+taken+"个"+before.getName().getString(),false,null);
        }
        return result;
    }
}
