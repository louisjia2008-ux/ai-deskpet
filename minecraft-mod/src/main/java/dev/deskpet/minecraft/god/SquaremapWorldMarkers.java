package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.awt.Color;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.WorldSavePath;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import xyz.jpenilla.squaremap.api.Key;
import xyz.jpenilla.squaremap.api.Point;
import xyz.jpenilla.squaremap.api.SimpleLayerProvider;
import xyz.jpenilla.squaremap.api.SquaremapProvider;
import xyz.jpenilla.squaremap.api.marker.Marker;
import xyz.jpenilla.squaremap.api.marker.MarkerOptions;

/** Optional squaremap integration. Call only after checking that squaremap is loaded. */
public final class SquaremapWorldMarkers {
    private static final Logger LOG = LoggerFactory.getLogger("deskpet-map");
    private static final Key LAYER = Key.of("deskpet-world");
    private static MinecraftServer activeServer;
    private static SquaremapWorldMarkers active;
    private final Path directory;
    private final Map<Path, Long> offsets = new HashMap<>();
    private final Map<String, WorldMapPoint> buildings = new LinkedHashMap<>();
    private final Map<String, WorldMapPoint> events = new LinkedHashMap<>();
    private String today = "";
    private String worldId = "";
    private String savedHome = "";
    private CompletableFuture<List<WorldMapPoint>> pending;

    private SquaremapWorldMarkers(Path worldDirectory) { directory = worldDirectory.resolve("deskpet"); }

    public static void tick(MinecraftServer server) {
        if (activeServer != server) {
            activeServer = server;
            active = new SquaremapWorldMarkers(server.getSavePath(WorldSavePath.ROOT));
        }
        // GodWorldService calls this after its once-per-second state publication.
        // Do not add a second tick-phase check: the caller's counter need not
        // have the same phase as MinecraftServer.getTicks().
        active.update();
    }

    private void update() {
        if (pending != null) {
            if (!pending.isDone()) return;
            try { publish(pending.join()); }
            catch (RuntimeException error) { LOG.warn("Could not update the local world map markers", error); }
            pending = null;
        }
        // Disk reads and historical event scanning never run on Minecraft's tick thread.
        pending = CompletableFuture.supplyAsync(() -> {
            try { return readPoints(); }
            catch (IOException | RuntimeException error) {
                LOG.warn("Could not read local world map locations", error);
                return List.of();
            }
        });
    }

    private List<WorldMapPoint> readPoints() throws IOException {
        Path stateFile = directory.resolve("world-state.json");
        if (!Files.isRegularFile(stateFile)) return List.of();
        JsonObject state = JsonParser.parseString(Files.readString(stateFile)).getAsJsonObject();
        String nextWorldId = state.get("worldId").getAsString();
        String date = LocalDate.now().toString();
        if (!date.equals(today) || !nextWorldId.equals(worldId)) {
            events.clear(); offsets.clear();
            if (!nextWorldId.equals(worldId)) buildings.clear();
            today = date; worldId = nextWorldId;
        }
        var result = new ArrayList<WorldMapPoint>();
        if (state.has("herOnline") && state.get("herOnline").getAsBoolean()) {
            var her = WorldMapPoint.fromPosition("her", state, "她现在在这里", WorldMapPoint.Kind.HER);
            if (her != null) result.add(her);
        }
        var home = readHome(state);
        if (home != null) result.add(home);
        Path eventDirectory = directory.resolve("events");
        if (Files.isDirectory(eventDirectory)) {
            try (var paths = Files.list(eventDirectory)) {
                for (Path file : paths.filter(path -> path.getFileName().toString().matches("\\d{4}-\\d{2}-\\d{2}\\.jsonl")).sorted().toList()) {
                    readEvents(file);
                }
            }
        }
        result.addAll(buildings.values()); result.addAll(events.values());
        return List.copyOf(result);
    }

