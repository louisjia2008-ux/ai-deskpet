package dev.deskpet.minecraft.life;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.deskpet.minecraft.DeskPetMod;
import dev.deskpet.minecraft.god.GodWorldService;
import dev.deskpet.minecraft.life.skills.ChestSkill;
import dev.deskpet.minecraft.life.skills.ChopTree;
import dev.deskpet.minecraft.life.skills.Collect;
import dev.deskpet.minecraft.life.skills.Compost;
import dev.deskpet.minecraft.life.skills.SeedGarden;
import dev.deskpet.minecraft.life.skills.GardenFarm;
import dev.deskpet.minecraft.life.skills.Craft;
import dev.deskpet.minecraft.life.skills.Eat;
import dev.deskpet.minecraft.life.skills.Farm;
import dev.deskpet.minecraft.life.skills.Fight;
import dev.deskpet.minecraft.life.skills.FillBucket;
import dev.deskpet.minecraft.life.skills.Flee;
import dev.deskpet.minecraft.life.skills.Follow;
import dev.deskpet.minecraft.life.skills.Forage;
import dev.deskpet.minecraft.life.skills.GrowGrass;
import dev.deskpet.minecraft.life.skills.GatherString;
import dev.deskpet.minecraft.life.skills.Give;
import dev.deskpet.minecraft.life.skills.GoTo;
import dev.deskpet.minecraft.life.skills.Mine;
import dev.deskpet.minecraft.life.skills.StoneQuarry;
import dev.deskpet.minecraft.life.skills.ProspectIron;
import dev.deskpet.minecraft.life.skills.Place;
import dev.deskpet.minecraft.life.skills.Rest;
import dev.deskpet.minecraft.life.skills.Renovate;
import dev.deskpet.minecraft.life.skills.LayRug;
import dev.deskpet.minecraft.life.skills.LightHut;
import dev.deskpet.minecraft.life.skills.ReopenPath;
import dev.deskpet.minecraft.life.skills.RearExit;
import dev.deskpet.minecraft.life.skills.Shear;
import dev.deskpet.minecraft.life.skills.Sleep;
import dev.deskpet.minecraft.life.skills.Smelt;
import dev.deskpet.minecraft.life.skills.Hunt;
import dev.deskpet.minecraft.life.skills.BuildHut;
import dev.deskpet.minecraft.life.skills.BuildPen;
import dev.deskpet.minecraft.life.skills.Pen;
import dev.deskpet.minecraft.life.skills.Lure;
import dev.deskpet.minecraft.life.skills.Breed;
import dev.deskpet.minecraft.life.skills.BuildPlan;
import dev.deskpet.minecraft.plan.PlanService;
import dev.deskpet.minecraft.life.skills.Explore;
import dev.deskpet.minecraft.life.skills.DigIn;
import dev.deskpet.minecraft.life.skills.DigOut;
import dev.deskpet.minecraft.life.skills.Wander;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.passive.AnimalEntity;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.Registries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.text.Text;
import net.minecraft.util.math.BlockPos;

/**
 * DeskPet's line to her body, through the dedicated server's own stdin queue only (never chat, RCON or
 * command blocks). Requests are base64 JSON; replies and events are single log lines.
 */
public final class LifeChannel {
    private LifeChannel() {}

    public static void console(MinecraftServer server, String encoded) {
        var response = new JsonObject();
        try {
            if (encoded.length() > 8192) throw new IllegalArgumentException("request too large");
            var request = JsonParser.parseString(new String(Base64.getUrlDecoder().decode(encoded), StandardCharsets.UTF_8)).getAsJsonObject();
            String requestId = request.get("requestId").getAsString();
            if (!requestId.matches("[A-Za-z0-9_-]{1,80}")) throw new IllegalArgumentException("bad request id");
            response.addProperty("requestId", requestId);
            String op = request.get("op").getAsString();
            switch (op) {
                case "spawn" -> { if (HerPresence.spawn(server) == null) throw new IllegalStateException("她正在进入世界"); }
                case "remove" -> {
                    // The last live frame and player save must be one server-thread operation.
                    // A tick freeze alone still lets players and mod callbacks move.
                    try { response.add("departed", observe(server)); }
                    finally { HerLife.cancel(server, "removed"); HerPresence.remove(server); }
                }
                case "observe" -> {}
                case "do" -> {
                    String taskId = request.get("taskId").getAsString();
                    if (!taskId.matches("[A-Za-z0-9_-]{1,80}")) throw new IllegalArgumentException("bad task id");
                    HerBody body = HerPresence.find(server);
                    if (body == null) throw new IllegalStateException("她现在不在世界里");
                    Skill skill = skill(body, request.get("skill").getAsString(), request.has("args") ? request.getAsJsonObject("args") : new JsonObject());
                    response.addProperty("accepted", true);
                    // Reply first, so a skill that ends at once reports after its acceptance.
                    response.add("state", observe(server));
                    response.addProperty("ok", true);
                    DeskPetMod.LOGGER.info("DeskPet life response {}", response);
                    HerLife.start(server, taskId, skill);
                    return;
                }
                case "cancel" -> response.addProperty("cancelled", HerLife.cancel(server, "cancelled"));
                case "say" -> say(server, request.get("text").getAsString());
                case "note" -> note(server, request.get("kind").getAsString(), request.get("text").getAsString());
                case "scan" -> response.add("found", scan(server, request));
                default -> throw new IllegalArgumentException("unknown op");
            }
            response.add("state", observe(server));
            response.addProperty("ok", true);
        } catch (Exception failure) {
            response.addProperty("ok", false);
            response.addProperty("error", failure.getMessage() == null ? failure.getClass().getSimpleName() : failure.getMessage());
        }
        DeskPetMod.LOGGER.info("DeskPet life response {}", response);
    }

