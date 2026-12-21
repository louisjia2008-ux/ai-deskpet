package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.serialization.Codec;
import com.mojang.serialization.codecs.RecordCodecBuilder;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Things;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import net.minecraft.block.FenceGateBlock;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.passive.AnimalEntity;
import net.minecraft.entity.passive.SheepEntity;
import net.minecraft.registry.Registries;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.world.PersistentState;
import net.minecraft.world.PersistentStateType;

/** Five across and six deep. Save the paid site, never a cached count of its animals. */
public record Pen(BlockPos gate, Direction inward) {
    public static final int CAPACITY = 10;
    static final List<EntityType<?>> KINDS = List.of(EntityType.SHEEP, EntityType.COW, EntityType.PIG, EntityType.CHICKEN);
    private static final Codec<Pen> CODEC = RecordCodecBuilder.create(instance -> instance.group(
        BlockPos.CODEC.fieldOf("gate").forGetter(Pen::gate),
        Direction.HORIZONTAL_QUARTER_TURNS_CODEC.fieldOf("inward").forGetter(Pen::inward)
    ).apply(instance, Pen::new));

    private static final class Sites extends PersistentState {
        private static final PersistentStateType<Sites> TYPE = new PersistentStateType<>("deskpet_animal_pens",
            () -> new Sites(Map.of()), Codec.unboundedMap(Codec.STRING, Pen.CODEC)
                .xmap(Sites::new, sites -> sites.byPlayer).fieldOf("sites").codec(), null);
        private final Map<String, Pen> byPlayer;
        private Sites(Map<String, Pen> saved) { byPlayer = new HashMap<>(saved); }
    }

    private static Sites sites(HerBody body) {
        return body.getWorld().getPersistentStateManager().getOrCreate(Sites.TYPE);
    }

    public static Pen of(HerBody body) {
        return sites(body).byPlayer.get(body.getUuidAsString());
    }

    void remember(HerBody body) {
        var sites = sites(body);
        sites.byPlayer.put(body.getUuidAsString(), this);
        sites.markDirty();
    }

    public BlockPos at(int across, int deep) {
        return gate.offset(inward, deep).offset(inward.rotateYClockwise(), across);
    }

    public boolean covers(BlockPos cell) {
        return new Box(at(-2, 0)).union(new Box(at(2, 5))).expand(0, 2, 0).contains(cell.toCenterPos());
    }

    /** Keep her own quarries and new fields off the floor, its dry shoulder and the walk through the gate. */
    static Predicate<BlockPos> outsideYard(HerBody body) {
        var pen = of(body);
        if (pen == null) return pos -> true;
        var ground = new Box(pen.at(-3, -1)).union(new Box(pen.at(3, 6))).expand(0, 3, 0);
        var entrance = new Box(pen.at(0, -3)).union(new Box(pen.at(0, -2))).expand(0, 3, 0);
        return pos -> !ground.contains(pos.getX(), pos.getY(), pos.getZ())
            && !entrance.contains(pos.getX(), pos.getY(), pos.getZ());
    }

    public List<BlockPos> fences() {
        var ring = new ArrayList<BlockPos>(17);
        for (int x = -2; x <= 2; x++) ring.add(at(x, 5));
        for (int side : new int[] { -1, 1 }) {
            for (int z = 4; z >= 0; z--) ring.add(at(2 * side, z));
            ring.add(at(side, 0));
        }
        return ring;
    }

    /** A small drop can fit against the rails in a cell a player cannot stand in. Reach it from beside them. */
    BlockPos pickupFrom(HerBody body, ItemEntity drop) {
        var cell = drop.getBlockPos().withY(gate.getY());
        var world = body.getWorld();
        if (!world.getBlockState(cell).isIn(BlockTags.WOODEN_FENCES)) return drop.getBlockPos();
        var here = body.navigator.feet();
        var landing = drop.getBlockPos();
        double best = Double.POSITIVE_INFINITY;
        for (var spot : BlockPos.iterate(cell.add(-1, 0, -1), cell.add(1, 0, 1))) {
            if (Math.abs(spot.getX() + 0.5 - drop.getX()) > 1.2 || Math.abs(spot.getZ() + 0.5 - drop.getZ()) > 1.2
                || covers(spot) != covers(here) || !Navigator.canStand(world, spot)
                || !world.getFluidState(spot).isEmpty() || spot.equals(gate)) continue;
            double distance = spot.getSquaredDistance(here);
            if (distance < best) {
                landing = spot.toImmutable();
                best = distance;
            }
        }
        return landing;
    }

