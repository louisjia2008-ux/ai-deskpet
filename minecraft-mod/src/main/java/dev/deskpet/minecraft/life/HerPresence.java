package dev.deskpet.minecraft.life;

import com.mojang.authlib.GameProfile;
import com.mojang.serialization.Codec;
import dev.deskpet.minecraft.god.GodWorldService;
import java.util.UUID;
import net.minecraft.server.world.ChunkTicketType;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.network.packet.c2s.play.ClientStatusC2SPacket;
import net.minecraft.network.DisconnectionInfo;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ConnectedClientData;
import net.minecraft.text.Text;
import net.minecraft.world.GameMode;
import net.minecraft.world.PersistentState;
import net.minecraft.world.PersistentStateType;

/**
 * She joins the world as an ordinary player under her configured name, so the vanilla player file keeps
 * her inventory, position and bed across restarts and across the switch from the old network helper.
 */
public final class HerPresence {
    private static final Codec<Presence> CODEC = Codec.BOOL.xmap(Presence::new, state -> state.present).fieldOf("present").codec();
    private static final PersistentStateType<Presence> TYPE = new PersistentStateType<>("deskpet_her_body", () -> new Presence(false), CODEC, null);
    private static final int RESPAWN_DELAY_TICKS = 60;
    private static int deadTicks;

    private HerPresence() {}

    public static HerBody find(MinecraftServer server) {
        UUID id = GodWorldService.herUuid();
        return id != null && server.getPlayerManager().getPlayer(id) instanceof HerBody body ? body : null;
    }

    /** True when a separate client (the old helper or a person) holds her name. */
    public static boolean nameTakenByClient(MinecraftServer server) {
        UUID id = GodWorldService.herUuid();
        var player = id == null ? null : server.getPlayerManager().getPlayer(id);
        return player != null && !(player instanceof HerBody);
    }

    public static void tick(MinecraftServer server) {
        HerBody body = find(server);
        if (body == null) { deadTicks = 0; return; }
        // A headless player has no credits screen to dismiss. Acknowledge the End exit
        // before HerLife checks isAlive(), so this transfer is never recorded as a death.
        if (body.notInAnyWorld && body.getHealth() > 0) {
            deadTicks = 0;
            respawn(body);
            return;
        }
        if (body.isDead() || body.getHealth() <= 0) {
            // A person sees the death screen for a moment before pressing respawn.
            if (++deadTicks >= RESPAWN_DELAY_TICKS) {
                deadTicks = 0;
                respawn(body);
            }
        } else deadTicks = 0;
    }

    /** A normal client confirms respawn through the play handler. Calling PlayerManager directly
     * leaves that handler pointing to the dead player, whose empty inventory then overwrites the
     * living player's save when she disconnects. */
    public static void respawn(HerBody body) {
        body.networkHandler.onClientStatus(new ClientStatusC2SPacket(ClientStatusC2SPacket.Mode.PERFORM_RESPAWN));
    }

    public static HerBody spawn(MinecraftServer server) {
        HerBody existing = find(server);
        if (existing != null) return existing;
        String name = GodWorldService.herName();
        UUID id = GodWorldService.herUuid();
        if (id == null || name.isBlank()) throw new IllegalStateException("她的名字还没设置好");
        if (nameTakenByClient(server)) throw new IllegalStateException("她的名字正被另一个客户端使用");
        var state = presence(server);
        if (state.joining) return null;
        // Joining waits on the server thread for the chunks where she stands. A real client's login loads them
        // beforehand; she has no login, so load them first and join on a later call once they are ready.
        if (!chunksReady(server, id)) return null;
        state.joining = true;
        try {
            HerBody joined = join(server, new GameProfile(id, name));
            if (joined == null || find(server) == null) return null;
            setPresent(state, true);
            return joined;
        } finally {
            state.joining = false;
        }
    }

    private static final int LOAD_RADIUS = 2;
    private static ChunkPos loadingAt;
    private static net.minecraft.registry.RegistryKey<net.minecraft.world.World> loadingIn;
    /** How far round the chunk to wait for: her own chunk and its neighbours, one further the first time. */
    private static int loadingWait;