    private static int integer(JsonObject args, String key, int fallback) {
        return args.has(key) ? args.get(key).getAsInt() : fallback;
    }

    private static BlockPos pos(JsonObject args) {
        if (!args.has("x") || !args.has("y") || !args.has("z")) return null;
        return new BlockPos(args.get("x").getAsInt(), args.get("y").getAsInt(), args.get("z").getAsInt());
    }

    private static BlockPos bed(JsonObject args) {
        if (!args.has("bed") || !args.get("bed").isJsonArray()) return null;
        var at = args.getAsJsonArray("bed");
        return at.size() == 3 ? new BlockPos(at.get(0).getAsInt(), at.get(1).getAsInt(), at.get(2).getAsInt()) : null;
    }

    private static BlockPos required(JsonObject args) {
        BlockPos pos = pos(args);
        if (pos == null) throw new IllegalArgumentException("x, y, z required");
        return pos;
    }

    private static List<BlockPos> avoid(JsonObject args) {
        if (!args.has("avoid")) return List.of();
        var lost = args.getAsJsonArray("avoid");
        if (lost.size() > 4) throw new IllegalArgumentException("at most four remembered sites");
        return lost.asList().stream().map(p -> required(p.getAsJsonObject())).toList();
    }

    private static String label(JsonObject args) {
        if (!args.has("items")) return "unknown";
        var items = args.get("items");
        return items.isJsonArray() ? (items.getAsJsonArray().isEmpty() ? "unknown" : items.getAsJsonArray().get(0).getAsString()) : items.getAsString();
    }

    /** The brain's positions are [x, y, z]; accept object coordinates for older callers too. */
    private static BlockPos planChest(JsonObject args) {
        var chest = args.get("chest");
        if (chest == null || chest.isJsonNull()) return null;
        if (chest.isJsonArray()) {
            var coordinates = chest.getAsJsonArray();
            if (coordinates.size() != 3) throw new IllegalArgumentException("材料箱的位置需要三个坐标");
            return new BlockPos(coordinates.get(0).getAsInt(), coordinates.get(1).getAsInt(), coordinates.get(2).getAsInt());
        }
        if (chest.isJsonObject()) {
            BlockPos position = pos(chest.getAsJsonObject());
            if (position != null) return position;
        }
        throw new IllegalArgumentException("材料箱的位置需要三个坐标");
    }

