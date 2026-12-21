package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.SweetBerryBushBlock;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.Items;
import net.minecraft.util.math.BlockPos;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;

/** Nearby food she can bring back from a walk. No digging or breaking a bush. */
public final class Forage implements Skill {
    private static final int RADIUS = 18;
    private final BlockPos bush;
    private int before;
    private int elapsed;
    private int waiting;
    private List<ItemEntity> drops = List.of();
    private BlockPos pickup;

    public Forage(BlockPos bush) { this.bush = bush.toImmutable(); }
    @Override public String name() { return "forage"; }

    private static boolean ripe(BlockState state) {
        return state.isOf(Blocks.SWEET_BERRY_BUSH) && state.get(SweetBerryBushBlock.AGE) == 3;
    }

    private static boolean seedPlant(BlockState state) {
        return state.isOf(Blocks.SHORT_GRASS) || state.isOf(Blocks.TALL_GRASS)
            || state.isOf(Blocks.FERN) || state.isOf(Blocks.LARGE_FERN);
    }

    private static boolean wild(BlockPos pos, Predicate<BlockPos> outside) {
        return !OwnerBlocks.isKept(pos) && !OwnerBlocks.isKept(pos.down()) && !OwnerBlocks.nearPlacement(pos)
            && !OwnerBlocks.nearHome(pos, 5) && outside.test(pos) && outside.test(pos.down());
    }

    static boolean seedPatch(ServerWorld world, BlockPos pos, Predicate<BlockPos> outside) {
        return world.isRegionLoaded(pos.add(-1, -1, -1), pos.add(1, 2, 1))
            && seedPlant(world.getBlockState(pos)) && wild(pos, outside)
            && !Things.couldFlood(world, pos) && Things.exposed(world, pos);
    }

    /** Only surface vegetation within a short walk, using already loaded columns. */
    public static JsonObject observe(HerBody body) {
        var world = body.getWorld();
        var here = body.getBlockPos();
        var outside = PlanService.gatheringArea(body);
        var result = new JsonObject();
        var pos = new BlockPos.Mutable();
        boolean grass = false;
        int closestGrass = RADIUS * RADIUS + 1;
        boolean fallenLeaves = body.hands.count(Items.LEAF_LITTER) >= 7;
        boolean gardenNearby = OwnerBlocks.gardenBins().stream().anyMatch(p -> p.isWithinDistance(here, RADIUS + 7));
        boolean canGrow = body.hands.count(Items.WHEAT_SEEDS) == 0
            && (body.hands.count(Items.BONE_MEAL) > 0 || body.hands.count(Items.BONE) > 0 || fallenLeaves || gardenNearby);
        BlockPos turf = null;
        int turfRange = fallenLeaves || gardenNearby ? RADIUS * RADIUS + 1 : 16 * 16 + 1;
        int nearest = RADIUS * RADIUS + 1;
        for (int dx = -RADIUS; dx <= RADIUS; dx++) for (int dz = -RADIUS; dz <= RADIUS; dz++) {
            int r = dx * dx + dz * dz;
            if (r > RADIUS * RADIUS || grass && r >= nearest && r >= closestGrass) continue;
            int x = here.getX() + dx, z = here.getZ() + dz;
            if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            int y = Things.surfaceY(world, x, z);
            if (y < here.getY() - 3 || y > here.getY() + 6) continue;
            pos.set(x, y, z);
            var state = world.getBlockState(pos);
            if (r < closestGrass && seedPlant(state) && seedPatch(world, pos, outside)) {
                grass = true;
                if (Math.abs(y - here.getY()) <= 2) {
                    result.add("grass", Things.pos(pos));
                    closestGrass = r;
                }
            }
            if (r < nearest && ripe(state) && wild(pos, outside)) {
                nearest = r;
                result.add("berries", Things.pos(pos));
            }
            if (canGrow && !grass && r < turfRange && state.isAir() && Math.abs(y - here.getY()) <= 2
                && world.getBlockState(pos.down()).isOf(Blocks.GRASS_BLOCK)
                && wild(pos, outside) && GrowGrass.patch(world, pos.down())) {
                turf = pos.down();
                turfRange = r;
            }
        }
        result.addProperty("seeds", grass);
        if (!grass && turf != null) {
            result.add("turf", Things.pos(turf));
            if (gardenNearby && Compost.canRefill(body, turf)) result.addProperty("reusableBin", true);
        }
        return result;
    }