    public boolean loaded(ServerWorld world) {
        return world.isRegionLoaded(gate.add(-6, -1, -6), gate.add(6, 2, 6));
    }

    public boolean hasGate(ServerWorld world) {
        var state = world.getBlockState(gate);
        return state.getBlock() instanceof FenceGateBlock && state.get(FenceGateBlock.FACING).getAxis() == inward.getAxis();
    }

    public boolean open(ServerWorld world) {
        return hasGate(world) && world.getBlockState(gate).get(FenceGateBlock.OPEN);
    }

    public boolean setOpen(HerBody body, boolean desired) {
        var world = body.getWorld();
        if (!hasGate(world) || OwnerBlocks.isOwners(gate) || world.getBlockState(gate).get(FenceGateBlock.POWERED)) return false;
        return open(world) == desired || body.hands.use(gate) && open(world) == desired;
    }

    public int missing(ServerWorld world) {
        int missing = 0;
        for (var cell : fences()) if (!world.getBlockState(cell).isIn(BlockTags.WOODEN_FENCES)) missing++;
        return missing;
    }

    public boolean intact(ServerWorld world) {
        if (!loaded(world) || !hasGate(world) || OwnerBlocks.nearPlacement(at(0, 2)) || missing(world) != 0) return false;
        for (int z = 0; z <= 5; z++) for (int x = -2; x <= 2; x++) {
            var soil = at(x, z).down();
            if (!world.getBlockState(soil).isSolidBlock(world, soil) || !world.getFluidState(soil.up()).isEmpty()) return false;
        }
        return true;
    }

    // Measure to the inner face of a closed rail (two sixteenths from its centre).
    // A chick can stand closer to it than a quarter block without crossing the gate.
    private Box interior() {
        return new Box(at(-1, 1)).union(new Box(at(1, 4))).expand(0.375, 1, 0.375);
    }

    public boolean contains(AnimalEntity animal) {
        return animal.getY() >= gate.getY() - 0.25 && animal.getY() < gate.getY() + 1.5 && interior().contains(animal.getPos());
    }

    public List<AnimalEntity> animals(ServerWorld world) {
        return world.getEntitiesByClass(AnimalEntity.class, interior(), animal -> animal.isAlive()
            && KINDS.contains(animal.getType()) && contains(animal));
    }

    static boolean ready(AnimalEntity animal) {
        return Hunt.wild(animal) && animal.getBreedingAge() == 0 && !animal.isInLove();
    }

    public JsonObject survey(ServerWorld world) {
        var json = new JsonObject();
        json.add("gate", Things.pos(gate));
        json.addProperty("inward", inward.asString());
        if (!loaded(world)) return json;
        json.addProperty("missing", missing(world));
        json.addProperty("gateMissing", !hasGate(world));
        json.addProperty("closed", intact(world) && !open(world));
        var herds = new JsonArray();
        var inside = animals(world);
        for (var kind : KINDS) {
            var group = new JsonObject();
            var herd = inside.stream().filter(animal -> animal.getType() == kind).toList();
            if (herd.isEmpty()) continue;
            group.addProperty("type", Registries.ENTITY_TYPE.getId(kind).toString());
            group.addProperty("young", herd.stream().filter(AnimalEntity::isBaby).count());
            group.addProperty("adults", herd.stream().filter(Hunt::wild).count());
            group.addProperty("ready", herd.stream().filter(Pen::ready).count());
            group.addProperty("wool", herd.stream().anyMatch(a -> a instanceof SheepEntity s && Hunt.wild(s) && s.isShearable()));
            herds.add(group);
        }
        json.add("herds", herds);
        return json;
    }
}