    static Skill skill(HerBody body, String name, JsonObject args) {
        return switch (name) {
            case "portal_scout" -> new dev.deskpet.minecraft.life.skills.PortalScout(args.get("dimension").getAsString());
            case "repair_picks" -> new dev.deskpet.minecraft.life.skills.RepairPicks();
            case "station_run" -> new dev.deskpet.minecraft.life.skills.RunStation(required(args),
                args.has("smelter") && args.get("smelter").getAsBoolean(),
                args.has("resume") && args.get("resume").getAsBoolean());
            case "station_survey" -> new dev.deskpet.minecraft.life.skills.StationSurvey(required(args),
                args.has("smelter") && args.get("smelter").getAsBoolean());
            case "auto_smelter" -> new dev.deskpet.minecraft.life.skills.AutoSmelter(required(args));
            case "collection_station" -> new dev.deskpet.minecraft.life.skills.CollectionStation(required(args));
            case "go_to" -> new GoTo(required(args), args.has("reach") ? args.get("reach").getAsDouble() : 0,
                args.has("pasture") && args.get("pasture").getAsBoolean(), avoid(args));
            case "reopen_path" -> new ReopenPath(required(args), net.minecraft.util.math.Direction.byId(args.get("facing").getAsString()));
            case "rear_exit" -> new RearExit(required(args), net.minecraft.util.math.Direction.byId(args.get("facing").getAsString()),
                args.has("install") && args.get("install").getAsBoolean(),
                args.has("watchAt") ? required(args.getAsJsonObject("watchAt")) : null);
            case "collect" -> args.has("fibres") && args.get("fibres").getAsBoolean()
                ? Collect.forFibres() : new Collect(integer(args, "radius", 8));
            case "chop_tree" -> args.has("trail") && args.get("trail").getAsBoolean() ? ChopTree.onTrail(required(args))
                : new ChopTree(integer(args, "radius", 32), args.has("log") ? args.get("log").getAsString() : null);
            case "prospect_iron" -> new ProspectIron(required(args), args.getAsJsonArray("trail"),
                integer(args, "count", 5), integer(args, "rotation", 0), args.has("returning") && args.get("returning").getAsBoolean(),
                integer(args, "fork", -1), integer(args, "side", 0)).avoid(args.getAsJsonArray("avoid"))
                .deep(args.has("deep") && args.get("deep").getAsBoolean()).links(args.getAsJsonArray("links"))
                .reservePick(args.has("keepIron") && args.get("keepIron").getAsBoolean());
            case "mine" -> args.has("bedString") && args.get("bedString").getAsBoolean() ? new GatherString()
                : args.has("kindling") && args.get("kindling").getAsBoolean() ? Mine.kindling()
                : args.has("quarry") && args.get("quarry").getAsBoolean() ? new StoneQuarry(pos(args))
                : args.has("dyeFlowers")
                ? Mine.bedFlowers(body, args.getAsJsonArray("dyeFlowers"), integer(args, "radius", 16))
                : new Mine(Things.blocks(args.get("blocks")), args.get("blocks").toString(), integer(args, "count", 8),
                integer(args, "radius", 20), args.has("shallow") && args.get("shallow").getAsBoolean());
            case "craft" -> new Craft(args.get("item").getAsString(), integer(args, "count", 1),
                args.has("stationary") && args.get("stationary").getAsBoolean());
            case "place" -> {
                BlockPos cell = pos(args);
                if (cell == null) cell = freeCellNear(body, args.has("workshop") && args.get("workshop").getAsBoolean());
                if (cell == null) throw new IllegalArgumentException("no free spot nearby");
                yield new Place(Things.items(args.get("items")), label(args), cell);
            }
            default -> livingSkill(body, name, args);
        };
    }

    private static Skill livingSkill(HerBody body, String name, JsonObject args) {
        return switch (name) {
            case "eat" -> new Eat();
            case "sleep" -> new Sleep(pos(args));
            case "chest_store" -> args.has("grainChest") && args.get("grainChest").getAsBoolean()
                ? ChestSkill.grainChest(required(args), false, Things.items(args.get("items")), integer(args, "count", 64))
                : args.has("granary") && args.get("granary").getAsBoolean()
                ? ChestSkill.grain(required(args), false, Things.items(args.get("items")), integer(args, "count", 64))
                : new ChestSkill(required(args), false, Things.items(args.get("items")), integer(args, "count", 64 * 36),
                args.has("stationary") && args.get("stationary").getAsBoolean());
            case "chest_take" -> args.has("grainChest") && args.get("grainChest").getAsBoolean()
                ? ChestSkill.grainChest(required(args), true, Things.items(args.get("items")), integer(args, "count", 12))
                : args.has("granary") && args.get("granary").getAsBoolean()
                ? ChestSkill.grain(required(args), true, Things.items(args.get("items")), integer(args, "count", 12))
                : new ChestSkill(required(args), true, Things.items(args.get("items")), integer(args, "count", 64),
                args.has("stationary") && args.get("stationary").getAsBoolean());
            default -> outdoorSkill(body, name, args);
        };
    }

