package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.minecraft.block.ChestBlock;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.SpawnReason;
import net.minecraft.inventory.Inventory;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.Registries;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.Identifier;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.world.Heightmap;

final class GodOperations {
    static final Map<String, String> STRUCTURES = Map.ofEntries(
        Map.entry("village_plains", "平原村庄"), Map.entry("village_desert", "沙漠村庄"),
        Map.entry("village_savanna", "热带草原村庄"), Map.entry("village_taiga", "针叶林村庄"),
        Map.entry("village_snowy", "雪原村庄"), Map.entry("mansion", "林地府邸"),
        Map.entry("pillager_outpost", "掠夺者前哨站"), Map.entry("ruined_portal", "废弃传送门"),
        Map.entry("shipwreck", "沉船"), Map.entry("igloo", "雪屋"), Map.entry("desert_pyramid", "沙漠神殿"),
        Map.entry("jungle_pyramid", "丛林神庙"), Map.entry("swamp_hut", "女巫小屋"));
    static final Map<String, String> CREATURES = Map.ofEntries(Map.entry("cow", "牛"), Map.entry("sheep", "羊"),
        Map.entry("pig", "猪"), Map.entry("chicken", "鸡"), Map.entry("horse", "马"), Map.entry("wolf", "狼"),
        Map.entry("cat", "猫"), Map.entry("zombie", "僵尸"), Map.entry("skeleton", "骷髅"),
        Map.entry("spider", "蜘蛛"), Map.entry("creeper", "苦力怕"), Map.entry("witch", "女巫"));
    private static final Set<String> HOSTILES = Set.of("zombie", "skeleton", "spider", "creeper", "witch");
    private record Actor(UUID uuid, net.minecraft.server.MinecraftServer server, ServerPlayerEntity player) {}
    private record Preview(UUID owner, String worldId, JsonObject request, ServerWorld world, BlockPos pos,
        long expiresAt, String description, boolean directLightning) {}
    private static final Map<String, Preview> PREVIEWS = new HashMap<>();
    private static final Set<String> IN_FLIGHT = new java.util.HashSet<>();
    private static final Map<UUID, GodSafety> SAFETY = new HashMap<>();
    private static GodSafety safety(ServerWorld world) {
        return SAFETY.computeIfAbsent(dev.deskpet.minecraft.WorldIdentity.get(world.getServer()), id -> new GodSafety(
            world.getServer().getSavePath(net.minecraft.util.WorldSavePath.ROOT).resolve("deskpet/hostile-summons.json")));
    }
    static void clear() { StructureLoads.clear(); PREVIEWS.clear(); IN_FLIGHT.clear(); SAFETY.clear(); }
    static void tick() { StructureLoads.tick(); }

