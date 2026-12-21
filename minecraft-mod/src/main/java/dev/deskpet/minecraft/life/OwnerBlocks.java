package dev.deskpet.minecraft.life;

import dev.deskpet.minecraft.DeskPetMod;
import it.unimi.dsi.fastutil.longs.Long2ObjectOpenHashMap;
import it.unimi.dsi.fastutil.longs.LongOpenHashSet;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.WorldSavePath;
import net.minecraft.util.math.BlockPos;

/**
 * Blocks the owner placed by hand: she never breaks them, whatever a skill asks for. Also the huts she built:
 * walls, roof, floor and the ground under it, which only building the hut itself may dig into.
 */
public final class OwnerBlocks {
    private static final int LIMIT = 500_000;
    private static final int HOMES = 8;
    // Eight-block cubes let hunts and observations check only nearby recorded placements.
    private static final Long2ObjectOpenHashMap<LongOpenHashSet> PLACED = new Long2ObjectOpenHashMap<>();
    private static int placedCount;
    private static final java.util.List<net.minecraft.util.math.BlockBox> HOMES_BUILT = new java.util.ArrayList<>();
    // Only a confirmed, paid placement can add an entry. A nearby village
    // composter, or a player replacement at the same position, is never hers.
    private static final java.util.List<BlockPos> GARDEN_BINS = new java.util.ArrayList<>();
    private static Path file;
    private static Path homesFile;
    private static boolean dirty;

    private OwnerBlocks() {}

    public static void load(MinecraftServer server) {
        PLACED.clear();
        placedCount = 0;
        HOMES_BUILT.clear();
        GARDEN_BINS.clear();
        dirty = false;
        file = server.getSavePath(WorldSavePath.ROOT).resolve("deskpet/owner-blocks.bin");
        homesFile = file.resolveSibling("her-homes.bin");
        if (Files.isRegularFile(homesFile)) {
            try (var in = new DataInputStream(Files.newInputStream(homesFile))) {
                int count = Math.min(in.readInt(), HOMES);
                for (int i = 0; i < count; i++)
                    HOMES_BUILT.add(new net.minecraft.util.math.BlockBox(in.readInt(), in.readInt(), in.readInt(), in.readInt(), in.readInt(), in.readInt()));
                // Old saves end after the last house. An incomplete extension grants no access.
                if (in.available() >= Integer.BYTES) {
                    int bins = in.readInt();
                    if (bins >= 0 && bins <= HOMES && in.available() == bins * Long.BYTES)
                        for (int i = 0; i < bins; i++) GARDEN_BINS.add(BlockPos.fromLong(in.readLong()));
                }
            } catch (IOException failure) {
                GARDEN_BINS.clear();
                DeskPetMod.LOGGER.warn("Could not read where her huts are", failure);
            }
        }
        if (!Files.isRegularFile(file)) return;
        try (var in = new DataInputStream(Files.newInputStream(file))) {
            int count = Math.min(in.readInt(), LIMIT);
            for (int i = 0; i < count; i++) addPlacement(BlockPos.fromLong(in.readLong()));
        } catch (IOException failure) {
            DeskPetMod.LOGGER.warn("Could not read the owner's placed blocks; she will treat nothing as owner-built until they place again", failure);
        }
    }

    private static long cube(BlockPos pos) {
        return BlockPos.asLong(pos.getX() >> 3, pos.getY() >> 3, pos.getZ() >> 3);
    }

    private static boolean addPlacement(BlockPos pos) {
        if (!PLACED.computeIfAbsent(cube(pos), key -> new LongOpenHashSet(1)).add(pos.asLong())) return false;
        placedCount++;
        return true;
    }

    public static void placed(BlockPos pos) {
        if (GARDEN_BINS.remove(pos)) dirty = true;
        if (placedCount < LIMIT && addPlacement(pos)) dirty = true;
    }

    public static void removed(BlockPos pos) {
        if (GARDEN_BINS.remove(pos)) dirty = true;
        long key = cube(pos);
        var placements = PLACED.get(key);
        if (placements == null || !placements.remove(pos.asLong())) return;
        if (placements.isEmpty()) PLACED.remove(key);
        placedCount--;
        dirty = true;
    }

    public static void installedGardenBin(BlockPos pos) {
        if (isOwners(pos) || GARDEN_BINS.contains(pos)) return;
        GARDEN_BINS.add(pos.toImmutable());
        if (GARDEN_BINS.size() > HOMES) GARDEN_BINS.remove(0);
        dirty = true;
    }

