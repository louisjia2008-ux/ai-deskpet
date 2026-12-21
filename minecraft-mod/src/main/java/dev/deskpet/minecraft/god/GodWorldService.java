package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.deskpet.minecraft.DeskPetMod;
import dev.deskpet.minecraft.WorldIdentity;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.fabricmc.fabric.api.entity.event.v1.ServerPlayerEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.fabric.api.event.player.PlayerBlockBreakEvents;
import net.fabricmc.fabric.api.message.v1.ServerMessageEvents;
import net.fabricmc.fabric.api.networking.v1.ServerPlayConnectionEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.entity.Entity;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.command.CommandManager;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;
import net.minecraft.util.WorldSavePath;
import net.minecraft.world.GameMode;

public final class GodWorldService {
    /** Told about each recorded event so her brain can react (set by HerLife). */
    public static java.util.function.Consumer<JsonObject> listener = event -> {};
    private static UUID ownerUuid;
    private static UUID botUuid;
    private static String botName = "";
    private static final Map<UUID, IdentityTransactions> IDENTITIES = new HashMap<>();
    private static WorldEventLog events;
    private static long day = -1;
    private static Boolean raining, thundering;
    private static int ticks;
    private static ExplorationAtlas atlas;
    private GodWorldService() {}

    public static void init() {
        reload();
        CommandRegistrationCallback.EVENT.register((dispatcher, access, environment) -> {
            var root = CommandManager.literal("deskpet");
            for (String action : new String[]{"watch", "back", "god", "play"}) {
                root.then(CommandManager.literal(action).executes(context -> {
                    var player = context.getSource().getPlayerOrThrow();
                    try { switchIdentity(player, action); return 1; }
                    catch (Exception failure) { player.sendMessage(Text.literal(human(failure)), false); return 0; }
                }));
            }
            root.then(CommandManager.literal("worldmenu").executes(context -> {
                var player = context.getSource().getPlayerOrThrow();
                if (!isOwner(player)) { player.sendMessage(Text.literal("只有主人能打开上帝菜单"), false); return 0; }
                new GodMenu(player).open(); return 1;
            }));
            dispatcher.register(root);
        });
        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            IDENTITIES.clear(); day = -1; raining = null; thundering = null;
            ticks = 0;
            atlas = new ExplorationAtlas(server.getSavePath(WorldSavePath.ROOT).resolve("deskpet/atlas-v1").resolve(WorldIdentity.get(server).toString()));
            server.getOverworld().getPersistentStateManager().save();
            events = new WorldEventLog(server.getSavePath(WorldSavePath.ROOT).resolve("deskpet/events"));
        });
        ServerPlayConnectionEvents.JOIN.register((handler, sender, server) -> {
            if (!isOwner(handler.player)) {
                try { restoreFormerOwner(handler.player); }
                catch (Exception failure) { handler.disconnect(Text.literal("原来的身份还没恢复好，请先检查世界存档")); }
            }
            if (isOwner(handler.player)) {
                try { recover(handler.player); record(handler.player, "owner_join", ownerActor(handler.player), "主人来到了她的世界", false, null); }
                catch (Exception failure) {
                    DeskPetMod.LOGGER.error("Owner identity recovery failed", failure);
                    handler.disconnect(Text.literal("身份还没恢复好，请先检查世界存档再重新进入"));
                }
            }
        });
        ServerPlayConnectionEvents.DISCONNECT.register((handler, server) -> {
            if (isOwner(handler.player)) record(handler.player, "owner_leave", ownerActor(handler.player), "主人离开了她的世界", false, null);
        });
        PlayerBlockBreakEvents.AFTER.register((world, player, pos, state, entity) -> {
            if (player instanceof ServerPlayerEntity p && isHer(p)) record(p, "block_break", "her", "挖了一些方块", true, null);
        });
        ServerLivingEntityEvents.AFTER_DAMAGE.register((entity, source, base, amount, blocked) -> {
            if (!blocked && amount > 0 && entity instanceof ServerPlayerEntity p && isHer(p)) {
                var attacker=source.getAttacker();
                String cause=source.getName()+(attacker==null?"":":"+net.minecraft.registry.Registries.ENTITY_TYPE.getId(attacker.getType()));
                record(p, "damage", "her", "受了伤：" + (attacker==null?source.getName():attacker.getDisplayName().getString()), true,
                    cause.length()>128?cause.substring(0,128):cause);
            }
        });
        ServerLivingEntityEvents.AFTER_DEATH.register((entity, source) -> {
            if (entity instanceof ServerPlayerEntity p && isHer(p))
                record(p, "death", "her", source.getDeathMessage(p).getString(), false, source.getName());
        });
        ServerPlayerEvents.AFTER_RESPAWN.register((oldPlayer, player, alive) -> {
            if (!alive && isHer(player)) record(player, "respawn", "her", "重新回到了世界里", false, null);
            if (!isOwner(player)) {
                try { restoreFormerOwner(player); }
                catch (Exception failure) { player.networkHandler.disconnect(Text.literal("原来的身份还没恢复好，请检查世界存档")); }
            }
        });
        ServerMessageEvents.CHAT_MESSAGE.register((message, sender, parameters) -> {
            if (isHer(sender)) record(sender, "chat", "her", message.getContent().getString(), false, null);
        });
        ServerTickEvents.END_SERVER_TICK.register(GodWorldService::tick);
        ServerLifecycleEvents.SERVER_STOPPING.register(server -> {
            try { if (events != null) events.flush(OffsetDateTime.now(), true); }
            catch (IOException failure) { DeskPetMod.LOGGER.error("Could not flush world events", failure); }
            try { if (atlas != null) atlas.flush(); }
            catch (IOException failure) { DeskPetMod.LOGGER.warn("Could not save exploration atlas", failure); }
            atlas = null;
            IDENTITIES.clear(); GodOperations.clear(); events = null;
        });
    }

    public static void reload() {
        reload(null);
    }
    public static void reload(MinecraftServer server) {
        try {
            var config = JsonParser.parseString(Files.readString(FabricLoader.getInstance().getConfigDir().resolve("deskpet-plan.json"))).getAsJsonObject();
            UUID nextOwner=uuid(config,"ownerUuid"),nextBot=uuid(config,"botUuid");
            String nextName=config.has("botName")?config.get("botName").getAsString():"";
            if (nextOwner != null && nextOwner.equals(nextBot)) throw new IllegalArgumentException("Owner and companion must differ");
            revokePreviousOwner(server,nextOwner);
            ownerUuid=nextOwner;botUuid=nextBot;botName=nextName;
        } catch (Exception failure) {
            revokePreviousOwner(server,null); ownerUuid = null; botUuid = null; botName = "";
        }
    }
    private static void revokePreviousOwner(MinecraftServer server,UUID next) {
        if(server==null || ownerUuid==null || ownerUuid.equals(next))return;
        var previous=server.getPlayerManager().getPlayer(ownerUuid);
        if(previous!=null) {
            try { if(previous.isAlive()) changeIdentity(previous,"play"); previous.changeGameMode(GameMode.SURVIVAL); }
            catch(Exception failure) { previous.changeGameMode(GameMode.SURVIVAL); previous.networkHandler.disconnect(Text.literal("主人设置改变了，请重新进入游戏恢复生存身份")); }
        }
    }
    private static void restoreFormerOwner(ServerPlayerEntity player) throws IOException {
        var server=player.getWorld().getServer();
        var archive=server.getSavePath(WorldSavePath.ROOT).resolve("deskpet/identities/"+player.getUuidAsString()+".json");
        if(!Files.isRegularFile(archive))return;
        if(!player.isAlive()) {player.changeGameMode(GameMode.SURVIVAL);return;}
        changeIdentity(player,"play");
        player.changeGameMode(GameMode.SURVIVAL);
    }
    private static UUID uuid(JsonObject object, String key) {
        String value = object.has(key) ? object.get(key).getAsString() : "";
        return value.isBlank() ? null : UUID.fromString(value);
    }
    /** Her configured name and offline UUID, shared by the old network helper and her in-mod body. */
    public static String herName() { return botName; }
    public static UUID herUuid() { return botUuid; }
    public static boolean isOwner(ServerPlayerEntity player) { return ownerUuid != null && ownerUuid.equals(player.getUuid()); }
    static UUID ownerId() { return ownerUuid; }
    private static String ownerActor(ServerPlayerEntity player) {
        try { return identities(player).active().equals("play") ? "owner_player" : "god"; }
        catch (IOException error) { return player.getGameMode() == GameMode.SURVIVAL ? "owner_player" : "god"; }
    }
    public static boolean isHer(ServerPlayerEntity player) {
        return !isOwner(player) && (botUuid != null ? botUuid.equals(player.getUuid()) : !botName.isBlank() && botName.equals(player.getGameProfile().getName()));
    }
    public static ServerPlayerEntity owner(MinecraftServer server) { return ownerUuid == null ? null : server.getPlayerManager().getPlayer(ownerUuid); }
    public static ServerPlayerEntity her(MinecraftServer server) {
        var p = botUuid != null ? server.getPlayerManager().getPlayer(botUuid) : server.getPlayerManager().getPlayer(botName);
        return p != null && isHer(p) ? p : null;
    }
    private static IdentityTransactions identities(ServerPlayerEntity player) throws IOException {
        var cached = IDENTITIES.get(player.getUuid());
        if (cached != null) return cached;
        var server = player.getWorld().getServer();
        var path = server.getSavePath(WorldSavePath.ROOT).resolve("deskpet/identities/" + player.getUuidAsString() + ".json");
        var result = new IdentityTransactions(path, WorldIdentity.get(server), player.getUuid(),
            player.getGameMode() == GameMode.SURVIVAL ? "play" : "god");
        IDENTITIES.put(player.getUuid(), result); return result;
    }
    private static void recover(ServerPlayerEntity player) throws IOException {
        var archive = identities(player);
        if (archive.pending()) {
            PlayerIdentity.apply(player, archive.pendingSnapshot(), archive.pendingMode());
            PlayerIdentity.saveSynchronously(player);
            archive.finish();
        }
        // Watching never persists a detached camera across a login: return to the saved identity.
        if (archive.active().equals("watch")) switchIdentity(player, "back");
    }

    public static void switchIdentity(ServerPlayerEntity player, String action) throws IOException {
        if (!isOwner(player)) throw new IllegalArgumentException("只有主人能切换身份或看她");
        changeIdentity(player,action);
    }
    private static void changeIdentity(ServerPlayerEntity player,String action) throws IOException {
        if (!player.isAlive()) throw new IllegalArgumentException("请先复活，再切换身份");
        var server = player.getWorld().getServer();
        var archive = identities(player);
        if (archive.pending()) {
            PlayerIdentity.apply(player, archive.pendingSnapshot(), archive.pendingMode());
            PlayerIdentity.saveSynchronously(player); archive.finish();
        }
        var bot = action.equals("watch") ? her(server) : null;
        if (action.equals("watch") && bot == null) throw new IllegalArgumentException("她现在不在线，等她回来再看她吧");
        String target = action.equals("back") ? archive.returnMode() : action.equals("watch") ? "watch" : action;
        if (action.equals("back") && !archive.active().equals("watch")) throw new IllegalArgumentException("你已经回到原来的身份了");
        if (target.equals(archive.active())) {
            if (bot != null) player.setCameraEntity(bot);
            player.sendMessage(Text.literal(target.equals("watch") ? "正在看她；按 F5 可以从身后跟着看" : "你已经是这个身份了"), false); return;
        }
        if (!player.currentScreenHandler.getCursorStack().isEmpty())
            throw new IllegalArgumentException("请先把鼠标上拿着的物品放好，再切换身份。");
        // Return the cursor stack and crafting grid before freezing the source inventory.
        player.closeHandledScreen();
        if (!player.currentScreenHandler.getCursorStack().isEmpty())
            throw new IllegalArgumentException("请先把手上拖着的物品放回背包，再切换身份");
        // This entire sequence runs on the server thread. No death, packet, or disconnect can interleave.
        var snapshot = archive.begin(target, PlayerIdentity.capture(player, false), PlayerIdentity.capture(player, true));
        try {
            PlayerIdentity.apply(player, snapshot, target);
            PlayerIdentity.saveSynchronously(player);
            archive.finish();
        } catch (IOException | RuntimeException failure) {
            player.networkHandler.disconnect(Text.literal("身份正在恢复中，请重新进入世界"));
            throw new IOException("身份没能保存好，请检查磁盘空间后重新进入世界", failure);
        }
        if (bot != null) player.setCameraEntity(bot);
        String text = target.equals("watch") ? "正在看她；按 F5 可以从身后跟着看，用 /deskpet back 回来"
            : target.equals("god") ? "已切换到上帝；你的生存物品已单独保存" : "已回到生存；你的上帝物品已单独保存";
        player.sendMessage(Text.literal(text), false);
        record(player, "identity_switch", target.equals("play") ? "owner_player" : "god", text, false, null);
    }

    /** Called only by the dedicated stdin queue interceptor, never from command dispatch. */
    public static void console(MinecraftServer server, String encoded) {
        var response = new JsonObject();
        try {
            if (encoded.length() > 8192) throw new IllegalArgumentException("这次操作太大了，请分开进行");
            var request = JsonParser.parseString(new String(Base64.getUrlDecoder().decode(encoded), StandardCharsets.UTF_8)).getAsJsonObject();
            String requestId = request.get("requestId").getAsString();
            if (!requestId.matches("[A-Za-z0-9_-]{1,80}")) throw new IllegalArgumentException("操作编号无效");
            response.addProperty("requestId", requestId);
            String action = request.get("action").getAsString();
            if (action.equals("state")) {
                var view = state(server);
                var bot = her(server);
                // Only a requested desktop view needs these tiles. The once-per-second disk snapshot stays small.
                if (bot != null) {
                    view.add("surface", WorldSurface.sample(bot.getWorld(), bot.getBlockPos()));
                    var hut = dev.deskpet.minecraft.life.HerLife.hutProgress(bot.getWorld());
                    if (hut != null) view.add("hut", hut);
                    var visitor = owner(server);
                    if (visitor != null && visitor.getWorld() == bot.getWorld()) view.add("ownerPosition", position(visitor));
                }
                response.add("state", view);
            }
            else {
                var player = owner(server);
                if (action.matches("watch|back|god|play")) {
                    if (player == null) throw new IllegalArgumentException("请先用主人的角色进入游戏");
                    switchIdentity(player, action);
                }
                else if (action.equals("prepare")) response.add("preview", GodOperations.prepare(server, request));
                else if (action.equals("confirm")) {
                    GodOperations.confirmAsync(server,request).whenComplete((description,failure)-> {
                        // The chunk preparation and completion both happen on the server thread.
                        if(failure==null) { response.addProperty("ok",true); response.addProperty("description",description); response.add("state",state(server)); }
                        else { response.addProperty("ok",false); response.addProperty("error",human(failure instanceof Exception e ? e : new Exception(failure))); }
                        DeskPetMod.LOGGER.info("DeskPet world response {}",response);
                    });
                    return;
                }
                else throw new IllegalArgumentException("暂时不支持这个操作");
                response.add("state", state(server));
            }
            response.addProperty("ok", true);
        } catch (Exception failure) { response.addProperty("ok", false); response.addProperty("error", human(failure)); }
        DeskPetMod.LOGGER.info("DeskPet world response {}", response);
    }

    public static JsonObject state(MinecraftServer server) {
        var result = new JsonObject(); var bot = her(server); var player = owner(server);
        result.addProperty("worldId", WorldIdentity.get(server).toString());
        result.addProperty("ownerOnline", player != null); result.addProperty("herOnline", bot != null);
        String mode = "play";
        try { if (player != null) mode = identities(player).active(); } catch (IOException ignored) { /* state remains read-only */ }
        result.addProperty("ownerMode", mode);
        result.addProperty("health", bot == null ? 0 : bot.getHealth()); result.addProperty("food", bot == null ? 0 : bot.getHungerManager().getFoodLevel());
        var world = bot == null ? server.getOverworld() : bot.getWorld();
        result.addProperty("gameDay", Math.floorDiv(world.getTimeOfDay(), 24000) + 1);
        result.addProperty("gameTime", Math.floorMod(world.getTimeOfDay(), 24000));
        result.addProperty("dimension", world.getRegistryKey().getValue().toString());
        var defaultPos = new JsonObject(); defaultPos.addProperty("x", world.getSpawnPos().getX());
        defaultPos.addProperty("y", world.getSpawnPos().getY()); defaultPos.addProperty("z", world.getSpawnPos().getZ());
        result.add("position", defaultPos);
        if (bot != null) {
            result.add("position", position(bot));
            var respawn = bot.getRespawn();
            if (respawn != null) {
                var home = new JsonObject(); home.addProperty("dimension", respawn.dimension().getValue().toString());
                var pos = new JsonObject(); pos.addProperty("x", respawn.pos().getX()); pos.addProperty("y", respawn.pos().getY()); pos.addProperty("z", respawn.pos().getZ());
                home.add("position", pos); result.add("home", home);
            }
        }
        return result;
    }
    static JsonObject position(Entity entity) {
        var pos = new JsonObject(); pos.addProperty("x", entity.getX()); pos.addProperty("y", entity.getY()); pos.addProperty("z", entity.getZ()); return pos;
    }

    public static void record(ServerPlayerEntity p, String type, String actor, String description, boolean aggregate, String source) {
        if (events == null) return;
        var event = WorldEventLog.event(WorldIdentity.get(p.getWorld().getServer()), OffsetDateTime.now(), p.getWorld().getTimeOfDay(),
            p.getWorld().getRegistryKey().getValue().toString(), p.getX(), p.getY(), p.getZ(), type, actor,
            description.length() > 1000 ? description.substring(0, 1000) : description);
        if (source != null) event.addProperty("source", source);
        try { events.record(event, aggregate); }
        catch (IOException failure) { DeskPetMod.LOGGER.error("Could not append local world event", failure); }
        if (!aggregate) listener.accept(event);
    }
    static void recordAt(ServerPlayerEntity actor, net.minecraft.server.world.ServerWorld world, net.minecraft.util.math.BlockPos pos, String type, String description) {
        recordAt(actor, world, pos, type, description, null);
    }
    /** As above, with the operation's own fields (what, which kind, how many) so her brain can react to it. */
    static void recordAt(ServerPlayerEntity actor, net.minecraft.server.world.ServerWorld world, net.minecraft.util.math.BlockPos pos, String type, String description, JsonObject extra) {
        if (events == null) throw new IllegalStateException("世界的记录还没准备好，请稍后再试");
        var event = WorldEventLog.event(WorldIdentity.get(world.getServer()), OffsetDateTime.now(), world.getTimeOfDay(),
            world.getRegistryKey().getValue().toString(), pos.getX(), pos.getY(), pos.getZ(), type, "god", description);
        if (extra != null) for (var entry : extra.entrySet()) if (!event.has(entry.getKey())) event.add(entry.getKey(), entry.getValue());
        try { events.record(event, false); } catch (IOException failure) {
            throw new IllegalStateException("操作已经发生，但没能写入今天的记录，请检查磁盘空间", failure);
        }
        listener.accept(event);
    }
    static void checkEventLog() {
        if (events == null) throw new IllegalStateException("世界的记录还没准备好，请稍后再试");
        try { events.checkWritable(OffsetDateTime.now()); }
        catch (IOException failed) { throw new IllegalStateException("今天的记录暂时写不了，请检查磁盘空间后再操作", failed); }
    }
    private static void tick(MinecraftServer server) {
        GodOperations.tick();
        if (++ticks % 5 != 0) return;
        if (atlas != null) {
            var bot = her(server);
            try {
                if (bot != null && bot.isAlive()) atlas.visit(bot.getWorld(), bot.getBlockPos(), ticks);
                else if (ticks % 100 == 0) atlas.flush();
            } catch (IOException | RuntimeException failure) {
                DeskPetMod.LOGGER.warn("Atlas recording paused until next start", failure);
                atlas = null;
            }
        }
        if (ticks % 20 != 0) return;
        var world = server.getOverworld(); long today = Math.floorDiv(world.getTimeOfDay(), 24000) + 1;
        if (day != -1 && today != day) worldEvent(server, "new_day", "新的一天开始了");
        if (raining != null && (raining != world.isRaining() || thundering != world.isThundering()))
            worldEvent(server, "weather", world.isThundering() ? "天空响起了雷声" : world.isRaining() ? "下雨了" : "天晴了");
        day = today; raining = world.isRaining(); thundering = world.isThundering();
        try {
            if (events != null) events.flush(OffsetDateTime.now(), false);
            var directory = server.getSavePath(WorldSavePath.ROOT).resolve("deskpet"); Files.createDirectories(directory);
            var stage = directory.resolve("world-state.json.next"); Files.writeString(stage, state(server) + "\n");
            Files.move(stage, directory.resolve("world-state.json"), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException failure) { DeskPetMod.LOGGER.warn("Could not save world view", failure); }
        if (FabricLoader.getInstance().isModLoaded("squaremap")) SquaremapWorldMarkers.tick(server);
    }
    private static void worldEvent(MinecraftServer server, String type, String description) {
        if (events == null) return;
        var world = server.getOverworld(); var pos = world.getSpawnPos();
        var event = WorldEventLog.event(WorldIdentity.get(server), OffsetDateTime.now(), world.getTimeOfDay(),
            world.getRegistryKey().getValue().toString(), pos.getX(), pos.getY(), pos.getZ(), type, "world", description);
        try { events.record(event, false); }
        catch (IOException failure) { DeskPetMod.LOGGER.error("Could not append world event", failure); }
        listener.accept(event);
    }
    public static String human(Exception error) {
        if(error instanceof java.util.concurrent.CompletionException && error.getCause() instanceof Exception cause) return human(cause);
        if(error instanceof IOException) {
            DeskPetMod.LOGGER.warn("World save operation failed",error);
            return "这次没能保存，请检查硬盘是否有足够空间，再重新进入世界。";
        }
        String message=error.getMessage();
        if((error instanceof IllegalArgumentException || error instanceof IllegalStateException) && message!=null
            && message.codePoints().anyMatch(code->Character.UnicodeScript.of(code)==Character.UnicodeScript.HAN)
            && !message.contains("/") && !message.contains("\\") && !message.contains("Exception")) return message;
        DeskPetMod.LOGGER.warn("World operation failed",error);
        return "这次没能完成，请稍后再试。";
    }
}