    private static Skill outdoorSkill(HerBody body, String name, JsonObject args) {
        return switch (name) {
            case "forage" -> new Forage(required(args));
            case "grow_grass" -> new GrowGrass(required(args));
            case "gather_seeds" -> args.has("turf")
                ? SeedGarden.resume(required(args), required(args.getAsJsonObject("turf")))
                : SeedGarden.gather(required(args), required(args.getAsJsonObject("plant")));
            case "compost" -> args.has("turf")
                ? new SeedGarden(required(args), required(args.getAsJsonObject("turf")), integer(args, "budget", 0))
                : new Compost(required(args), args.has("bin") ? required(args.getAsJsonObject("bin")) : null,
                integer(args, "budget", 0)).trimmings(args.has("trimmings") && args.get("trimmings").getAsBoolean());
            case "farm" -> args.has("returnHome")
                ? new GardenFarm(required(args.getAsJsonObject("returnHome")), required(args),
                    args.has("localPlot") && args.get("localPlot").getAsBoolean(), args.has("fertilize") && args.get("fertilize").getAsBoolean())
                : args.has("localPlot") && args.get("localPlot").getAsBoolean()
                ? Farm.atHome(required(args), integer(args, "till", 0))
                : new Farm(required(args), integer(args, "radius", 4), integer(args, "till", 0),
                args.has("plantingOnly") && args.get("plantingOnly").getAsBoolean(),
                args.has("findShore") && args.get("findShore").getAsBoolean(),
                args.has("fertilize") && args.get("fertilize").getAsBoolean(),
                args.has("leaveRipe") && args.get("leaveRipe").getAsBoolean())
                    .expand(args.has("expand") && args.get("expand").getAsBoolean());
            case "fight" -> {
                var response = new Fight(integer(args, "radius", 12), (float) (args.has("giveUp") ? args.get("giveUp").getAsDouble() : 6),
                    args.has("creepers") && args.get("creepers").getAsBoolean());
                yield args.has("holdInside") && args.get("holdInside").getAsBoolean() ? response.holdInside(required(args)) : response;
            }
            case "flee" -> new Flee(pos(args), args.has("inside") && args.get("inside").getAsBoolean());
            case "follow" -> new Follow(args.has("distance") ? args.get("distance").getAsDouble() : 3, integer(args, "ticks", 20 * 60 * 5));
            case "give" -> new Give(Things.items(args.get("items")), label(args), integer(args, "count", 1));
            case "wander" -> new Wander(pos(args), integer(args, "radius", 8));
            case "rest" -> new Rest(integer(args, "ticks", 200), pos(args));
            case "smelt_collect" -> new Smelt(required(args));
            case "smelt" -> new Smelt(required(args), Things.items(args.get("items")), label(args), integer(args, "count", 1));
            case "build_hut" -> new BuildHut(pos(args), args.has("facing") ? net.minecraft.util.math.Direction.byId(args.get("facing").getAsString()) : null,
                args.has("temporaryTable") ? required(args.getAsJsonObject("temporaryTable")) : null);
            case "light_hut" -> new LightHut(required(args), net.minecraft.util.math.Direction.byId(args.get("facing").getAsString()));
            case "lay_rug" -> new LayRug(required(args), net.minecraft.util.math.Direction.byId(args.get("facing").getAsString()),
                args.get("item").getAsString());
            case "renovate" -> new Renovate(required(args), net.minecraft.util.math.Direction.byId(args.get("facing").getAsString()),
                args.get("style").getAsString(), integer(args, "phase", 0),
                args.has("wing") ? args.get("wing").getAsString() : "", integer(args, "span", 0),
                args.has("reserveBed") && args.get("reserveBed").getAsBoolean());
            case "build_plan" -> new BuildPlan(args.has("planId") ? args.get("planId").getAsString() : null,
                planChest(args));
            case "dig_in" -> new DigIn(0, integer(args, "untilHealth", 0));
            case "dig_out" -> new DigOut(pos(args), true, args.has("pathFailed") && args.get("pathFailed").getAsBoolean());
            case "explore" -> new Explore(args.has("yaw") ? args.get("yaw").getAsDouble() : body.getYaw(),
                integer(args, "distance", 64), args.has("seekTrees") && args.get("seekTrees").getAsBoolean(),
                args.has("seekPasture") && args.get("seekPasture").getAsBoolean(),
                args.has("seekForage") && args.get("seekForage").getAsBoolean(),
                args.has("seekStone") && args.get("seekStone").getAsBoolean()).avoiding(avoid(args))
                .lookingForHerd(args.has("herd") ? args.get("herd").getAsString() : null)
                .lookingForString(args.has("seekWeb") && args.get("seekWeb").getAsBoolean());
            case "hunt" -> new Hunt(Things.entities(args.get("animals")), integer(args, "count", 1), integer(args, "radius", 24))
                .inPen(args.has("herd") && args.get("herd").getAsBoolean(), args.has("wool") && args.get("wool").getAsBoolean());
            case "shear" -> new Shear().inPen(args.has("herd") && args.get("herd").getAsBoolean());
            case "fill_bucket" -> new FillBucket(integer(args, "radius", 24), args.has("findShore") && args.get("findShore").getAsBoolean());
            case "build_pen" -> new BuildPen(required(args), bed(args));
            case "lure" -> new Lure(args.get("animal").getAsString(), required(args), avoid(args));
            case "breed" -> new Breed(args.get("animal").getAsString());
            default -> throw new IllegalArgumentException("unknown skill " + name);
        };
    }

