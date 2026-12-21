package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/** Local, append-only event journal. Aggregates keep their original minute and location. */
public final class WorldEventLog {
    private final Path directory;
    private final Map<String, JsonObject> aggregates = new LinkedHashMap<>();
    public WorldEventLog(Path directory) { this.directory = directory; }

    public static JsonObject event(UUID worldId, OffsetDateTime at, long ticks, String dimension,
            double x, double y, double z, String type, String actor, String description) {
        var result = new JsonObject();
        result.addProperty("version", 1); result.addProperty("id", UUID.randomUUID().toString());
        result.addProperty("worldId", worldId.toString());
        result.addProperty("at", at.format(java.time.format.DateTimeFormatter.ISO_OFFSET_DATE_TIME));
        result.addProperty("gameDay", Math.floorDiv(ticks, 24000) + 1);
        result.addProperty("gameTime", Math.floorMod(ticks, 24000)); result.addProperty("dimension", dimension);
        var position = new JsonObject(); position.addProperty("x", x); position.addProperty("y", y); position.addProperty("z", z);
        result.add("position", position); result.addProperty("type", type); result.addProperty("actor", actor);
        result.addProperty("description", description); return result;
    }

    public void record(JsonObject event, boolean aggregate) throws IOException {
        if (!aggregate) { append(event); return; }
        String key = event.get("at").getAsString().substring(0, 16) + ":" + event.get("type").getAsString()
            + ":" + event.get("dimension").getAsString() + ":" + (event.has("source") ? event.get("source").getAsString() : "");
        var existing = aggregates.get(key);
        if (existing == null) {
            var copy = event.deepCopy(); copy.addProperty("count", 1); aggregates.put(key, copy);
        } else existing.addProperty("count", existing.get("count").getAsInt() + 1);
    }

    public void flush(OffsetDateTime now, boolean all) throws IOException {
        String minute = now.toString().substring(0, 16);
        var iterator = aggregates.entrySet().iterator();
        while (iterator.hasNext()) {
            var entry = iterator.next();
            if (all || !entry.getKey().startsWith(minute + ":")) { append(entry.getValue()); iterator.remove(); }
        }
    }

    private void append(JsonObject event) throws IOException {
        Files.createDirectories(directory);
        String date = OffsetDateTime.parse(event.get("at").getAsString()).toLocalDate().toString();
        Files.writeString(directory.resolve(date + ".jsonl"), event + "\n", StandardCharsets.UTF_8,
            StandardOpenOption.CREATE, StandardOpenOption.APPEND);
    }
    public void checkWritable(OffsetDateTime now) throws IOException {
        Files.createDirectories(directory);
        try (var channel = java.nio.channels.FileChannel.open(directory.resolve(now.toLocalDate() + ".jsonl"),
                StandardOpenOption.CREATE, StandardOpenOption.APPEND)) { channel.force(true); }
    }
}