    private static boolean chunksReady(MinecraftServer server, UUID id) {
        if (loadingAt == null) {
            var where = lastPosition(server, id);
            loadingIn = where.getLeft();
            loadingAt = new ChunkPos(where.getRight());
            // The first time, the game puts her down somewhere within its spawn radius (ten blocks unless the owner
            // changed it), maybe in the next chunk, then waits for the chunks round that spot: those must be ready
            // too, or the server waits for ever (a fresh world for seed 20261209 hung at her first join).
            int spawnRadius = server.getOverworld().getGameRules().getInt(net.minecraft.world.GameRules.SPAWN_RADIUS);
            loadingWait = hasPlayerFile(server, id) ? 1 : Math.min(4, 1 + (spawnRadius + 15) / 16);
        }
        ServerWorld world = server.getWorld(loadingIn);
        if (world == null) world = server.getOverworld();
        world.getChunkManager().addTicket(ChunkTicketType.PLAYER_LOADING, loadingAt, Math.max(LOAD_RADIUS, loadingWait));
        for (int dx = -loadingWait; dx <= loadingWait; dx++) for (int dz = -loadingWait; dz <= loadingWait; dz++)
            if (!world.isChunkLoaded(ChunkPos.toLong(loadingAt.x + dx, loadingAt.z + dz))) return false;
        loadingAt = null;
        return true;
    }

    private static boolean hasPlayerFile(MinecraftServer server, UUID id) {
        return java.nio.file.Files.exists(server.getSavePath(net.minecraft.util.WorldSavePath.PLAYERDATA).resolve(id + ".dat"));
    }

    /** Where she was when she last left, from her player file; the world spawn the first time. */
    private static net.minecraft.util.Pair<net.minecraft.registry.RegistryKey<net.minecraft.world.World>, BlockPos> lastPosition(MinecraftServer server, UUID id) {
        var fallback = new net.minecraft.util.Pair<>(net.minecraft.world.World.OVERWORLD, server.getOverworld().getSpawnPos());
        try {
            var file = server.getSavePath(net.minecraft.util.WorldSavePath.PLAYERDATA).resolve(id + ".dat");
            if (!java.nio.file.Files.exists(file)) return fallback;
            var nbt = net.minecraft.nbt.NbtIo.readCompressed(file, net.minecraft.nbt.NbtSizeTracker.ofUnlimitedBytes());
            var pos = nbt.getListOrEmpty("Pos");
            if (pos.size() < 3) return fallback;
            var at = BlockPos.ofFloored(pos.getDouble(0, 0), pos.getDouble(1, 0), pos.getDouble(2, 0));
            var key = nbt.getString("Dimension").map(name -> net.minecraft.registry.RegistryKey.of(net.minecraft.registry.RegistryKeys.WORLD, net.minecraft.util.Identifier.of(name)))
                .orElse(net.minecraft.world.World.OVERWORLD);
            return new net.minecraft.util.Pair<>(key, at);
        } catch (Exception unreadable) {
            return fallback;
        }
    }

    /** Join a body under this profile through the ordinary login path. Tests use it with their own names. */
    public static HerBody join(MinecraftServer server, GameProfile profile) {
        var clientData = ConnectedClientData.createDefault(profile, false);
        var body = new HerBody(server, server.getOverworld(), profile, clientData.syncedOptions());
        server.getPlayerManager().onPlayerConnect(new HerConnection(), body, clientData);
        if (!(server.getPlayerManager().getPlayer(profile.getId()) instanceof HerBody joined)) return null;
        joined.changeGameMode(GameMode.SURVIVAL);
        joined.getAbilities().flying = false;
        joined.setLoaded(true);
        return joined;
    }

    public static void leave(HerBody body) {
        body.stopMovement();
        body.networkHandler.onDisconnected(new DisconnectionInfo(Text.literal("她暂时离开了")));
    }

    public static boolean remove(MinecraftServer server) {
        var state = presence(server);
        setPresent(state, false);
        HerBody body = find(server);
        if (body == null) return false;
        leave(body);
        return true;
    }

    public static boolean wanted(MinecraftServer server) {
        return presence(server).present;
    }

    private static Presence presence(MinecraftServer server) {
        if (!server.isOnThread()) throw new IllegalStateException("Her body lives on the server thread");
        return server.getOverworld().getPersistentStateManager().getOrCreate(TYPE);
    }

    private static void setPresent(Presence state, boolean present) {
        if (state.present != present) {
            state.present = present;
            state.markDirty();
        }
    }

    private static final class Presence extends PersistentState {
        private boolean present;
        private boolean joining;

        private Presence(boolean present) {
            this.present = present;
        }
    }
}
