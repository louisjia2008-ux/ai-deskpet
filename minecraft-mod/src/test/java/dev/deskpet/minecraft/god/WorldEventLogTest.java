package dev.deskpet.minecraft.god;

import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;
class WorldEventLogTest {
    @TempDir Path directory;
    private static final UUID WORLD = UUID.fromString("00000000-0000-0000-0000-000000000001");
    private com.google.gson.JsonObject event(String at, long ticks, String type) {
        return WorldEventLog.event(WORLD, OffsetDateTime.parse(at), ticks, "minecraft:overworld", 10, 64, 20, type, "her", "编造的事件");
    }
    @Test void schemaContainsLocalTimeAndBothGameClocks() {
        var row = event("2026-12-08T15:20:30+08:00", 31 * 24000 + 1234, "craft");
        assertEquals(1, row.get("version").getAsInt()); assertEquals(WORLD.toString(), row.get("worldId").getAsString());
        assertEquals(32, row.get("gameDay").getAsInt()); assertEquals(1234, row.get("gameTime").getAsInt());
        assertEquals("2026-12-08T15:20:30+08:00", row.get("at").getAsString());
        assertEquals(64, row.getAsJsonObject("position").get("y").getAsDouble()); assertDoesNotThrow(() -> UUID.fromString(row.get("id").getAsString()));
    }
    @Test void anExactMinuteStillIncludesSecondsForTheDesktopParser() {
        assertEquals("2026-12-08T15:20:00+08:00", event("2026-12-08T15:20:00+08:00", 0, "craft").get("at").getAsString());
    }
    @Test void blocksAreAggregatedByRealMinuteAndNeverRewritten() throws Exception {
        var log = new WorldEventLog(directory);
        log.record(event("2026-12-08T15:20:01+08:00", 1, "block_break"), true);
        log.record(event("2026-12-08T15:20:40+08:00", 2, "block_break"), true);
        log.record(event("2026-12-08T15:20:41+08:00", 3, "block_place"), true);
        log.flush(OffsetDateTime.parse("2026-12-08T15:21:00+08:00"), false);
        var file = directory.resolve("2026-12-08.jsonl"); var before = Files.readString(file);
        assertEquals(2, before.lines().count()); assertEquals(2, JsonParser.parseString(before.lines().findFirst().orElseThrow()).getAsJsonObject().get("count").getAsInt());
        log.record(event("2026-12-08T15:21:03+08:00", 4, "death"), false); assertTrue(Files.readString(file).startsWith(before));
    }
    @Test void injurySourcesAndMidnightRemainSeparate() throws Exception {
        var log = new WorldEventLog(directory);
        var first = event("2026-12-08T23:59:58+08:00", 1, "damage"); first.addProperty("source", "fall");
        var second = event("2026-12-08T23:59:59+08:00", 2, "damage"); second.addProperty("source", "zombie");
        log.record(first, true); log.record(second, true);
        log.record(event("2026-12-09T00:00:01+08:00", 3, "block_break"), true);
        log.flush(OffsetDateTime.parse("2026-12-09T00:00:02+08:00"), true);
        assertEquals(2, Files.readAllLines(directory.resolve("2026-12-08.jsonl")).size());
        assertEquals(1, Files.readAllLines(directory.resolve("2026-12-09.jsonl")).size());
    }
}
