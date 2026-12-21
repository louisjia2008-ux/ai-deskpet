package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.Base64;
import java.util.Set;
import net.minecraft.entity.effect.StatusEffectInstance;
import net.minecraft.inventory.StackWithSlot;
import net.minecraft.nbt.NbtHelper;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.NbtSizeTracker;
import net.minecraft.registry.RegistryKey;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.storage.NbtReadView;
import net.minecraft.storage.NbtWriteView;
import net.minecraft.util.ErrorReporter;
import net.minecraft.util.Identifier;
import net.minecraft.util.WorldSavePath;
import net.minecraft.world.GameMode;

final class PlayerIdentity {
    static JsonObject capture(ServerPlayerEntity player, boolean empty) throws IOException {
        var view = NbtWriteView.create(ErrorReporter.EMPTY, player.getRegistryManager());
        if (!empty) {
            player.getInventory().writeData(view.getListAppender("inventory", StackWithSlot.CODEC));
            player.getEnderChestInventory().writeData(view.getListAppender("ender", StackWithSlot.CODEC));
            writeEquipment(view, player::getEquippedStack);
            player.getHungerManager().writeData(view.get("hunger"));
            view.put("effects", StatusEffectInstance.CODEC.listOf(), java.util.List.copyOf(player.getStatusEffects()));
        }
        view.putInt("selected", empty ? 0 : player.getInventory().getSelectedSlot());
        view.putFloat("health", empty ? player.getMaxHealth() : player.getHealth());
        view.putFloat("absorption", empty ? 0 : player.getAbsorptionAmount());
        view.putInt("experienceLevel", empty ? 0 : player.experienceLevel);
        view.putInt("totalExperience", empty ? 0 : player.totalExperience);
        view.putFloat("experienceProgress", empty ? 0 : player.experienceProgress);
        view.putString("dimension", player.getWorld().getRegistryKey().getValue().toString());
        view.putDouble("x", player.getX()); view.putDouble("y", player.getY()); view.putDouble("z", player.getZ());
        view.putFloat("yaw", player.getYaw()); view.putFloat("pitch", player.getPitch());
        var bytes = new ByteArrayOutputStream();
        NbtIo.writeCompressed(view.getNbt(), bytes);
        var result = new JsonObject();
        result.addProperty("nbt", Base64.getEncoder().encodeToString(bytes.toByteArray()));
        return result;
    }
    static void writeEquipment(net.minecraft.storage.WriteView view,
            java.util.function.Function<net.minecraft.entity.EquipmentSlot, net.minecraft.item.ItemStack> stack) {
        // NbtWriteView.get creates a new child; open this container once, not once per slot.
        var equipment = view.get("equipment");
        for (var slot : net.minecraft.entity.EquipmentSlot.values()) {
            if (slot != net.minecraft.entity.EquipmentSlot.MAINHAND) equipment.put(slot.asString(),
                net.minecraft.item.ItemStack.OPTIONAL_CODEC, stack.apply(slot));
        }
    }

    static void apply(ServerPlayerEntity player, JsonObject snapshot, String mode) throws IOException {
        var nbt = NbtIo.readCompressed(new ByteArrayInputStream(Base64.getDecoder().decode(snapshot.get("nbt").getAsString())),
            NbtSizeTracker.of(4 * 1024 * 1024));
        var view = NbtReadView.create(ErrorReporter.EMPTY, player.getRegistryManager(), nbt);
        var key = RegistryKey.of(RegistryKeys.WORLD, Identifier.of(view.getString("dimension", "minecraft:overworld")));
        var world = player.getWorld().getServer().getWorld(key);
        if (world == null) throw new IOException("保存的位置所在的世界暂时不可用");
        player.closeHandledScreen();
        player.setCameraEntity(player);
        player.stopRiding();
        player.getInventory().clear(); player.getEnderChestInventory().clear();
        player.getInventory().readData(view.getTypedListView("inventory", StackWithSlot.CODEC));
        player.getEnderChestInventory().readData(view.getTypedListView("ender", StackWithSlot.CODEC));
        for (var slot : net.minecraft.entity.EquipmentSlot.values()) {
            if (slot != net.minecraft.entity.EquipmentSlot.MAINHAND) player.equipStack(slot,
                view.getReadView("equipment").read(slot.asString(), net.minecraft.item.ItemStack.OPTIONAL_CODEC).orElse(net.minecraft.item.ItemStack.EMPTY));
        }
        player.getInventory().setSelectedSlot(view.getInt("selected", 0));
        player.clearStatusEffects();
        for (var effect : view.read("effects", StatusEffectInstance.CODEC.listOf()).orElse(java.util.List.of())) {
            player.addStatusEffect(effect);
        }
        player.getHungerManager().setFoodLevel(20); player.getHungerManager().setSaturationLevel(5);
        player.getHungerManager().readData(view.getReadView("hunger"));
        player.experienceLevel = view.getInt("experienceLevel", 0);
        player.totalExperience = view.getInt("totalExperience", 0);
        player.experienceProgress = view.getFloat("experienceProgress", 0);
        player.setHealth(Math.max(1, view.getFloat("health", 20)));
        player.setAbsorptionAmount(view.getFloat("absorption", 0));
        player.setFireTicks(0); player.fallDistance = 0;
        player.changeGameMode(mode.equals("play") ? GameMode.SURVIVAL : mode.equals("watch") ? GameMode.SPECTATOR : GameMode.CREATIVE);
        if (!player.teleport(world, view.getDouble("x", 0), view.getDouble("y", 80), view.getDouble("z", 0), Set.of(),
                view.getFloat("yaw", 0), view.getFloat("pitch", 0), true)) throw new IOException("没能回到保存的位置");
        player.getInventory().markDirty();
        player.playerScreenHandler.syncState();
        player.currentScreenHandler.syncState();
        player.getWorld().getServer().getPlayerManager().sendPlayerStatus(player);
    }

    /** Vanilla savePlayerData logs and swallows IO failures; this transaction must observe them. */
    static void saveSynchronously(ServerPlayerEntity player) throws IOException {
        var view = NbtWriteView.create(ErrorReporter.EMPTY, player.getRegistryManager());
        player.writeData(view);
        var data = NbtHelper.putDataVersion(view.getNbt());
        var directory = player.getWorld().getServer().getSavePath(WorldSavePath.PLAYERDATA);
        Files.createDirectories(directory);
        var file = directory.resolve(player.getUuidAsString() + ".dat");
        var stage = directory.resolve(player.getUuidAsString() + ".deskpet-next");
        NbtIo.writeCompressed(data, stage);
        try (var channel = FileChannel.open(stage, StandardOpenOption.WRITE)) { channel.force(true); }
        Files.move(stage, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        try (var channel = FileChannel.open(directory, StandardOpenOption.READ)) { channel.force(true); }
    }
}