    static JsonObject prepare(ServerPlayerEntity owner, JsonObject request) {
        return prepare(new Actor(owner.getUuid(), owner.getWorld().getServer(), owner), request);
    }
    static JsonObject prepare(net.minecraft.server.MinecraftServer server, JsonObject request) {
        return prepare(new Actor(GodWorldService.ownerId(), server, GodWorldService.owner(server)), request);
    }
    private static JsonObject prepare(Actor actor, JsonObject request) {
        checkOwner(actor);
        var owner = actor.player;
        GodWorldService.checkEventLog();
        var server = actor.server; var her = GodWorldService.her(server);
        String operation = text(request, "operation"); String target = text(request, "target");
        String kind = text(request, "kind");
        if (!Set.of("structure", "summon", "lightning", "give", "teleport_owner", "teleport_home", "heal", "feed").contains(operation))
            throw new IllegalArgumentException("暂时不支持这个操作");
        if (operation.equals("teleport_owner") && owner == null) throw new IllegalArgumentException("请先用主人的角色进入游戏，再把她带到身边");
        if (operation.equals("structure") && !STRUCTURES.containsKey(kind)) throw new IllegalArgumentException("请选择列表里的建筑");
        if (operation.equals("summon") && !CREATURES.containsKey(kind)) throw new IllegalArgumentException("请选择列表里的动物或怪物");
        if (operation.equals("summon") && HOSTILES.contains(kind) && her==null)
            throw new IllegalArgumentException("她现在不在线，没法确认安全距离，等她回来再召唤怪物吧");
        if (her == null && !target.equals("crosshair")) throw new IllegalArgumentException("她现在不在线，等她回来再试吧");
        if (operation.equals("give")) {
            var item = Registries.ITEM.get(Identifier.of(text(request, "item")));
            if (item == net.minecraft.item.Items.AIR || number(request, "count", 1) < 1 || number(request, "count", 1) > 2304)
                throw new IllegalArgumentException("请选择物品，数量在 1 到 2304 之间");
            if (!Set.of("direct", "chest", "drop").contains(text(request, "delivery"))) throw new IllegalArgumentException("请选择把物品放在哪里");
        }
        ServerWorld world; BlockPos pos;
        if (target.equals("crosshair")) {
            if (owner == null) throw new IllegalArgumentException("请先进入游戏，才能选择准星所指的位置");
            HitResult hit = owner.raycast(128, 0, false);
            if (!(hit instanceof BlockHitResult block) || hit.getType() != HitResult.Type.BLOCK) throw new IllegalArgumentException("请把准星对着 128 格内的地面");
            world = owner.getWorld(); pos = block.getBlockPos().up();
        } else if (target.equals("near_her") || target.equals("her")) {
            world = her.getWorld();
            int distance = target.equals("her") ? 0 : operation.equals("structure") ? 80 : operation.equals("lightning") || HOSTILES.contains(kind) ? 16 : 5;
            pos = her.getBlockPos().east(distance);
            if (distance != 0) {
                // getTopPosition alone can return the bottom of a not-yet-loaded chunk.
                world.getChunk(pos);
                pos = world.getTopPosition(Heightmap.Type.MOTION_BLOCKING_NO_LEAVES, pos);
            }
        } else throw new IllegalArgumentException("请选择准星所指的位置或她附近");
        validateLocation(world, pos);
        boolean directLightning = operation.equals("lightning") && her != null && her.getWorld() == world && her.squaredDistanceTo(pos.toCenterPos()) < 12 * 12;
        if (operation.equals("summon") && HOSTILES.contains(kind)) {
            if (her != null && her.getWorld() == world && !GodSafety.distanceAllowed(her.squaredDistanceTo(pos.toCenterPos())))
                throw new IllegalArgumentException("怪物要离她至少 12 格，请选远一点的位置");
            if (!safety(world).canSummon(System.currentTimeMillis())) throw new IllegalArgumentException("这五分钟已经召唤了八只怪物，先等一会儿吧");
        }
        String description = switch (operation) {
            case "structure" -> "主人将在 " + label(pos) + " 放置" + STRUCTURES.get(kind) + "；预估范围约 " + structureRadius(kind) * 2 + "×" + structureRadius(kind) * 2 + " 格，可能覆盖原来的地形";
            case "summon" -> "主人将在 " + label(pos) + " 召唤一只" + CREATURES.get(kind);
            case "lightning" -> directLightning ? "雷电会直接打到她附近，可能伤到她" : "主人将在她附近或准星所指的位置打一道雷";
            case "give" -> "主人将给她 " + number(request, "count", 1) + " 个" + Registries.ITEM.get(Identifier.of(text(request, "item"))).getName().getString();
            case "teleport_owner" -> "主人将把她带到自己身边";
            case "teleport_home" -> "主人将把她送回家";
            case "heal" -> "主人将帮她恢复全部血量";
            default -> "主人将让她吃饱";
        };
        long now = System.currentTimeMillis(); PREVIEWS.values().removeIf(p -> p.expiresAt < now);
        if (PREVIEWS.size() >= 32) throw new IllegalArgumentException("待确认的操作太多，请先完成或等它们过期");
        String token = UUID.randomUUID().toString();
        PREVIEWS.put(token, new Preview(actor.uuid, dev.deskpet.minecraft.WorldIdentity.get(server).toString(), request.deepCopy(), world,
            pos.toImmutable(), now + 60_000, description, directLightning));
        var result = new JsonObject(); result.addProperty("token", token); result.addProperty("description", description);
        result.addProperty("requiresSecondConfirmation", directLightning);
        if (operation.equals("structure")) {
            int radius = structureRadius(kind); var bounds = new JsonObject();
            bounds.addProperty("minX", pos.getX() - radius); bounds.addProperty("maxX", pos.getX() + radius);
            bounds.addProperty("minZ", pos.getZ() - radius); bounds.addProperty("maxZ", pos.getZ() + radius);
            bounds.addProperty("minY", pos.getY() - 32); bounds.addProperty("maxY", pos.getY() + 100);
            result.add("bounds", bounds);
            if (owner != null) GodPreview.show(owner, world, pos, radius);
        }
        return result;
    }

