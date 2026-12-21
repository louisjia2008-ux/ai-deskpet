package dev.deskpet.minecraft.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import dev.deskpet.minecraft.plan.PlanInteraction;
import net.minecraft.block.BlockState;
import net.minecraft.item.BlockItem;
import net.minecraft.item.ItemPlacementContext;
import net.minecraft.item.TallBlockItem;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;

@Mixin(BlockItem.class)
abstract class BlockItemPlanGuard {
    @WrapOperation(method = "place(Lnet/minecraft/item/ItemPlacementContext;)Lnet/minecraft/util/ActionResult;",
        at = @At(value = "INVOKE", target = "Lnet/minecraft/item/BlockItem;place(Lnet/minecraft/item/ItemPlacementContext;Lnet/minecraft/block/BlockState;)Z"))
    private boolean deskpet$checkFootprint(BlockItem item, ItemPlacementContext context, BlockState target,
                                           Operation<Boolean> original) {
        PlanInteraction.preflightPlacement(context.getWorld(), context.getBlockPos(), target, item instanceof TallBlockItem);
        boolean placed = original.call(item, context, target);
        if (placed && context.getPlayer() instanceof net.minecraft.server.network.ServerPlayerEntity player
            && dev.deskpet.minecraft.god.GodWorldService.isHer(player)) {
            dev.deskpet.minecraft.god.GodWorldService.record(player, "block_place", "her", "放了一些方块", true, null);
        }
        if (placed && context.getPlayer() instanceof net.minecraft.server.network.ServerPlayerEntity owner
            && dev.deskpet.minecraft.god.GodWorldService.isOwner(owner)) {
            var pos = context.getBlockPos();
            dev.deskpet.minecraft.life.OwnerBlocks.placed(pos);
            if (item instanceof TallBlockItem) dev.deskpet.minecraft.life.OwnerBlocks.placed(pos.up());
            if (item instanceof net.minecraft.item.BedItem) dev.deskpet.minecraft.life.OwnerBlocks.placed(pos.offset(context.getHorizontalPlayerFacing()));
        }
        return placed;
    }
}
