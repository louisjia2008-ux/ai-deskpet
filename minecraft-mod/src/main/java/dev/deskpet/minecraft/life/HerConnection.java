package dev.deskpet.minecraft.life;

import io.netty.channel.ChannelFutureListener;
import net.minecraft.network.ClientConnection;
import net.minecraft.network.DisconnectionInfo;
import net.minecraft.network.NetworkSide;
import net.minecraft.network.listener.PacketListener;
import net.minecraft.network.packet.Packet;
import net.minecraft.network.packet.c2s.play.TeleportConfirmC2SPacket;
import net.minecraft.network.packet.s2c.play.PlayerPositionLookS2CPacket;
import net.minecraft.network.state.NetworkState;
import net.minecraft.server.network.ServerPlayNetworkHandler;

/** A socketless play connection: packets addressed to her body have no recipient. */
final class HerConnection extends ClientConnection {
    private PacketListener listener;
    private DisconnectionInfo disconnection;

    HerConnection() {
        super(NetworkSide.SERVERBOUND);
    }

    @Override
    public <T extends PacketListener> void transitionInbound(NetworkState<T> state, T next) {
        listener = next;
    }

    @Override
    public PacketListener getPacketListener() {
        return listener;
    }

    @Override
    public void send(Packet<?> packet, ChannelFutureListener callbacks, boolean flush) {
        if (packet instanceof PlayerPositionLookS2CPacket position && listener instanceof ServerPlayNetworkHandler play) {
            // Acknowledge login, respawn and teleport positions the way a client would.
            play.onTeleportConfirm(new TeleportConfirmC2SPacket(position.teleportId()));
        }
    }

    @Override
    public void flush() {}

    @Override
    public boolean isOpen() {
        return disconnection == null;
    }

    @Override
    public String getAddressAsString(boolean logIps) {
        return "in-process";
    }

    @Override
    public void disconnect(DisconnectionInfo info) {
        if (disconnection == null) {
            disconnection = info;
            if (listener != null) listener.onDisconnected(info);
        }
    }
}