    public static java.util.List<BlockPos> gardenBins() {
        return java.util.List.copyOf(GARDEN_BINS);
    }

    public static boolean isOwners(BlockPos pos) {
        var placements = PLACED.get(cube(pos));
        return placements != null && placements.contains(pos.asLong());
    }

    /** A hand-placed block within three sideways and one below to two above a pen or plot. */
    public static boolean nearPlacement(BlockPos centre) {
        if (PLACED.isEmpty()) return false;
        int x = centre.getX(), y = centre.getY(), z = centre.getZ();
        for (int cx = (x - 3) >> 3; cx <= (x + 3) >> 3; cx++) {
            for (int cy = (y - 1) >> 3; cy <= (y + 2) >> 3; cy++) {
                for (int cz = (z - 3) >> 3; cz <= (z + 3) >> 3; cz++) {
                    var placements = PLACED.get(BlockPos.asLong(cx, cy, cz));
                    if (placements == null) continue;
                    for (var it = placements.iterator(); it.hasNext();) {
                        long pos = it.nextLong();
                        int dy = BlockPos.unpackLongY(pos) - y;
                        if (dy >= -1 && dy <= 2 && Math.abs(BlockPos.unpackLongX(pos) - x) <= 3
                            && Math.abs(BlockPos.unpackLongZ(pos) - z) <= 3) return true;
                    }
                }
            }
        }
        return false;
    }

    /** Both corners must belong to the same home. Repairs of the original hut keep its additions. */
    public static boolean coversHome(BlockPos a, BlockPos b) {
        for (var box : HOMES_BUILT) if (box.contains(a) && box.contains(b)) return true;
        return false;
    }

    /** A hut she finished, corner to corner. The newest few are kept. */
    public static void builtHome(BlockPos a, BlockPos b) {
        if (coversHome(a, b)) return;
        var box = net.minecraft.util.math.BlockBox.create(a, b);
        HOMES_BUILT.removeIf(old -> old.intersects(box));
        HOMES_BUILT.add(box);
        while (HOMES_BUILT.size() > HOMES) HOMES_BUILT.remove(0);
        dirty = true;
    }

    /** Part of a hut she built: not to be dug for stone, a hiding hole or a way out. */
    public static boolean inHome(BlockPos pos) {
        for (var box : HOMES_BUILT) if (box.contains(pos)) return true;
        return false;
    }

    /** Keep mining away from the whole foundation, including the ground below the saved hut box. */
    public static boolean nearHome(BlockPos pos, int margin) {
        for (var box : HOMES_BUILT) {
            if (pos.getX() >= box.getMinX() - margin && pos.getX() <= box.getMaxX() + margin
                && pos.getZ() >= box.getMinZ() - margin && pos.getZ() <= box.getMaxZ() + margin) return true;
        }
        return false;
    }

    /** Never broken: the owner's blocks and her own home. */
    public static boolean isKept(BlockPos pos) {
        return isOwners(pos) || inHome(pos);
    }

    public static void save() {
        if (!dirty || file == null) return;
        try {
            Files.createDirectories(file.getParent());
            Path next = file.resolveSibling("owner-blocks.bin.next");
            try (var out = new DataOutputStream(Files.newOutputStream(next))) {
                out.writeInt(placedCount);
                for (var placements : PLACED.values())
                    for (long value : placements) out.writeLong(value);
            }
            Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            Path nextHomes = homesFile.resolveSibling("her-homes.bin.next");
            try (var out = new DataOutputStream(Files.newOutputStream(nextHomes))) {
                out.writeInt(HOMES_BUILT.size());
                for (var box : HOMES_BUILT) { out.writeInt(box.getMinX()); out.writeInt(box.getMinY()); out.writeInt(box.getMinZ());
                    out.writeInt(box.getMaxX()); out.writeInt(box.getMaxY()); out.writeInt(box.getMaxZ()); }
                if (!GARDEN_BINS.isEmpty()) {
                    out.writeInt(GARDEN_BINS.size());
                    for (var pos : GARDEN_BINS) out.writeLong(pos.asLong());
                }
            }
            Files.move(nextHomes, homesFile, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            dirty = false;
        } catch (IOException failure) {
            DeskPetMod.LOGGER.warn("Could not save the owner's placed blocks", failure);
        }
    }
}