    /** A free cell beside her at her feet level, on solid ground, not where she stands. */
    private static BlockPos freeCellNear(HerBody body, boolean workshop) {
        var world = body.getWorld();
        BlockPos feet = body.getBlockPos();
        var outside = PlanService.gatheringArea(body);
        for (int radius = 1; radius <= (workshop ? 6 : 3); radius++) {
            for (BlockPos cell : BlockPos.iterate(feet.add(-radius, -1, -radius), feet.add(radius, 1, radius))) {
                if (Math.abs(cell.getX() - feet.getX()) < 1 && Math.abs(cell.getZ() - feet.getZ()) < 1) continue;
                if (!outside.test(cell)) continue;
                if (workshop && (!world.getBlockState(cell).isAir() || OwnerBlocks.inHome(cell.down())
                    || !world.isSkyVisible(cell.up()) || Things.nearFluid(world, cell))) continue;
                if (!world.getBlockState(cell).isReplaceable() || !world.getFluidState(cell).isEmpty()) continue;
                if (!world.getBlockState(cell.down()).isSolidBlock(world, cell.down()) || !world.getBlockState(cell.up()).isReplaceable()) continue;
                return cell.toImmutable();
            }
        }
        return null;
    }

    /** Things the brain wants to find again, e.g. the chest and furnace beside her bed. */
    private static JsonArray scan(MinecraftServer server, JsonObject request) {
        HerBody body = HerPresence.find(server);
        if (body == null) throw new IllegalStateException("她现在不在世界里");
        BlockPos centre = request.has("x") ? new BlockPos(request.get("x").getAsInt(), request.get("y").getAsInt(), request.get("z").getAsInt()) : body.getBlockPos();
        int radius = Math.max(1, Math.min(24, integer(request, "radius", 8)));
        var match = Things.blocks(request.get("blocks"));
        var found = new JsonArray();
        for (BlockPos pos : Things.find(body.getWorld(), centre, radius, radius, radius, match, pos -> true, 16)) {
            var item = new JsonObject();
            item.addProperty("block", Things.id(body.getWorld().getBlockState(pos).getBlock()));
            item.add("at", Things.pos(pos));
            found.add(item);
        }
        return found;
    }

    /** A line for today's diary, in her own words, chosen by the brain. */
    private static void note(MinecraftServer server, String kind, String text) {
        HerBody body = HerPresence.find(server);
        if (body == null) return;
        if (!kind.matches("[a-z_]{1,40}")) throw new IllegalArgumentException("bad note kind");
        String line = text.replaceAll("[\\p{Cntrl}§]", " ").strip();
        if (line.isEmpty()) return;
        GodWorldService.record(body, "life", "her", line.length() > 300 ? line.substring(0, 300) : line, false, kind);
    }

    private static void say(MinecraftServer server, String text) {
        HerBody body = HerPresence.find(server);
        if (body == null) throw new IllegalStateException("她现在不在世界里");
        String line = text.replaceAll("[\\p{Cntrl}§]", " ").strip();
        if (line.isEmpty()) return;
        if (line.length() > 256) line = line.substring(0, 256);
        server.getPlayerManager().broadcast(Text.translatable("chat.type.text", body.getDisplayName(), Text.literal(line)), false);
        GodWorldService.record(body, "chat", "her", line, false, null);
    }

    /** What her body knows right now: the brain's only view of the world besides events. */
    public static JsonObject observe(MinecraftServer server) {
        return observe(server, HerPresence.find(server));
    }