    /** Sample loaded surface columns once at the start of a food search. A
     * destination is only a lead. At arrival, ordinary observation and the
     * gathering skill must still find and collect real plants. */
    static BlockPos scout(HerBody body, int distance, double yaw) {
        var world = body.getWorld();
        var here = body.navigator.feet();
        var outside = PlanService.gatheringArea(body);
        int radius = Math.min(distance, 64);
        double radians = Math.toRadians(yaw), forwardX = -Math.sin(radians), forwardZ = Math.cos(radians);
        BlockPos best = null;
        double bestCost = Double.POSITIVE_INFINITY;
        var pos = new BlockPos.Mutable();
        for (int dx = -radius; dx <= radius; dx += 2) for (int dz = -radius; dz <= radius; dz += 2) {
            int r = dx * dx + dz * dz;
            if (r <= RADIUS * RADIUS || r > radius * radius) continue;
            int x = here.getX() + dx, z = here.getZ() + dz;
            if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            int y = Things.surfaceY(world, x, z), climb = Math.abs(y - here.getY());
            if (climb * climb * 3 > r) continue;
            pos.set(x, y, z);
            var plant = world.getBlockState(pos);
            boolean fruit = ripe(plant);
            if (!fruit && !seedPlant(plant)) continue;
            double cost = Math.sqrt(r) + 1.6 * climb - (dx * forwardX + dz * forwardZ) * .30 - (fruit ? 28 : 0);
            if (cost - 8 >= bestCost || !world.isRegionLoaded(pos.add(-1, -1, -1), pos.add(1, 2, 1))
                    || !wild(pos, outside) || !world.canEntityModifyAt(body, pos)) continue;
            if (!fruit && (Things.couldFlood(world, pos) || !Things.exposed(world, pos))) continue;
            BlockPos stand = fruit ? null : pos;
            for (Direction side : Direction.Type.HORIZONTAL) {
                var next = pos.offset(side);
                if (seedPlant(world.getBlockState(next))) cost -= 2;
                if (stand == null && Navigator.canStand(world, next) && world.getFluidState(next).isEmpty()) stand = next;
            }
            if (cost < bestCost && stand != null && Navigator.canStand(world, stand)
                    && world.getFluidState(stand.down()).isEmpty()) {
                bestCost = cost;
                best = stand.toImmutable();
            }
        }
        return best;
    }

    private boolean allowed(HerBody body) {
        var world = body.getWorld();
        return bush.isWithinDistance(body.getBlockPos(), RADIUS + 2)
            && world.isRegionLoaded(bush.add(-1, -1, -1), bush.add(1, 2, 1))
            && ripe(world.getBlockState(bush)) && wild(bush, PlanService.gatheringArea(body))
            && world.canEntityModifyAt(body, bush);
    }

    @Override public Outcome start(HerBody body) {
        if (!allowed(body)) return Outcome.fail("target", "no_ripe_berries");
        before = body.hands.count(Items.SWEET_BERRIES);
        // Pick from one dry neighbour. She can catch the drops there without walking through thorns.
        for (Direction side : Direction.Type.HORIZONTAL) {
            BlockPos edge = bush.offset(side);
            if (!Navigator.canStand(body.getWorld(), edge) || !body.getWorld().getFluidState(edge).isEmpty()) continue;
            var walk = body.navigator.start(edge, 0);
            if (!walk.failed()) return walk.running() ? walk : pick(body);
        }
        return Outcome.fail("start", "no_dry_edge");
    }

    private Outcome pick(HerBody body) {
        if (!allowed(body)) return Outcome.fail("target", "bush_changed");
        var existing = fruit(body);
        if (!body.hands.use(bush)) return Outcome.fail("target", "bush_changed");
        var after = body.getWorld().getBlockState(bush);
        if (!after.isOf(Blocks.SWEET_BERRY_BUSH) || after.get(SweetBerryBushBlock.AGE) != 1)
            return Outcome.fail("environment", "unconfirmed_berries");
        body.stopMovement();
        drops = fruit(body).stream().filter(item -> !existing.contains(item)).toList();
        waiting = 110;
        return Outcome.RUNNING;
    }

    private List<ItemEntity> fruit(HerBody body) {
        return body.getWorld().getEntitiesByClass(ItemEntity.class, new Box(bush).expand(1),
            item -> item.isAlive() && item.getOwner() == null && item.getStack().isOf(Items.SWEET_BERRIES));
    }

    private Outcome gather(HerBody body) {
        int gained = body.hands.count(Items.SWEET_BERRIES) - before;
        if (gained > 0) return Outcome.ok(true).withFact("berries", gained);
        if (--waiting == 0) return Outcome.fail("target", "berries_out_of_reach");
        if (waiting > 96) return Outcome.RUNNING; // let the drop settle first
        if (body.navigator.active()) {
            var walk = body.navigator.tick();
            if (walk.running() || walk.failed()) return walk;
        }
        if (pickup == null) {
            ItemEntity item = drops.stream().filter(drop -> drop.isAlive() && drop.getOwner() == null
                && drop.getBlockPos().isWithinDistance(bush, 2)).findFirst().orElse(null);
            if (item == null) return Outcome.fail("target", "berries_gone");
            var edges = new ArrayList<BlockPos>();
            for (var side : Direction.Type.HORIZONTAL) {
                var edge = bush.offset(side);
                if (Navigator.canStand(body.getWorld(), edge) && body.getWorld().getFluidState(edge).isEmpty())
                    edges.add(edge);
            }
            edges.sort(Comparator.comparingDouble(edge -> edge.toBottomCenterPos().squaredDistanceTo(item.getPos())));
            for (var edge : edges) {
                var walk = body.navigator.start(edge, 0);
                if (walk.failed()) continue;
                pickup = edge;
                if (walk.running()) return walk;
                break;
            }
        }
        if (pickup == null || !body.navigator.feet().equals(pickup) || !Navigator.canStand(body.getWorld(), pickup))
            return Outcome.fail("target", "berries_out_of_reach");
        // Centre on the chosen safe neighbour. Never follow an item into the thorns.
        var centre = pickup.toBottomCenterPos();
        body.hands.aimAt(centre);
        body.setMovement(body.getPos().subtract(centre).horizontalLength() > 0.1 ? 0.28f : 0, 0, false, false, false);
        return Outcome.RUNNING;
    }

    @Override public Outcome tick(HerBody body) {
        if (waiting > 0) return gather(body);
        if (++elapsed > 260) return Outcome.fail("start", "bush_out_of_reach");
        var walk = body.navigator.tick();
        return walk.running() || walk.failed() ? walk : pick(body);
    }
}
