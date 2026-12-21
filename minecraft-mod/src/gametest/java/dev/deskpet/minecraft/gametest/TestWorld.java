package dev.deskpet.minecraft.gametest;

import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.minecraft.world.GameRules;
import net.minecraft.test.TestServer;

/** In low flat arenas slimes can wander between batches. Only spawn the fixtures the test requests. */
public final class TestWorld implements ModInitializer {
    @Override public void onInitialize() {
        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            if (server instanceof TestServer)
                server.getOverworld().getGameRules().get(GameRules.DO_MOB_SPAWNING).set(false, server);
        });
    }
}
