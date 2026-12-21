package dev.deskpet.minecraft.gametest;

import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeMap;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.SharedConstants;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.SpawnGroup;
import net.minecraft.entity.SpawnReason;
import net.minecraft.entity.attribute.DefaultAttributeRegistry;
import net.minecraft.entity.attribute.EntityAttribute;
import net.minecraft.entity.attribute.EntityAttributes;
import net.minecraft.entity.mob.CreeperEntity;
import net.minecraft.entity.mob.MobEntity;
import net.minecraft.registry.Registries;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.registry.entry.RegistryEntry;
import net.minecraft.test.TestContext;
import net.minecraft.world.biome.Biome;

/** Dev-only export. No world scanning, spawn randomization, command or live-server I/O. */
public final class MechanicsTests {
    @GameTest(structure = "deskpet-gametest:arena", skyAccess = true, environment = "deskpet-gametest:mechanics")
    public void exportMechanics(TestContext context) throws IOException, ReflectiveOperationException {
        var mobs = new TreeMap<String, JsonObject>();
        for (var type : Registries.ENTITY_TYPE) {
            if (!DefaultAttributeRegistry.hasDefinitionFor(type)) continue;
            if (type.create(context.getWorld(), SpawnReason.COMMAND) instanceof MobEntity mob) {
                mobs.put(EntityType.getId(type).toString(), facts(context, mob));
            } else if (type.getSpawnGroup() == SpawnGroup.MONSTER) {
                throw context.createError("Missing monster " + type);
            }
        }
        var biomes = new TreeMap<String, JsonObject>();
        var registry = context.getWorld().getRegistryManager().getOrThrow(RegistryKeys.BIOME);
        for (var entry : registry.getEntrySet()) {
            var id = entry.getKey().getValue().toString();
            biomes.put(id, spawnTable(id, entry.getValue()));
        }
        verify(context, mobs);
        // One record per line. Stable registry order, no environment-dependent paths, dates or formatting.
        var lines = new ArrayList<String>();
        var version = SharedConstants.getGameVersion().name();
        // Item variants are part of the planner's craft key. Keep them distinct without accepting free text.
        var items = Registries.ITEM.getIds().stream().filter(id -> id.getNamespace().equals("minecraft"))
            .map(Object::toString).sorted().toList();
        lines.add("{\"gameVersion\":\"" + version + "\",\"sources\":{\"gameVersion\":\"registry\","
            + "\"items\":\"registry\",\"entities\":\"registry\",\"biomes\":\"registry\"},");
        lines.add("\"items\":" + new GsonBuilder().create().toJson(items) + ",\"entities\":[");
        lines.add(rows(mobs));
        lines.add("],\"biomes\":[");
        lines.add(rows(biomes));
        lines.add("]}");
        Files.writeString(Path.of("mechanics.json"), String.join("\n", lines) + "\n");
        context.complete();
    }

    private String rows(TreeMap<String, JsonObject> records) {
        var json = new GsonBuilder().serializeNulls().create();
        return String.join(",\n", records.values().stream().map(json::toJson).toList());
    }

    private JsonObject facts(TestContext c, MobEntity mob) throws ReflectiveOperationException {
        var type = mob.getType();
        var f = new Facts();
        f.add("id", EntityType.getId(type).toString(), "registry");
        f.add("group", type.getSpawnGroup().asString(), "registry");
        f.add("width", type.getDimensions().width(), "registry");
        f.add("height", type.getDimensions().height(), "registry");
        f.add("maxHealth", attribute(mob, EntityAttributes.MAX_HEALTH), "attribute");
        f.add("movementSpeed", attribute(mob, EntityAttributes.MOVEMENT_SPEED), "attribute");
        f.add("followRange", attribute(mob, EntityAttributes.FOLLOW_RANGE), "attribute");
        f.add("attackDamage", attribute(mob, EntityAttributes.ATTACK_DAMAGE), "attribute");
        f.add("burnsInDaylight", GoalParameters.sunburn(mob), "goal");
        if (mob instanceof CreeperEntity) {
            f.add("fuseTicks", GoalParameters.number(mob, "fuseTime"), "goal");
            f.add("explosionRadius", GoalParameters.number(mob, "explosionRadius"), "goal");
        }
        GoalParameters.ranged(c, mob, f);
        f.add("ranged", f.data.has("range"), "goal");
        return f.result();
    }

    @SuppressWarnings("unchecked") // Only called after constructing a MobEntity of this type.
    private Number attribute(MobEntity mob, RegistryEntry<EntityAttribute> key) {
        var attributes = DefaultAttributeRegistry.get((EntityType<? extends MobEntity>) mob.getType());
        if (!attributes.has(key)) return null; // An absent attribute is not zero damage.
        double value = attributes.getBaseValue(key);
        if (value == (double) (float) value) return (float) value;
        return value;
    }

    private JsonObject spawnTable(String id, Biome biome) {
        var table = new JsonObject();
        for (var group : SpawnGroup.values()) {
            var list = new JsonArray();
            for (var weighted : biome.getSpawnSettings().getSpawnEntries(group).getEntries()) {
                var spawn = weighted.value();
                var row = new JsonObject();
                row.addProperty("id", EntityType.getId(spawn.type()).toString());
                row.addProperty("weight", weighted.weight());
                row.addProperty("min", spawn.minGroupSize());
                row.addProperty("max", spawn.maxGroupSize());
                list.add(row);
            }
            if (!list.isEmpty()) table.add(group.asString(), list);
        }
        var f = new Facts();
        f.add("id", id, "registry");
        f.data.add("spawns", table);
        for (String key : List.of("spawns", "group", "weight", "min", "max"))
            f.sources.addProperty(key, "registry");
        return f.result();
    }

    static final class Facts {
        private final JsonObject data = new JsonObject();
        private final JsonObject sources = new JsonObject();

        void add(String key, Object value, String source) {
            if (value instanceof Boolean b) data.addProperty(key, b);
            else if (value instanceof String s) data.addProperty(key, s);
            else data.addProperty(key, (Number) value);
            sources.addProperty(key, source);
        }

        void attack(String kind, double range, int min, int max, String source) {
            add("attack", kind, "goal");
            add("range", range, source);
            add("intervalTicks", min, source);
            add("maxIntervalTicks", max, source);
        }

        JsonObject result() {
            data.add("sources", sources);
            return data;
        }
    }

    private void verify(TestContext c, TreeMap<String, JsonObject> mobs) {
        var keys = List.of(EntityType.SKELETON, EntityType.CREEPER, EntityType.ZOMBIE, EntityType.SPIDER, EntityType.ENDERMAN);
        for (var type : keys) {
            var instance = type.create(c.getWorld(), SpawnReason.COMMAND);
            var row = mobs.get(EntityType.getId(type).toString());
            if (instance == null || instance.getMaxHealth() != row.get("maxHealth").getAsFloat()
                || instance.getWidth() != row.get("width").getAsFloat() || instance.getHeight() != row.get("height").getAsFloat()
                || instance.getAttributeBaseValue(EntityAttributes.FOLLOW_RANGE) != row.get("followRange").getAsDouble()
                || (float) instance.getAttributeBaseValue(EntityAttributes.MOVEMENT_SPEED) != row.get("movementSpeed").getAsFloat()
                || instance.getAttributeBaseValue(EntityAttributes.ATTACK_DAMAGE) != row.get("attackDamage").getAsDouble())
                throw c.createError("Attribute or dimension mismatch for " + type);
        }
    }
}