    static String confirm(ServerPlayerEntity owner, JsonObject request) throws Exception {
        return confirm(new Actor(owner.getUuid(), owner.getWorld().getServer(), owner), request);
    }
    static java.util.concurrent.CompletableFuture<String> confirmAsync(ServerPlayerEntity owner, JsonObject request) throws Exception {
        return confirmAsync(new Actor(owner.getUuid(),owner.getWorld().getServer(),owner),request);
    }
    static java.util.concurrent.CompletableFuture<String> confirmAsync(net.minecraft.server.MinecraftServer server, JsonObject request) throws Exception {
        return confirmAsync(new Actor(GodWorldService.ownerId(),server,GodWorldService.owner(server)),request);
    }
    private static java.util.concurrent.CompletableFuture<String> confirmAsync(Actor actor, JsonObject request) throws Exception {
        checkOwner(actor);
        String token=text(request,"token"); var preview=PREVIEWS.get(token);
        if(preview==null || !preview.owner.equals(actor.uuid) || preview.expiresAt<System.currentTimeMillis())
            throw new IllegalArgumentException("这次预览已经过期，请重新选择");
        if(IN_FLIGHT.contains(token)) throw new IllegalArgumentException("正在准备这座建筑的地形，请稍等一会儿");
        if(!text(preview.request,"operation").equals("structure"))
            return java.util.concurrent.CompletableFuture.completedFuture(confirm(actor,request));
        var bounds=actualStructureBounds(preview.world,preview.pos,text(preview.request,"kind"));
        if(bounds==null) { PREVIEWS.remove(token); throw new IllegalArgumentException("这里的地形不适合这座建筑，请换一个位置"); }
        var loading=StructureLoads.prepare(preview.world,bounds);
        PREVIEWS.put(token,new Preview(preview.owner,preview.worldId,preview.request,preview.world,preview.pos,System.currentTimeMillis()+120_000,preview.description,preview.directLightning));
        IN_FLIGHT.add(token);
        return loading.thenApply(ignored->{
            try { return confirm(actor,request); }
            catch(Exception failure) { throw new java.util.concurrent.CompletionException(failure); }
        }).whenComplete((description,failure)->{ IN_FLIGHT.remove(token); PREVIEWS.remove(token); });
    }
    static String confirm(net.minecraft.server.MinecraftServer server, JsonObject request) throws Exception {
        return confirm(new Actor(GodWorldService.ownerId(), server, GodWorldService.owner(server)), request);
    }
    private static String confirm(Actor actor, JsonObject request) throws Exception {
        checkOwner(actor);
        var owner = actor.player;
        GodWorldService.checkEventLog();
        String token = text(request, "token"); var preview = PREVIEWS.get(token);
        if (preview == null || !preview.owner.equals(actor.uuid) || preview.expiresAt < System.currentTimeMillis()
            || !preview.worldId.equals(dev.deskpet.minecraft.WorldIdentity.get(actor.server).toString()))
            throw new IllegalArgumentException("这次预览已经过期，请重新选择");
        if (preview.directLightning && (!request.has("secondConfirmation") || !request.get("secondConfirmation").getAsBoolean()))
            throw new IllegalArgumentException("雷电可能伤到她，请再确认一次");
        // Consume first. A replay cannot repeat a destructive action, including after a partial vanilla failure.
        PREVIEWS.remove(token);
        var action = preview.request; String operation = text(action, "operation"), kind = text(action, "kind");
        var server = actor.server; var her = GodWorldService.her(server);
        var world = preview.world; var pos = preview.pos; validateLocation(world, pos);
        ServerWorld eventWorld=world; BlockPos eventPos=pos;
        if (!Set.of("structure", "summon", "lightning").contains(operation) && her == null) throw new IllegalArgumentException("她刚刚离线了，请等她回来");
        switch (operation) {
            case "structure" -> {
                int radius = structureRadius(kind);
                if (!world.getWorldBorder().contains(pos.add(radius, 0, radius)) || !world.getWorldBorder().contains(pos.add(-radius, 0, -radius)))
                    throw new IllegalArgumentException("这里太靠近世界边界，请往里选一些");
                var bounds = actualStructureBounds(world, pos, kind);
                if (bounds == null) throw new IllegalArgumentException("这里的地形不适合这座建筑，请换一个位置");
                int minChunkX = bounds.getMinX() >> 4, maxChunkX = bounds.getMaxX() >> 4;
                int minChunkZ = bounds.getMinZ() >> 4, maxChunkZ = bounds.getMaxZ() >> 4;
                if ((long)(maxChunkX - minChunkX + 1) * (maxChunkZ - minChunkZ + 1) > 1024)
                    throw new IllegalArgumentException("这座建筑需要的范围太大了，请换一个位置");
                if (!world.getWorldBorder().contains(new BlockPos(bounds.getMinX(), pos.getY(), bounds.getMinZ()))
                    || !world.getWorldBorder().contains(new BlockPos(bounds.getMaxX(), pos.getY(), bounds.getMaxZ())))
                    throw new IllegalArgumentException("这座建筑会超出世界边界，请往里选一些");
                // StructureLoads prepared the full footprint and its lighting neighbours over several ticks.
                for (int x = minChunkX; x <= maxChunkX; x++) for (int z = minChunkZ; z <= maxChunkZ; z++)
                    if (!world.isPosLoaded(new BlockPos(x << 4, pos.getY(), z << 4)))
                        throw new IllegalArgumentException("这片地形还没准备好，请稍后再试");
                try {
                    int result = server.getCommandManager().getDispatcher().execute("place structure minecraft:" + kind + " " + pos.getX() + " " + pos.getY() + " " + pos.getZ(),
                        server.getCommandSource().withWorld(world).withLevel(4).withSilent());
                    if (result <= 0) throw new IllegalArgumentException("这里的地形不适合这座建筑，请换一个位置");
                } catch (com.mojang.brigadier.exceptions.CommandSyntaxException failed) {
                    dev.deskpet.minecraft.DeskPetMod.LOGGER.warn("Structure {} at {} could not be placed: {}", kind, pos, failed.getMessage());
                    throw new IllegalArgumentException("这里没能放下这座建筑，可能是地形不合适或范围超出了边界，请换一个位置");
                }
                GodWorldService.recordAt(owner, world, pos, "structure_generated", completedDescription(action, pos), operationFacts(action));
            }
            case "summon" -> {
                if (HOSTILES.contains(kind)) {
                    if(her==null) throw new IllegalArgumentException("她刚刚离线了，没法确认安全距离，等她回来再召唤怪物吧");
                    if (her != null && her.getWorld() == world && !GodSafety.distanceAllowed(her.squaredDistanceTo(pos.toCenterPos())))
                        throw new IllegalArgumentException("她走近了这里，怪物现在离她不足 12 格，请重新选择");
                    if (!safety(world).canSummon(System.currentTimeMillis())) throw new IllegalArgumentException("这五分钟已经召唤了八只怪物，请稍等");
                    // Reserve durably before spawning. A crash can consume a slot, never bypass the cap.
                    safety(world).summoned(System.currentTimeMillis());
                }
                var type = Registries.ENTITY_TYPE.get(Identifier.ofVanilla(kind));
                if (type.spawn(world, pos, SpawnReason.COMMAND) == null) throw new IllegalArgumentException("这里没有足够的空间，请换一个位置");
            }
            case "lightning" -> {
                if (her != null && her.getWorld() == world && her.squaredDistanceTo(pos.toCenterPos()) < 12 * 12
                    && (!preview.directLightning || !request.has("secondConfirmation") || !request.get("secondConfirmation").getAsBoolean()))
                    throw new IllegalArgumentException("她走近了雷电的位置，请重新预览并再次确认");
                var bolt = EntityType.LIGHTNING_BOLT.create(world, SpawnReason.COMMAND);
                if (bolt == null) throw new IllegalArgumentException("雷电没能出现，请稍后再试");
                bolt.refreshPositionAfterTeleport(pos.toCenterPos());
                if(!world.spawnEntity(bolt)) throw new IllegalArgumentException("雷电没能出现，请稍后再试");
            }
            case "give" -> { var destination=give(her, action); eventWorld=destination.world; eventPos=destination.pos; }
            case "heal" -> her.setHealth(her.getMaxHealth());
            case "feed" -> { her.getHungerManager().setFoodLevel(20); her.getHungerManager().setSaturationLevel(20); }
            case "teleport_owner" -> {
                if (owner == null) throw new IllegalArgumentException("主人刚刚离开了游戏，请进入游戏后再试");
                if (!her.teleport(owner.getWorld(), owner.getX() + 1, owner.getY(), owner.getZ(), Set.of(), her.getYaw(), her.getPitch(), true))
                    throw new IllegalArgumentException("没能把她带到你身边，请换到空一些的位置再试");
            }
            case "teleport_home" -> {
                var home = her.getRespawn();
                if (home == null) throw new IllegalArgumentException("她还没有记住家的位置，先让她睡一次床吧");
                var homeWorld = server.getWorld(home.dimension());
                if (homeWorld == null) throw new IllegalArgumentException("家所在的世界暂时不可用");
                // Vanilla chooses a safe position beside the bed rather than placing her inside it.
                if (her.teleportTo(her.getRespawnTarget(false, net.minecraft.world.TeleportTarget.NO_OP)) == null)
                    throw new IllegalArgumentException("暂时没能安全回家，请检查床附近有没有空位");
            }
        }
        String completed = completedDescription(action, pos);
        if (!Set.of("structure", "summon", "lightning", "give").contains(operation))
            GodWorldService.recordAt(owner, her.getWorld(), her.getBlockPos(), "god_action", completed, operationFacts(action));
        else GodWorldService.recordAt(owner, eventWorld, eventPos, "god_action", completed, operationFacts(action));
        return "完成了。" + completed;
    }

