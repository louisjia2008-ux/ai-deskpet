package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class WorldMapPointTest {
    private static JsonObject event(String type, String at) {
        return JsonParser.parseString("""
            {"id":"fiction-1","worldId":"fiction-world","type":"%s","at":"%s",
             "description":"主人放了一个村庄 <script>","dimension":"minecraft:overworld","position":{"x":12,"y":64,"z":-9}}
            """.formatted(type, at)).getAsJsonObject();
    }

    @Test void todayLocationsAndHistoricalBuildingsSurviveButOtherDaysAndWorldsDoNot() {
        var today = WorldMapPoint.fromEvent(event("chat", "2026-12-08T10:00:00+08:00"), "fiction-world", "2026-12-08");
        assertNotNull(today); assertEquals(WorldMapPoint.Kind.EVENT, today.kind());
        assertNull(WorldMapPoint.fromEvent(event("chat", "2026-12-07T10:00:00+08:00"), "fiction-world", "2026-12-08"));
        var building = WorldMapPoint.fromEvent(event("structure_generated", "2026-12-07T10:00:00+08:00"), "fiction-world", "2026-12-08");
        assertNotNull(building); assertEquals(WorldMapPoint.Kind.BUILDING, building.kind());
        assertNull(WorldMapPoint.fromEvent(event("structure_generated", "2026-12-08T10:00:00+08:00"), "other-world", "2026-12-08"));
        assertEquals("主人放了一个村庄 &lt;script&gt;", building.safeLabel());
    }

    @Test void locationsRejectNonFiniteAndInvalidDimensions() {
        var source = event("chat", "2026-12-08T10:00:00+08:00");
        source.addProperty("dimension", "<script>");
        assertNull(WorldMapPoint.fromEvent(source, "fiction-world", "2026-12-08"));
        source.addProperty("dimension", "minecraft:overworld");
        source.getAsJsonObject("position").addProperty("x", "NaN");
        assertNull(WorldMapPoint.fromEvent(source, "fiction-world", "2026-12-08"));
    }
}
