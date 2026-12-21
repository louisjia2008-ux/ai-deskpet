package dev.deskpet.minecraft.mixin;

import dev.deskpet.minecraft.god.GodWorldService;
import java.util.List;
import net.minecraft.entity.Entity;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.recipe.RecipeEntry;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.util.math.BlockPos;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerPlayerEntity.class)
abstract class PlayerWorldEvents {
    @Inject(method = "onRecipeCrafted", at = @At("TAIL"))
    private void deskpet$crafted(RecipeEntry<?> recipe, List<ItemStack> ingredients, CallbackInfo ci) {
        var player = (ServerPlayerEntity) (Object) this;
        if (GodWorldService.isHer(player)) GodWorldService.record(player, "craft", "her", "完成了一次合成", false, null);
    }
    @Inject(method = "sleep", at = @At("TAIL"))
    private void deskpet$sleep(BlockPos pos, CallbackInfo ci) {
        var p = (ServerPlayerEntity) (Object) this;
        if (GodWorldService.isHer(p)) GodWorldService.record(p, "sleep", "her", "躺下睡觉了", false, null);
    }
    @Inject(method = "wakeUp", at = @At("TAIL"))
    private void deskpet$wake(boolean skipSleepTimer, boolean updateSleepingPlayers, CallbackInfo ci) {
        var p = (ServerPlayerEntity) (Object) this;
        if (GodWorldService.isHer(p)) GodWorldService.record(p, "wake", "her", "睡醒了", false, null);
    }
}
