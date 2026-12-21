package dev.deskpet.minecraft.god;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashMap;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.world.World;

/** Per-world, per-dimension atlas. On disk each 128-square region is row-major:
 * material | visited bit, signed big-endian elevation. The desktop reads committed regions only. */
public final class ExplorationAtlas {
    private static final int SIZE = 128, BYTES = 3 * SIZE * SIZE;
    private final Path root;
    private final LinkedHashMap<Path, Region> cache = new LinkedHashMap<>(16, .75f, true);
    private BlockPos last;
    private String dimension;
    private long lastSample, lastFlush;
    private final java.util.Map<Path, BlockPos> anchors = new java.util.HashMap<>();
    private static final class Region {
        private final byte[] data;
        private boolean dirty;
        Region(byte[] data) { this.data = data; }
    }

    public ExplorationAtlas(Path root) { this.root = root; }

    private Region region(Path path) throws IOException {
        var region = cache.get(path);
        if (region != null) return region;
        if (cache.size() >= 24) {
            var first = cache.entrySet().iterator().next();
            save(first.getKey(), first.getValue());
            cache.remove(first.getKey());
        }
        byte[] bytes = Files.isRegularFile(path) && Files.size(path) == BYTES ? Files.readAllBytes(path) : new byte[BYTES];
        region = new Region(bytes.length == BYTES ? bytes : new byte[BYTES]);
        cache.put(path, region);
        return region;
    }

    public void visit(ServerWorld world, BlockPos here, long tick) throws IOException {
        String dim = world.getRegistryKey().getValue().toString();
        if (!dim.equals("minecraft:overworld") && !dim.equals("minecraft:the_nether") && !dim.equals("minecraft:the_end")) return;
        boolean changed = !dim.equals(dimension);
        boolean scan = changed || last == null || last.getSquaredDistance(here) >= 16 || tick - lastSample >= 100;
        Path folder = root.resolve(dim.substring(10));
        int radius = scan ? 24 : 0;
        var cursor = new BlockPos.Mutable();
        // In the Nether the top of the world is bedrock. Only record the visible walkable layer.
        boolean nether = world.getRegistryKey() == World.NETHER;
        if (nether && !scan && last.equals(here)) {
            if (tick - lastFlush >= 100) { flush(); lastFlush = tick; }
            return;
        }
        int[] slice = nether ? WorldSurface.interior(world, here) : null;
        for (int rz = (here.getZ() - radius) >> 7; rz <= (here.getZ() + radius) >> 7; rz++) {
            for (int rx = (here.getX() - radius) >> 7; rx <= (here.getX() + radius) >> 7; rx++) {
                var r = region(folder.resolve(rx + "_" + rz + ".bin"));
                for (int z = Math.max(rz*SIZE, here.getZ()-radius); z <= Math.min(rz*SIZE+127, here.getZ()+radius); z++) {
                    for (int x = Math.max(rx*SIZE, here.getX()-radius); x <= Math.min(rx*SIZE+127, here.getX()+radius); x++) {
                        int dx = x - here.getX(), dz = z - here.getZ();
                        if (dx*dx + dz*dz > radius*radius) continue;
                        int cell = nether ? slice[(40+dz)*81+40+dx] : WorldSurface.column(world, x, z, cursor);
                        if (cell == 0) continue;
                        int slot = ((z & 127) * SIZE + (x & 127)) * 3;
                        int kind = nether ? cell >> 8 : cell >>> 16;
                        int height = nether ? (cell & 255) + here.getY() - 128 : (short)cell;
                        byte mark = (byte)(kind | (r.data[slot] & 128) | (dx == 0 && dz == 0 ? 128 : 0));
                        if (r.data[slot] == mark && r.data[slot+1] == (byte)(height >> 8) && r.data[slot+2] == (byte)height) continue;
                        r.data[slot] = mark;
                        r.data[slot+1] = (byte)(height >> 8);
                        r.data[slot+2] = (byte)height;
                        r.dirty = true;
                    }
                }
            }
        }
        if (scan) { anchors.put(folder, here.toImmutable()); last = here.toImmutable(); lastSample = tick; dimension = dim; }
        if (changed || tick - lastFlush >= 100) { flush(); lastFlush = tick; }
    }

    private void save(Path path, Region r) throws IOException {
        if (!r.dirty) return;
        Files.createDirectories(path.getParent());
        Path stage = path.resolveSibling(path.getFileName() + ".next");
        Files.write(stage, r.data);
        Files.move(stage, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        r.dirty = false;
    }

    public void flush() throws IOException {
        for (var entry : cache.entrySet()) save(entry.getKey(), entry.getValue());
        for (var entry : anchors.entrySet()) {
            Path path = entry.getKey(), stage = path.resolve("last.next");
            Files.createDirectories(path);
            var pos = entry.getValue();
            Files.writeString(stage, pos.getX() + " " + pos.getZ());
            Files.move(stage, path.resolve("last.txt"), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        }
        anchors.clear();
    }
}