    private WorldMapPoint readHome(JsonObject state) throws IOException {
        Path cache = directory.resolve("map-home.json");
        if (state.has("home") && state.get("home").isJsonObject()) {
            var source = state.getAsJsonObject("home");
            var point = WorldMapPoint.fromPosition("home", source, "她的家", WorldMapPoint.Kind.HOME);
            if (point != null) {
                var stored = new JsonObject(); stored.addProperty("worldId", worldId); stored.add("home", source.deepCopy());
                String json = stored + "\n";
                if (!json.equals(savedHome)) {
                    Path stage = directory.resolve("map-home.json.next");
                    Files.writeString(stage, json);
                    Files.move(stage, cache, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
                    savedHome = json;
                }
                return point;
            }
        }
        // Respawn data is unavailable while she is offline. Keep the last known
        // home across a restart, but never reuse another world's location.
        if (Files.isRegularFile(cache)) {
            try {
                var saved = JsonParser.parseString(Files.readString(cache)).getAsJsonObject();
                if (worldId.equals(saved.get("worldId").getAsString())) {
                    return WorldMapPoint.fromPosition("home", saved.getAsJsonObject("home"), "她的家", WorldMapPoint.Kind.HOME);
                }
            } catch (RuntimeException malformed) { /* A damaged derived cache is not a home location. */ }
        }
        return null;
    }

    private void readEvents(Path path) throws IOException {
        try (var input = new RandomAccessFile(path.toFile(), "r")) {
            long offset = offsets.getOrDefault(path, 0L);
            if (offset > input.length()) offset = 0;
            input.seek(offset);
            // Read at most 1 MiB per update per file. An unfinished final line is
            // retried after the writer appends its newline, preserving UTF-8 text.
            long end = Math.min(input.length(), offset + 1_048_576);
            while (input.getFilePointer() < end) {
                long start = input.getFilePointer();
                String line = input.readLine();
                if (line == null) break;
                if (input.getFilePointer() == input.length()) {
                    input.seek(input.length() - 1);
                    if (input.read() != '\n') { input.seek(start); break; }
                }
                try {
                    String utf8 = new String(line.getBytes(StandardCharsets.ISO_8859_1), StandardCharsets.UTF_8);
                    var point = WorldMapPoint.fromEvent(JsonParser.parseString(utf8).getAsJsonObject(), worldId, today);
                    if (point != null) {
                        if (point.kind() == WorldMapPoint.Kind.BUILDING) buildings.put(point.key(), point);
                        else events.put(point.key(), point);
                    }
                } catch (RuntimeException invalid) { /* Skip a malformed local line without losing later locations. */ }
            }
            offsets.put(path, input.getFilePointer());
        }
    }

    private static void publish(List<WorldMapPoint> points) {
        var api = SquaremapProvider.get();
        for (var world : api.mapWorlds()) {
            for (var kind : WorldMapPoint.Kind.values()) {
                var key = kind == WorldMapPoint.Kind.HER ? LAYER : Key.of("deskpet-world-" + kind.name().toLowerCase(Locale.ROOT));
                String label = switch (kind) {
                    case HER -> "她的位置"; case HOME -> "她的家";
                    case BUILDING -> "主人放的建筑"; case EVENT -> "今天的故事";
                };
                var registry = world.layerRegistry();
                // SimpleLayerProvider uses an unordered map, so insertion order
                // cannot keep her visible. Separate panes provide real z-order.
                if (!registry.hasEntry(key)) registry.register(key, SimpleLayerProvider.builder(label)
                    .layerPriority(10 + kind.ordinal()).zIndex(40 - kind.ordinal()).build());
                var layer = (SimpleLayerProvider) registry.get(key);
                layer.clearMarkers();
                int sequence = 0;
                for (var point : points) {
                    if (point.kind() != kind || !world.identifier().asString().equals(point.dimension())) continue;
                    Color color = switch (kind) {
                        case HER -> new Color(174, 100, 220);
                        case HOME -> new Color(64, 160, 104);
                        case BUILDING -> new Color(205, 146, 49);
                        case EVENT -> new Color(79, 137, 196);
                    };
                    double radius = kind == WorldMapPoint.Kind.HER ? 5 : 8;
                    var marker = Marker.circle(Point.of(point.x(), point.z()), radius)
                        .markerOptions(MarkerOptions.builder().strokeColor(color).fillColor(color)
                            .fillOpacity(0.75).hoverTooltip(point.safeLabel()).clickTooltip(point.safeLabel()));
                    layer.addMarker(Key.of("deskpet-" + sequence++), marker);
                }
            }
        }
    }
}