    public static JsonObject observe(MinecraftServer server, HerBody body) {
        var json = new JsonObject();
        json.addProperty("present", body != null);
        json.addProperty("wanted", HerPresence.wanted(server));
        json.addProperty("nameTaken", HerPresence.nameTakenByClient(server));
        json.add("planMissing", PlanService.bodyMissing(server, body));
        json.add("plan", PlanService.bodyStatus(server, body));
        var world = body == null ? server.getOverworld() : body.getWorld();
        var time = new JsonObject();
        time.addProperty("tick", world.getTime());
        time.addProperty("day", Math.floorDiv(world.getTimeOfDay(), 24000) + 1);
        time.addProperty("timeOfDay", Math.floorMod(world.getTimeOfDay(), 24000));
        time.addProperty("raining", world.isRaining());
        time.addProperty("thundering", world.isThundering());
        json.add("time", time);
        var owner = GodWorldService.owner(server);
        if (owner != null) {
            var o = new JsonObject();
            o.addProperty("name", owner.getGameProfile().getName());
            o.addProperty("mode", owner.interactionManager.getGameMode().asString());
            o.add("at", Things.pos(owner.getBlockPos()));
            o.addProperty("dimension", owner.getWorld().getRegistryKey().getValue().toString());
            if (body != null && owner.getWorld() == body.getWorld()) o.addProperty("distance", Math.round(Math.sqrt(owner.squaredDistanceTo(body)) * 10) / 10.0);
            json.add("owner", o);
        }
        if (body == null) return json;
        json.addProperty("alive", body.isAlive() && body.getHealth() > 0);
        // Use the same walking cell as GoTo. Standing on mud/farmland puts
        // vanilla's raw block position a cell inside the floor.
        json.add("at", Things.pos(body.isOnGround() ? body.navigator.feet() : body.getBlockPos()));
        json.addProperty("dimension", body.getWorld().getRegistryKey().getValue().toString());
        json.addProperty("health", body.getHealth());
        json.addProperty("food", body.getHungerManager().getFoodLevel());
        json.addProperty("saturation", body.getHungerManager().getSaturationLevel());
        json.addProperty("air", body.getAir());
        json.addProperty("sleeping", body.isSleeping());
        json.addProperty("inLava", body.isInLava());
        json.addProperty("onFire", body.isOnFire());
        json.addProperty("inWater", body.isTouchingWater());
        json.addProperty("afloat", dev.deskpet.minecraft.life.skills.DigOut.afloat(body));
        json.addProperty("light", world.getLightLevel(body.getBlockPos()));
        world.getBiome(body.getBlockPos()).getKey().ifPresent(key -> json.addProperty("biome", key.getValue().toString()));
        json.addProperty("armor", body.getArmor());
        json.addProperty("sky", world.isSkyVisible(body.getBlockPos().up()));
        if (Navigator.underLeavesOnly(world, body.navigator.feet())) json.addProperty("surface", true);
        var respawn = body.getRespawn();
        if (respawn != null && respawn.dimension() == world.getRegistryKey()) json.add("bed", Things.pos(respawn.pos()));
        observeInventory(body, json);
        var threats = observeThreats(body, json);
        // An outdoor bed can set her respawn before she ever builds the hut.
        boolean needsBed = !json.has("bed") || (respawn != null && !OwnerBlocks.inHome(respawn.pos()));
        observeWork(body, json, needsBed, time, threats);
        return json;
    }

    private static void observeInventory(HerBody body, JsonObject json) {
        Map<String, Integer> items = new TreeMap<>();
        Map<String, Integer> spentPicks = new TreeMap<>();
        for (int slot = 0; slot < body.getInventory().size(); slot++) {
            ItemStack stack = body.getInventory().getStack(slot);
            if (stack.isEmpty()) continue;
            String item = Registries.ITEM.getId(stack.getItem()).toString();
            items.merge(item, stack.getCount(), Integer::sum);
            if (item.endsWith("_pickaxe") && Hands.spent(stack)) spentPicks.merge(item, stack.getCount(), Integer::sum);
        }
        var inventory = new JsonObject();
        items.forEach(inventory::addProperty);
        json.add("inventory", inventory);
        if (!spentPicks.isEmpty()) {
            var spent = new JsonObject();
            spentPicks.forEach(spent::addProperty);
            json.add("spentPicks", spent);
        }
        int free = 0;
        for (int slot = 0; slot < PlayerInventory.MAIN_SIZE; slot++) if (body.getInventory().getStack(slot).isEmpty()) free++;
        json.addProperty("freeSlots", free);
        var batch = FurnaceWork.pending(body);
        if (batch != null) {
            if (batch.atStation()) {
                var ticket = new JsonObject();
                ticket.add("chest", Things.pos(batch.at()));
                ticket.addProperty("smelter", "smelter".equals(batch.kind()));
                json.add("stationWork", ticket);
            } else json.add("furnaceWork", Things.pos(batch.at()));
        }
        json.addProperty("wornPicks", dev.deskpet.minecraft.life.skills.RepairPicks.available(body));
        json.addProperty("pickUses", ProspectIron.pickUses(body));
        json.addProperty("workPickUses", body.getInventory().getMainStacks().stream()
            .filter(s -> s.isOf(net.minecraft.item.Items.STONE_PICKAXE))
            .mapToInt(s -> Math.max(0, s.getMaxDamage() - s.getDamage() - 1)).sum());
        json.addProperty("ironChestplate", body.getEquippedStack(net.minecraft.entity.EquipmentSlot.CHEST)
            .isOf(net.minecraft.item.Items.IRON_CHESTPLATE));
        json.addProperty("stoneUses", StoneQuarry.stoneUses(body));
    }

