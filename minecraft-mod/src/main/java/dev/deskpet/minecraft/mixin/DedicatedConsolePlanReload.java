package dev.deskpet.minecraft.mixin;

import dev.deskpet.minecraft.plan.PlanService;
import net.minecraft.server.command.CommandManager;
import net.minecraft.server.command.ServerCommandSource;
import net.minecraft.server.dedicated.MinecraftDedicatedServer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

@Mixin(MinecraftDedicatedServer.class)
abstract class DedicatedConsolePlanReload {
    // Vanilla's stdin queue is separate from player, command block, function and RCON dispatch.
    @Redirect(method = "executeQueuedCommands", at = @At(value = "INVOKE",
        target = "Lnet/minecraft/server/command/CommandManager;executeWithPrefix(Lnet/minecraft/server/command/ServerCommandSource;Ljava/lang/String;)V"))
    private void deskpet$dispatchConsoleCommand(CommandManager manager, ServerCommandSource source, String command) {
        String normalized = command.strip();
        if (normalized.equals("deskpet planreload") || normalized.equals("/deskpet planreload")) {
            PlanService.reloadFromConsole(source.getServer());
            dev.deskpet.minecraft.god.GodWorldService.reload(source.getServer());
            return;
        }
        if (normalized.startsWith("deskpet world ") || normalized.startsWith("/deskpet world ")) {
            dev.deskpet.minecraft.god.GodWorldService.console(source.getServer(), normalized.substring(normalized.indexOf("world ") + 6));
            return;
        }
        if (normalized.startsWith("deskpet life ") || normalized.startsWith("/deskpet life ")) {
            dev.deskpet.minecraft.life.LifeChannel.console(source.getServer(), normalized.substring(normalized.indexOf("life ") + 5));
            return;
        }
        manager.executeWithPrefix(source, command);
    }
}