    private record Destination(ServerWorld world,BlockPos pos) {}
    private static Destination give(ServerPlayerEntity her, JsonObject request) {
        var item = Registries.ITEM.get(Identifier.of(text(request, "item"))); int count = number(request, "count", 1);
        String delivery = text(request, "delivery");
        if (delivery.equals("drop")) {
            while (count > 0) {
                int size = Math.min(count, item.getMaxCount()); count -= size;
                if(!her.getWorld().spawnEntity(new ItemEntity(her.getWorld(), her.getX() + 2, her.getY() + .5, her.getZ(), new ItemStack(item, size))))
                    throw new IllegalArgumentException("有些物品没能放到她附近，请先查看世界里已经出现的物品");
            }
            return new Destination(her.getWorld(),BlockPos.ofFloored(her.getX()+2,her.getY()+.5,her.getZ()));
        }
        Destination destination=new Destination(her.getWorld(),her.getBlockPos());
        Inventory inventory = her.getInventory();
        if (delivery.equals("chest")) {
            var home = her.getRespawn();
            if (home == null) throw new IllegalArgumentException("她还没有记住家的位置，请先让她睡一次床");
            var homeWorld = her.getWorld().getServer().getWorld(home.dimension());
            if (homeWorld == null) throw new IllegalArgumentException("家所在的世界暂时不可用");
            // Bounded loading: at most 3 x 3 chunks around the remembered home.
            for (int x = (home.pos().getX() - 8) >> 4; x <= (home.pos().getX() + 8) >> 4; x++)
                for (int z = (home.pos().getZ() - 8) >> 4; z <= (home.pos().getZ() + 8) >> 4; z++) homeWorld.getChunk(x, z);
            inventory = null;
            for (BlockPos pos : BlockPos.iterate(home.pos().add(-8, -3, -8), home.pos().add(8, 3, 8))) {
                if (!homeWorld.isChunkLoaded(pos)) continue;
                var state = homeWorld.getBlockState(pos);
                if (state.getBlock() instanceof ChestBlock chest) {
                    inventory = ChestBlock.getInventory(chest, state, homeWorld, pos, true);
                    if (inventory != null) { destination=new Destination(homeWorld,pos.toImmutable()); break; }
                }
            }
            if (inventory == null) throw new IllegalArgumentException("她家附近没有找到箱子，请先放一个箱子");
        }
        var sample = new ItemStack(item); int capacity = 0;
        int slots = delivery.equals("direct") ? 36 : inventory.size();
        for (int i = 0; i < slots; i++) {
            var existing = inventory.getStack(i);
            if (existing.isEmpty()) capacity += sample.getMaxCount();
            else if (ItemStack.areItemsAndComponentsEqual(existing, sample)) capacity += existing.getMaxCount() - existing.getCount();
        }
        if (capacity < count) throw new IllegalArgumentException(delivery.equals("direct") ? "她的背包装不下这些物品，请少给一些" : "箱子装不下这些物品，请少给一些");
        for (int i = 0; i < slots && count > 0; i++) {
            var existing = inventory.getStack(i);
            if (existing.isEmpty()) { int n = Math.min(sample.getMaxCount(), count); inventory.setStack(i, new ItemStack(item, n)); count -= n; }
            else if (ItemStack.areItemsAndComponentsEqual(existing, sample)) { int n = Math.min(existing.getMaxCount() - existing.getCount(), count); existing.increment(n); count -= n; }
        }
        inventory.markDirty(); her.playerScreenHandler.syncState();
        return destination;
    }
    private static void validateLocation(ServerWorld world, BlockPos pos) {
        if (world.isOutOfHeightLimit(pos) || !world.getWorldBorder().contains(pos)) throw new IllegalArgumentException("这个位置超出了世界范围，请换一个地方");
    }
    private static void checkOwner(Actor actor) {
        if (actor.uuid == null || !actor.uuid.equals(GodWorldService.ownerId())) throw new IllegalArgumentException("请先在她的世界设置主人的游戏名字");
        if (actor.player != null && !GodWorldService.isOwner(actor.player)) throw new IllegalArgumentException("只有主人能使用上帝能力");
        if (actor.player != null && !actor.player.isAlive()) throw new IllegalArgumentException("请先复活，再使用上帝能力");
    }
    static int structureRadius(String kind) { return kind.startsWith("village_") ? 160 : kind.equals("mansion") ? 96 : 48; }
    private static JsonObject operationFacts(JsonObject request) {
        var facts = new JsonObject();
        for (String key : new String[]{"operation", "kind", "item", "delivery"}) if (request.has(key)) facts.addProperty(key, text(request, key));
        if (request.has("count")) facts.addProperty("count", number(request, "count", 1));
        return facts;
    }
    private static String completedDescription(JsonObject request, BlockPos pos) {
        return switch (text(request, "operation")) {
            case "structure" -> "主人在 " + label(pos) + " 生成了" + STRUCTURES.get(text(request, "kind"));
            case "summon" -> "主人在 " + label(pos) + " 召唤了一只" + CREATURES.get(text(request, "kind"));
            case "lightning" -> "主人在 " + label(pos) + " 打了一道雷";
            case "give" -> "主人给了她 " + number(request, "count", 1) + " 个" + Registries.ITEM.get(Identifier.of(text(request, "item"))).getName().getString()
                + (text(request, "delivery").equals("chest") ? "，放在她家附近的箱子里" : text(request, "delivery").equals("drop") ? "，放在她附近" : "");
            case "teleport_owner" -> "主人把她带到了自己身边";
            case "teleport_home" -> "主人把她送回了家";
            case "heal" -> "主人帮她恢复了全部血量";
            default -> "主人让她吃饱了";
        };
    }
    private static net.minecraft.util.math.BlockBox actualStructureBounds(ServerWorld world, BlockPos pos, String kind) {
        var entry = world.getRegistryManager().getOrThrow(net.minecraft.registry.RegistryKeys.STRUCTURE)
            .getOrThrow(net.minecraft.registry.RegistryKey.of(net.minecraft.registry.RegistryKeys.STRUCTURE, Identifier.ofVanilla(kind)));
        var generator = world.getChunkManager().getChunkGenerator();
        var start = entry.value().createStructureStart(entry, world.getRegistryKey(), world.getRegistryManager(), generator,
            generator.getBiomeSource(), world.getChunkManager().getNoiseConfig(), world.getStructureTemplateManager(), world.getSeed(),
            new net.minecraft.util.math.ChunkPos(pos), 0, world, biome -> true);
        return start.hasChildren() ? start.getBoundingBox() : null;
    }
    private static String label(BlockPos pos) { return "(" + pos.getX() + ", " + pos.getY() + ", " + pos.getZ() + ")"; }
    private static String text(JsonObject object, String key) { return object.has(key) ? object.get(key).getAsString() : ""; }
    private static int number(JsonObject object, String key, int fallback) { return object.has(key) ? object.get(key).getAsInt() : fallback; }
}