    private static JsonArray observeThreats(HerBody body, JsonObject json) {
        var world = body.getWorld();
        var threats = new JsonArray();
        var sealedBelow = new JsonArray();
        var checkedRoom = java.util.Set.<BlockPos>of();
        var caveRoofs = new java.util.HashMap<BlockPos, Boolean>();
        for (Entity threat : Things.threats(body, 16)) {
            var item = new JsonObject();
            item.addProperty("type", Registries.ENTITY_TYPE.getId(threat.getType()).toString());
            item.addProperty("distance", Math.round(Math.sqrt(threat.squaredDistanceTo(body)) * 10) / 10.0);
            item.add("at", Things.pos(threat.getBlockPos()));
            if (Things.targeting(threat, body)) item.addProperty("targeting", true);
            // Behind walls: it can neither see her nor shoot her (her hut, a dug-in hole).
            if (threat instanceof net.minecraft.entity.LivingEntity living && !living.canSee(body)) {
                item.addProperty("hidden", true);
                if (RearExit.separated(body, threat)) item.addProperty("closedDoor", true);
                if (threat.getType() == net.minecraft.entity.EntityType.ZOMBIE
                    && body.getBlockY() - threat.getBlockY() >= 2 && threat.squaredDistanceTo(body) >= 64
                    && threat != body.getAttacker() && (body.getRecentDamageSource() == null
                        || body.getRecentDamageSource().getAttacker() != threat)) {
                    var at = threat.getBlockPos();
                    if (!checkedRoom.contains(at)) checkedRoom = Things.sealedRoom(world, at, body.getBlockPos());
                    if (checkedRoom.contains(at)) {
                        sealedBelow.add(item);
                        continue;
                    }
                }
                if (Things.isCreeper(threat) && !item.has("targeting") && threat.isOnGround()
                    && Things.enclosedPit(world, threat.getBlockPos())) item.addProperty("confined", true);
                if (body.getHungerManager().getFoodLevel() <= 6 && body.getHealth() < 12
                    && Things.ledgeBelow(body, threat, body.navigator.feet())) item.addProperty("ledgeBelow", true);
                boolean belowGround = !item.has("targeting") && body.getBlockY() - threat.getBlockY() >= 3
                    && (threat instanceof net.minecraft.entity.mob.AbstractSkeletonEntity
                        || threat instanceof net.minecraft.entity.mob.ZombieEntity || threat instanceof net.minecraft.entity.mob.SpiderEntity);
                boolean layers = threat instanceof net.minecraft.entity.mob.PillagerEntity
                    && body.getBlockY() - threat.getBlockY() >= 7 && threat.squaredDistanceTo(body) >= 49
                    && threat.squaredDistanceTo(body) < 100 && threat != body.getAttacker()
                    && (body.getRecentDamageSource() == null || body.getRecentDamageSource().getAttacker() != threat)
                    && caveRoofs.computeIfAbsent(threat.getBlockPos(), pos -> Things.rockLayers(world, pos));
                if ((layers || belowGround || item.has("confined") || threat instanceof net.minecraft.entity.mob.PillagerEntity
                    && body.getBlockY() - threat.getBlockY() >= 6 && threat.squaredDistanceTo(body) >= 100)
                    && Things.terrainScreen(world, threat.getEyePos(), body.getBlockPos())) {
                    item.addProperty("terrainScreen", true);
                    if (layers) item.addProperty("rockLayers", true);
                    if (layers || belowGround && body.getBlockY() - threat.getBlockY() >= 6 && threat.squaredDistanceTo(body) < 144) {
                        var door = Things.screenedDoor(world, threat.getEyePos(), body.getBlockPos(), layers);
                        if (door != null) item.add("screenedDoor", Things.pos(door));
                    }
                }
            }
            threats.add(item);
        }
        json.add("threats", threats);
        if (!threats.isEmpty() && OwnerBlocks.inHome(body.getBlockPos())) {
            var doors = new JsonArray();
            var feet = body.navigator.feet();
            for (var at : BlockPos.iterate(feet.add(-3, 0, -3), feet.add(3, 0, 3))) {
                if (!world.isChunkLoaded(at) || !OwnerBlocks.inHome(at) || OwnerBlocks.isOwners(at) || OwnerBlocks.isOwners(at.up())) continue;
                var state = world.getBlockState(at);
                if (!state.isIn(net.minecraft.registry.tag.BlockTags.WOODEN_DOORS)
                    || state.get(net.minecraft.block.DoorBlock.HALF) != net.minecraft.block.enums.DoubleBlockHalf.LOWER) continue;
                var door = new JsonObject();
                door.add("at", Things.pos(at));
                door.addProperty("open", state.get(net.minecraft.block.DoorBlock.OPEN));
                door.addProperty("powered", state.get(net.minecraft.block.DoorBlock.POWERED));
                doors.add(door);
                if (doors.size() == 4) break;
            }
            json.add("hutDoors", doors);
        }
        if (!sealedBelow.isEmpty()) json.add("sealedBelow", sealedBelow);
        if (!threats.isEmpty() && body.isOnGround() && !json.get("sky").getAsBoolean()
            && Things.enclosedPit(world, body.navigator.feet())) json.addProperty("enclosedPit", true);
        return threats;
    }

