package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;

/** Data-only map projection, shared by live state and append-only events. */
public record WorldMapPoint(String key, String dimension, double x, double z, String label, Kind kind) {
    public enum Kind { HER, HOME, BUILDING, EVENT }

    public static WorldMapPoint fromPosition(String key, JsonObject object, String label, Kind kind) {
        if (object == null || !object.has("dimension") || !object.has("position") || !object.get("position").isJsonObject()) return null;
        var position = object.getAsJsonObject("position");
        try {
            double x = position.get("x").getAsDouble(), z = position.get("z").getAsDouble();
            String dimension = object.get("dimension").getAsString();
            if (!Double.isFinite(x) || !Double.isFinite(z) || Math.abs(x) > 30_000_000 || Math.abs(z) > 30_000_000
                || !dimension.matches("[a-z0-9_.-]+:[a-z0-9_./-]+")) return null;
            return new WorldMapPoint(key, dimension, x, z, label, kind);
        } catch (RuntimeException invalid) { return null; }
    }

    public static WorldMapPoint fromEvent(JsonObject event, String worldId, String today) {
        try {
            if (!event.has("worldId") || !worldId.equals(event.get("worldId").getAsString())) return null;
            String type = event.get("type").getAsString(), at = event.get("at").getAsString();
            boolean building = "structure_generated".equals(type);
            if (!building && !at.startsWith(today + "T")) return null;
            String label = event.get("description").getAsString();
            String id = event.get("id").getAsString();
            return fromPosition(id, event, label, building ? Kind.BUILDING : Kind.EVENT);
        } catch (RuntimeException invalid) { return null; }
    }

    /** squaremap tooltips accept HTML, while descriptions are plain local text. */
    public String safeLabel() {
        return label.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\"", "&quot;").replace("'", "&#39;");
    }
}