    private static void observeWork(HerBody body, JsonObject json, boolean needsBed, JsonObject time, JsonArray threats) {
        var world = body.getWorld();
        Pen pen = Pen.of(body);
        json.addProperty("penCapacity", Pen.CAPACITY);
        if (pen != null) json.add("pen", pen.survey(world));
        json.add("sightings", sightings(body, needsBed && world.isDay() && !body.isSleeping() && !world.isRaining()));
        if (world.isDay() && !body.isSleeping() && HerLife.currentTaskId() == null
                && (body.hands.count(Hands::goodFood) < 3 || body.hands.count(net.minecraft.item.Items.WHEAT_SEEDS) < (pen == null ? 1 : 5)))
            json.add("forage", Forage.observe(body));
        if (needsBed) {
            var fibres = Hunt.fibres(body);
            json.add("fibres", fibres);
            if (HerLife.currentTaskId() == null && body.isOnGround() && !body.isSleeping() && world.isDay() && !world.isRaining()
                && time.get("timeOfDay").getAsInt() <= 3600 && threats.isEmpty() && body.getHealth() >= 18
                && !fibres.get("sheep").getAsBoolean() && !fibres.get("loose").getAsBoolean() && !fibres.has("web")
                && body.hands.count(Hands::goodFood) >= 3 && body.hands.count(s -> s.isIn(net.minecraft.registry.tag.ItemTags.LOGS)) < 3) {
                var tree = ChopTree.nearbyTrailTree(body);
                if (tree != null) json.add("trailTree", Things.pos(tree));
            }
        }
        if (HerLife.currentTaskId() != null) {
            var task = new JsonObject();
            task.addProperty("taskId", HerLife.currentTaskId());
            task.addProperty("skill", HerLife.currentSkill());
            JsonObject mine = HerLife.currentMine(body);
            if (mine != null) task.add("mine", mine);
            if (HerLife.covered(body)) task.addProperty("covered", true);
            if (HerLife.exiting(body)) task.addProperty("exiting", true);
            int changes = HerLife.constructionChanges();
            if (changes > 0) task.addProperty("changes", changes);
            json.add("task", task);
        }
    }

    private static final Set<EntityType<?>> SIGHTED_ANIMALS = Set.of(
        EntityType.SHEEP, EntityType.COW, EntityType.PIG, EntityType.CHICKEN, EntityType.RABBIT);

    private static JsonArray sightings(HerBody body, boolean lookForWool) {
        record Area(EntityType<?> type, int chunkX, int chunkZ) {}
        record Group(AnimalEntity nearest, double distanceSquared, int count) {}

        var groups = new HashMap<Area, Group>();
        var pen = Pen.of(body);
        // Beyond the normal survey she can remember a flock across an
        // open valley. This is only a bearing. The shorter range of
        // Hunt.fibres and the normal checks for gathering still apply.
        var nearby = body.getWorld().getEntitiesByClass(AnimalEntity.class, body.getBoundingBox().expand(lookForWool ? 96 : 64),
            animal -> SIGHTED_ANIMALS.contains(animal.getType())
                && (animal.squaredDistanceTo(body) <= 64 * 64
                    || lookForWool && animal instanceof net.minecraft.entity.passive.SheepEntity sheep && sheep.isShearable()
                        && animal.squaredDistanceTo(body) <= 96 * 96 && body.canSee(animal))
                && (pen == null || !pen.contains(animal)) && Hunt.wild(animal) && Hunt.grazing(body, animal));
        for (var animal : nearby) {
            var area = new Area(animal.getType(), animal.getChunkPos().x, animal.getChunkPos().z);
            var group = groups.get(area);
            double distance = animal.squaredDistanceTo(body);
            int count = group == null ? 1 : group.count() + 1;
            groups.put(area, group == null || distance < group.distanceSquared()
                ? new Group(animal, distance, count) : new Group(group.nearest(), group.distanceSquared(), count));
        }

        var entries = new JsonArray();
        groups.values().stream().sorted(Comparator.comparingDouble(Group::distanceSquared)).limit(12).forEach(group -> {
            var entry = new JsonObject();
            entry.addProperty("type", Registries.ENTITY_TYPE.getId(group.nearest().getType()).toString());
            entry.add("at", Things.pos(group.nearest().getBlockPos()));
            entry.addProperty("count", group.count());
            entries.add(entry);
        });
        return entries;
    }
}
