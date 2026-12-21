package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.ArrayDeque;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.CropBlock;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/**
 * Tend her field: harvest, resow, pick up the drops, fill gaps, and till more ground near water
 * while she has seeds and a hoe. Crops the owner planted are theirs to harvest.
 */
public final class Farm implements Skill {
    private static final int SHORE_RANGE = 56;
    private static final int OUTER_DRY_RANGE = 44;
    private enum Job { HARVEST, FEED, SOW, TILL, UNCOVER, RAISE }
    private record Task(Job job, BlockPos pos, Block crop) {
        Task(Job job, BlockPos pos) { this(job, pos, null); }
    }

    private final BlockPos centre;
    private final int radius;
    private final int tillLimit;
    private final boolean plantingOnly;
    private final boolean findShore;
    private final boolean fertilize;
    private final boolean leaveRipe;
    private BlockPos firstSown;
    private boolean dryPlot;
    private boolean localPlot;
    private GardenRoute garden;
    private boolean triedOuterSoil;
    private boolean triedRaised;
    private int dirtPlaced;
    private static final int KEEP_DIRT = 4;
    private boolean closer;
    private int repositioned;
    private final Deque<Task> tasks = new ArrayDeque<>();
    private final Set<BlockPos> failed = new HashSet<>();
    private final java.util.List<String> problems = new java.util.ArrayList<>();
    private Task current;
    private boolean sowingRound;
    private boolean digging;
    private BlockPos snowSoil;
    private boolean removedCap;
    private int skyChecks;
    private Block harvestedCrop;
    private final java.util.Map<BlockPos, Block> lastCrops = new java.util.HashMap<>();
    private Collect collect;
    private int harvested, sown, tilled, fed, snowCleared;
    private int coarseLoosened, tillDelay;
    private boolean expand;
    private Predicate<BlockPos> outsideYard;

    public Farm expand(boolean enabled) {
        expand = enabled && !plantingOnly;
        return this;
    }

    public Farm(BlockPos centre, int radius, int tillLimit) {
        this(centre, radius, tillLimit, false);
    }

    public Farm(BlockPos centre, int radius, int tillLimit, boolean plantingOnly) {
        this(centre, radius, tillLimit, plantingOnly, false);
    }

    /** Only her own new field may move away from the given location. */
    public Farm(BlockPos centre, int radius, int tillLimit, boolean plantingOnly, boolean findShore) {
        this(centre, radius, tillLimit, plantingOnly, findShore, false);
    }

    public Farm(BlockPos centre, int radius, int tillLimit, boolean plantingOnly, boolean findShore, boolean fertilize) {
        this(centre, radius, tillLimit, plantingOnly, findShore, fertilize, false);
    }

    public Farm(BlockPos centre, int radius, int tillLimit, boolean plantingOnly, boolean findShore, boolean fertilize,
                boolean leaveRipe) {
        this.leaveRipe = leaveRipe;
        this.plantingOnly = plantingOnly || findShore;
        this.fertilize = !this.plantingOnly && fertilize;
        this.findShore = findShore;
        this.centre = centre.toImmutable();
        this.radius = Math.max(2, Math.min(8, radius));
        this.tillLimit = Math.max(0, Math.min(32, tillLimit));
    }

    public static Farm atHome(BlockPos soil, int till) {
        var plot = new Farm(soil, 6, Math.min(8, till), false, true);
        plot.localPlot = true;
        return plot;
    }

    static Farm onRidge(GardenRoute route, BlockPos soil, boolean local, boolean fertilize) {
        var plot = local ? atHome(soil, 8) : new Farm(soil, 4, 4, false, false, fertilize);
        plot.garden = route;
        return plot;
    }

    @Override public String name() { return "farm"; }

    static List<BlockPos> ripe(HerBody body, BlockPos centre, int radius, int limit) {
        var outside = PlanService.gatheringArea(body);
        return Things.find(body.getWorld(), centre, radius, 3, 3, state -> state.getBlock() instanceof CropBlock crop && crop.isMature(state),
            pos -> outside.test(pos) && !OwnerBlocks.isKept(pos), limit);
    }

    private static Predicate<ItemStack> seedFor(Block crop) {
        if (crop == Blocks.CARROTS) return stack -> stack.isOf(Items.CARROT);
        if (crop == Blocks.POTATOES) return stack -> stack.isOf(Items.POTATO);
        if (crop == Blocks.BEETROOTS) return stack -> stack.isOf(Items.BEETROOT_SEEDS);
        return stack -> stack.isOf(Items.WHEAT_SEEDS);
    }

    private static final Predicate<ItemStack> ANY_SEED = stack -> stack.isOf(Items.WHEAT_SEEDS) || stack.isOf(Items.CARROT)
        || stack.isOf(Items.POTATO) || stack.isOf(Items.BEETROOT_SEEDS);

    private static boolean guarded(HerBody body, BlockPos field, int range) {
        var world = body.getWorld();
        return !world.getEntitiesByClass(net.minecraft.entity.mob.MobEntity.class,
            new net.minecraft.util.math.Box(field).expand(range, 8, range), mob -> mob.isAlive() && !mob.isSpectator()
                && mob instanceof net.minecraft.entity.mob.Monster && Things.hostileTo(mob, body)
                && mob.squaredDistanceTo(field.toCenterPos()) <= range * range
                && (Things.targeting(mob, body) || mob.canSee(body)
                    || Things.surfaceY(world, mob.getBlockX(), mob.getBlockZ()) <= mob.getBlockY() + 1)).isEmpty();
    }

    @Override
    public Outcome start(HerBody body) {
        var world = body.getWorld();
        outsideYard = Pen.outsideYard(body);
        if (localPlot && (!OwnerBlocks.inHome(centre.up()) || !centre.up().isWithinDistance(body.getBlockPos(), 2)))
            return Outcome.fail("target", "not_at_home");
        // From one heart she may not survive even the first trip for
        // wheat. Check the loaded field before opening the door. A cave
        // population below the field is not a reason to abandon it.
        if (body.getHealth() < 12 && centre.isWithinDistance(body.getBlockPos(), 48) && guarded(body, centre.up(), radius + 8))
            return Outcome.fail("interrupted", "field_guarded");
        if (!plantingOnly && !leaveRipe) {
            ripe(body, centre, radius, 128).forEach(pos -> tasks.add(new Task(Job.HARVEST, pos)));
            if (fertilize && body.hands.count(Items.BONE_MEAL) > 0) {
                var outside = PlanService.gatheringArea(body);
                // Bring one head of wheat to maturity first. Do not spend the whole supply on every row.
                Things.find(world, centre, radius, 3, 3, state -> state.isOf(Blocks.WHEAT)
                        && !((CropBlock) Blocks.WHEAT).isMature(state), pos -> outside.test(pos) && canFeed(pos), 128)
                    .stream().max(Comparator.comparingInt(pos -> ((CropBlock) Blocks.WHEAT).getAge(world.getBlockState(pos))))
                    .ifPresent(pos -> tasks.add(new Task(Job.FEED, pos)));
            }
        }
        return next(body);
    }

    private static boolean canFeed(BlockPos crop) {
        return !OwnerBlocks.isKept(crop) && !OwnerBlocks.isKept(crop.down()) && !OwnerBlocks.nearPlacement(crop);
    }

    /** Look for a natural bank in loaded columns. Avoid tunnelling down to underground pools. */
    private List<BlockPos> shore(HerBody body, int wanted) {
        // The first bank may be a single block between mangrove roots. Look a little farther for
        // a compact field, without turning a near-home chore into a long walk for one extra seed.
        var world = body.getWorld();
        var outside = PlanService.gatheringArea(body);
        List<BlockPos> best = List.of();
        int range = SHORE_RANGE;
        for (int ring = 0; ring <= range; ring++) {
            // Skip each ring’s interior except on its left and right edges. Each loaded column is visited once.
            for (int dx = -ring; dx <= ring; dx++) {
                int stride = Math.abs(dx) == ring ? 1 : 2 * ring;
                for (int dz = -ring; dz <= ring; dz += stride) {
                    if (dx * dx + dz * dz > SHORE_RANGE * SHORE_RANGE) continue;
                    BlockPos bank = bankAt(body, centre.getX() + dx, centre.getZ() + dz);
                    if (bank == null) continue;
                    // All these cells are at most three blocks from the water beside the anchor.
                    // Their bounding square fits the four-block tending radius from any first sow.
                    var patch = Things.find(world, bank, 2, 0, 0,
                        state -> state.isOf(Blocks.GRASS_BLOCK) || state.isOf(Blocks.DIRT),
                        pos -> outside.test(pos) && available(body, pos) && world.isSkyVisible(pos.up()), wanted);
                    if (patch.size() >= wanted) return patch;
                    if (patch.size() > best.size()) {
                        best = patch;
                        range = Math.min(range, ring + 12);
                    }
                }
            }
        }
        return best;
    }

    private BlockPos bankAt(HerBody body, int x, int z) {
        var world = body.getWorld();
        if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) return null;
        int y = Things.surfaceY(world, x, z) - 1;
        if (Math.abs(y - centre.getY()) > 20) return null;
        var water = new BlockPos(x, y, z);
        if (!world.getFluidState(water).isIn(FluidTags.WATER)) return null;
        for (Direction side : Direction.Type.HORIZONTAL) {
            BlockPos soil = water.offset(side);
            if (!world.getChunkManager().isChunkLoaded(soil.getX() >> 4, soil.getZ() >> 4)) continue;
            var state = world.getBlockState(soil);
            if ((state.isOf(Blocks.DIRT) || state.isOf(Blocks.GRASS_BLOCK)) && available(body, soil)
                && world.isSkyVisible(soil.up())) return soil;
        }
        return null;
    }

    // Seed 170933: no surface water within 56 blocks. Plant a small rain-fed plot
    // on open ground, away from the hut, player builds and reserved construction sites.
    private List<BlockPos> dryGround(HerBody body, int wanted) {
        var world = body.getWorld();
        var outside = PlanService.gatheringArea(body);
        var ground = Things.find(world, centre, 18, 8, 8,
            state -> state.isOf(Blocks.GRASS_BLOCK) || state.isOf(Blocks.DIRT),
            pos -> outside.test(pos) && available(body, pos) && safeDrySoil(body, pos), 96);
        // The closest piece of dirt in a badlands biome may be a single isolated block.
        // Prefer the nearest patch that fits the seeds, otherwise use the largest patch.
        List<BlockPos> best = List.of();
        for (BlockPos anchor : ground) {
            var patch = ground.stream().filter(pos -> Math.abs(pos.getX() - anchor.getX()) <= 2
                && Math.abs(pos.getZ() - anchor.getZ()) <= 2 && pos.getY() == anchor.getY()).limit(wanted).toList();
            if (patch.size() >= wanted) return patch;
            if (patch.size() > best.size()) best = patch;
        }
        return best;
    }

    // 346148959: the first exposed grass block is 34 blocks away, beyond a
    // band of red sand. Retry once, starting from reachable feet rather than
    // the closest patch below a cliff. Only an untouched new plot can move.
    private void tryReachableSoil(HerBody body) {
        triedOuterSoil = true;
        int wanted = Math.min(tillLimit, body.hands.count(ANY_SEED));
        if (wanted == 0 || body.hands.count(stack -> stack.isIn(ItemTags.HOES)) == 0) return;
        for (var pos : reachableSoil(body, wanted, false)) tasks.add(new Task(Job.TILL, pos));
    }

    private List<BlockPos> reachableSoil(HerBody body, int wanted, boolean nearHome) {
        var world = body.getWorld();
        var outside = PlanService.gatheringArea(body);
        // 575133519: the nearest grass lies 14 blocks uphill. A single
        // unreturnable drop must not select a lower, unreachable patch.
        int range = nearHome ? 18 : OUTER_DRY_RANGE;
        Predicate<BlockPos> open = soil -> soil.getY() >= centre.getY() - (nearHome ? 3 : 12)
            && soil.getY() <= centre.getY() + (nearHome ? 3 : 20) && soil.getSquaredDistance(centre) <= range * range
            && outside.test(soil) && outside.test(soil.up()) && !OwnerBlocks.isKept(soil.up())
            && available(body, soil) && safeDrySoil(body, soil);
        Predicate<BlockState> dirt = Farm::drySoil;
        var reachable = Navigator.nearestDryRoundTrip(world, body.navigator.feet(), nearHome ? 1600 : 8200,
            feet -> dirt.test(world.getBlockState(feet.down())) && open.test(feet.down()));
        return reachable == null ? List.of() : Things.find(world, reachable.down(), 2, 0, 0, dirt, open, wanted);
    }

    private static boolean drySoil(BlockState state) {
        return state.isOf(Blocks.GRASS_BLOCK) || state.isOf(Blocks.DIRT) || state.isOf(Blocks.COARSE_DIRT);
    }

    // On a bare ridge the dirt in her pack can be the only viable plot. Leave
    // the ground intact and four blocks in reserve for a repair or a climb.
    private boolean canRaise(HerBody body, BlockPos cell, Predicate<BlockPos> outside) {
        var world = body.getWorld();
        if (!outsideYard.test(cell) || !world.isChunkLoaded(cell) || Math.abs(cell.getY() - centre.getY()) > 3 || cell.getSquaredDistance(centre) > 18 * 18
                || !world.getBlockState(cell.up()).isAir() || !world.getBlockState(cell.up(2)).isAir()
                || !safeDrySoil(body, cell) || OwnerBlocks.nearPlacement(cell.down()) || Things.nearFluid(world, cell)
                || !world.getBlockState(cell).isAir() && world.getBlockState(cell) != Blocks.SNOW.getDefaultState()) return false;
        var floor = world.getBlockState(cell.down());
        if (!(floor.isOf(Blocks.STONE) || floor.isOf(Blocks.PODZOL) || floor.isOf(Blocks.GRAVEL)
                || floor.isOf(Blocks.SNOW_BLOCK) || floor.isIn(BlockTags.SAND) || floor.isIn(BlockTags.TERRACOTTA))
                || !floor.isFullCube(world, cell.down()) || !world.getFluidState(cell.down()).isEmpty()) return false;
        for (int y = -1; y <= 1; y++) {
            var part = cell.up(y);
            if (!outside.test(part) || OwnerBlocks.isKept(part) || !world.canEntityModifyAt(body, part)) return false;
        }
        int supported = 0;
        for (var side : Direction.Type.HORIZONTAL) {
            var edge = cell.down().offset(side);
            if (world.isChunkLoaded(edge) && world.getBlockState(edge).isFullCube(world, edge)) supported++;
        }
        return supported >= 3;
    }

    private void tryRaisedPlot(HerBody body) {
        triedRaised = true;
        var world = body.getWorld();
        int wanted = Math.min(8, Math.min(tillLimit, Math.min(body.hands.count(ANY_SEED), body.hands.count(Items.DIRT) - KEEP_DIRT)));
        if (wanted < 1 || !OwnerBlocks.inHome(centre.up()) || !centre.up().isWithinDistance(body.getBlockPos(), 8)
                || body.hands.count(stack -> stack.isIn(ItemTags.HOES)) == 0) return;
        var outside = PlanService.gatheringArea(body);
        var anchor = Navigator.nearestDryRoundTrip(world, body.navigator.feet(), 1600, cell -> canRaise(body, cell, outside));
        if (anchor == null) return;
        var patch = Things.find(world, anchor, 2, 0, 0, state -> state.isAir() || state == Blocks.SNOW.getDefaultState(),
            cell -> canRaise(body, cell, outside), wanted);
        for (var cell : patch) tasks.add(new Task(Job.RAISE, cell));
    }

    private static boolean safeDrySoil(HerBody body, BlockPos pos) {
        var world = body.getWorld();
        var surface = world.getBlockState(pos.up()).isOf(Blocks.SNOW_BLOCK) ? pos.up(2) : pos.up();
        return !OwnerBlocks.nearHome(pos, 4) && !OwnerBlocks.nearPlacement(pos) && world.isSkyVisible(surface);
    }

    /** Only a natural layer on tillable soil, or a layer over one full snow
     * block in an existing dry plot. Never dig an isolated snow block, powder,
     * a structure, a requested row or a deeper drift. */
    private BlockPos snowTop(HerBody body, BlockPos soil) {
        if (plantingOnly && !findShore || failed.contains(soil) || failed.contains(soil.up())) return null;
        var world = body.getWorld();
        var base = soil.up();
        var snow = world.getBlockState(base);
        boolean full = snow.isOf(Blocks.SNOW_BLOCK);
        if (!full && snow != Blocks.SNOW.getDefaultState()) return null;
        var state = world.getBlockState(soil);
        if (!(state.isOf(Blocks.GRASS_BLOCK) || state.isOf(Blocks.DIRT)) || !safeDrySoil(body, soil)
            || OwnerBlocks.isKept(soil) || OwnerBlocks.isKept(base) || OwnerBlocks.nearPlacement(base)) return null;
        var outside = PlanService.gatheringArea(body);
        if (!outside.test(soil) || !outside.test(base) || !world.canEntityModifyAt(body, base)) return null;
        if (!full) return base;
        var cap = base.up();
        if (plantingOnly || !dryPlot || failed.contains(cap) || OwnerBlocks.isKept(cap) || OwnerBlocks.nearPlacement(cap)
            || !outside.test(cap) || !world.canEntityModifyAt(body, cap)
            || !world.isRegionLoaded(base.add(-1, -1, -1), cap.add(1, 1, 1)) || Things.couldFlood(world, base)) return null;
        if (removedCap && soil.equals(snowSoil) && world.isAir(cap)) return base;
        return world.getBlockState(cap) == Blocks.SNOW.getDefaultState() ? cap : null;
    }

    private boolean available(HerBody body, BlockPos pos) {
        var world = body.getWorld();
        // She may sow an existing empty row at the owner's request, never till their blocks.
        boolean requestedRow = plantingOnly && !findShore && world.getBlockState(pos).isOf(Blocks.FARMLAND);
        if (!requestedRow && !outsideYard.test(pos)) return false;
        return (requestedRow || !OwnerBlocks.isKept(pos)) && !failed.contains(pos)
            && (world.getBlockState(pos.up()).isAir() || snowTop(body, pos) != null)
            && (!findShore || !OwnerBlocks.nearHome(pos, 1) && !OwnerBlocks.nearPlacement(pos));
    }

    /** Second round, after the harvest is picked up: sow what is bare and till more if seeds are left. */
    private void planSowing(HerBody body) {
        var world = body.getWorld();
        sowingRound = true;
        tasks.clear();
        List<BlockPos> empty = findShore ? List.of() : Things.find(world, centre, radius, 3, 3,
            state -> state.isOf(Blocks.FARMLAND), pos -> available(body, pos), 128);
        empty.stream().limit(plantingOnly ? tillLimit : empty.size())
            .forEach(pos -> tasks.add(new Task(Job.SOW, pos, lastCrops.get(pos))));
        int seeds = body.hands.count(ANY_SEED);
        int remaining = plantingOnly ? tillLimit - tasks.size() : tillLimit;
        if (remaining > 0 && body.hands.count(stack -> stack.isIn(ItemTags.HOES)) > 0 && seeds > empty.size()) {
            int wanted = Math.min(remaining, seeds - empty.size());
            List<BlockPos> ground;
            if (localPlot) {
                // This replaces an exhausted plot below a cliff. The last seeds
                // must never take the fallback trip to a river or a distant patch.
                dryPlot = true;
                triedOuterSoil = true;
                ground = reachableSoil(body, wanted, true);
            } else if (findShore) {
                ground = shore(body, wanted);
                // 1553755893: an irrigated patch 18 blocks below the hut cost her
                // the entire food bar in failed round trips. Check the ridge first.
                if (!ground.isEmpty() && Math.abs(ground.getFirst().getY() - centre.getY()) > 8) {
                    var local = reachableSoil(body, wanted, true);
                    if (local.size() >= Math.min(3, ground.size())) {
                        dryPlot = true;
                        ground = local;
                    }
                }
                if (ground.isEmpty()) {
                    dryPlot = true;
                    ground = dryGround(body, wanted);
                }
            } else {
                var outside = PlanService.gatheringArea(body);
                ground = Things.find(world, centre, radius, 2, 2,
                    state -> state.isOf(Blocks.GRASS_BLOCK) || state.isOf(Blocks.DIRT),
                    pos -> available(body, pos) && (plantingOnly || outside.test(pos) && !OwnerBlocks.nearPlacement(pos))
                        && nearWater(body, pos), wanted);
                // Even a wet bank may be just one block between rocks. Supplement a sparse field on
                // neighbouring terraces after reserving a seed for each bare row. Never expand a request.
                if (ground.isEmpty() && !plantingOnly && world.isRegionLoaded(centre.add(-radius, -3, -radius), centre.add(radius, 3, radius))
                        && !OwnerBlocks.isKept(centre) && outside.test(centre)) {
                    // Her last dry row can turn back to grass while she is sheltering.
                    // Restore it only within the remembered plot and away from player builds.
                    var soil = world.getBlockState(centre);
                    if (!soil.isOf(Blocks.FARMLAND) && !((soil.isOf(Blocks.GRASS_BLOCK) || soil.isOf(Blocks.DIRT))
                            && safeDrySoil(body, centre))) return;
                    // Six dry rows on 1553755893 barely supplied a single meal
                    // between outings. Expand within this same field only with
                    // a surplus after resowing. A request never reaches this branch.
                    int goal = seeds - empty.size() < 4 ? 6 : expand ? 20 : 12;
                    int rows = Things.find(world, centre, radius, 3, 3, state -> state.isOf(Blocks.FARMLAND), pos -> true, goal).size();
                    if (rows < goal) {
                        dryPlot = true;
                        ground = Things.find(world, centre, Math.min(4, radius), 2, 2, Farm::drySoil,
                            pos -> available(body, pos) && outside.test(pos) && safeDrySoil(body, pos), Math.min(wanted, goal - rows));
                    }
                }
            }
            ground.forEach(pos -> tasks.add(new Task(Job.TILL, pos)));
        }
    }

    private static boolean nearWater(HerBody body, BlockPos pos) {
        var world = body.getWorld();
        for (BlockPos near : BlockPos.iterate(pos.add(-4, 0, -4), pos.add(4, 1, 4)))
            if (world.getChunkManager().isChunkLoaded(near.getX() >> 4, near.getZ() >> 4)
                && world.getFluidState(near).isIn(FluidTags.WATER)) return true;
        return false;
    }

    private Outcome next(HerBody body) {
        if (tasks.isEmpty() && !sowingRound) {
            if (harvested > 0 && collect == null) {
                collect = garden == null ? Collect.afterHarvest(body, radius + 3) : Collect.inField(centre, garden);
                Outcome begun = collect.start(body);
                if (begun.running()) return begun;
            }
            collect = null;
            planSowing(body);
        }
        // A visible bank may be on an inaccessible ledge. Only a new autonomous
        // field may fall back once, and only before the first change to the bank.
        if (tasks.isEmpty() && findShore && !dryPlot && sown == 0 && tilled == 0 && !failed.isEmpty()) {
            dryPlot = true;
            int seeds = Math.min(tillLimit, body.hands.count(ANY_SEED));
            if (seeds > 0) dryGround(body, seeds).forEach(pos -> tasks.add(new Task(Job.TILL, pos)));
        }
        if (tasks.isEmpty() && findShore && dryPlot && !triedOuterSoil && sown == 0 && tilled == 0)
            tryReachableSoil(body);
        if (tasks.isEmpty() && findShore && dryPlot && !triedRaised && sown == 0 && tilled == 0)
            tryRaisedPlot(body);
        if (tasks.isEmpty()) return finish(body);
        // Nearest job first, so she works her way along the rows.
        Task nearest = tasks.stream().min(Comparator.comparingDouble(task -> task.pos().getSquaredDistance(body.getBlockPos()))).orElseThrow();
        tasks.remove(nearest);
        // When opening a plot the original centre was the hut, which can
        // be many blocks below the actual row. Recheck before walking.
        if ((findShore || garden != null) && body.getHealth() < 12 && guarded(body, nearest.pos().up(), 12))
            return sown > 0 || tilled > 0 ? finish(body) : Outcome.fail("interrupted", "field_guarded");
        removedCap = false;
        var cover = nearest.job() == Job.TILL ? snowTop(body, nearest.pos()) : null;
        snowSoil = cover == null ? null : nearest.pos();
        current = cover == null ? nearest : new Task(Job.UNCOVER, cover);
        closer = false;
        return approach(body);
    }

    private boolean visible(HerBody body) {
        return body.hands.visible(current.pos(), aboveSoil() ? null : Direction.UP) != null;
    }

    private boolean aboveSoil() {
        return current.job() == Job.HARVEST || current.job() == Job.FEED || current.job() == Job.UNCOVER;
    }

    private Outcome approach(HerBody body) {
        if (current.job() == Job.RAISE) {
            var cell = current.pos();
            var support = body.getWorld().getBlockState(cell).isAir() ? cell.down() : cell;
            if (body.getEyePos().squaredDistanceTo(support.toCenterPos()) <= 2.9 * 2.9
                    && body.hands.visible(support, Direction.UP) != null) return act(body);
            var walk = garden != null ? garden.walk(body, support, 2.9, true) : body.navigator.startForTopFace(support, 2.9, true);
            if (walk.failed()) { failed.add(cell); problems.add("raise:walk"); return next(body); }
            return walk.running() ? walk : act(body);
        }
        // Getting within arm's reach from behind a wall, a crop or a terrace
        // is not enough. Tilling can also lower the visible face below an edge.
        boolean close = body.getEyePos().squaredDistanceTo(current.pos().toCenterPos()) <= 2.9 * 2.9;
        if (body.hands.withinReach(current.pos()) && (current.job() != Job.TILL || close) && visible(body)) return act(body);
        if (body.hands.withinReach(current.pos())) repositioned++;
        Outcome walk = garden != null ? garden.walk(body, current.pos(), aboveSoil() ? 2.8 : 2.9, !aboveSoil())
            : aboveSoil() ? body.navigator.start(current.pos(), 2.8)
            : body.navigator.startForTopFace(current.pos(), 2.9, findShore);
        if (walk.failed()) { failed.add(current.pos()); problems.add("walk:" + walk.reason()); return next(body); }
        return walk.running() ? walk : act(body);
    }

    private Outcome act(HerBody body) {
        var world = body.getWorld();
        BlockPos pos = current.pos();
        BlockState state = world.getBlockState(pos);
        if (current.job() == Job.RAISE) {
            int dirt = body.hands.count(Items.DIRT);
            if (dirt <= KEEP_DIRT || body.hands.count(ANY_SEED) < 1
                    || body.hands.count(stack -> stack.isIn(ItemTags.HOES)) == 0) return finish(body);
            if (!canRaise(body, pos, PlanService.gatheringArea(body)) || guarded(body, pos, 12)
                    || !body.hands.placeInto(pos, stack -> stack.isOf(Items.DIRT), state.isAir()).isAccepted()
                    || !world.getBlockState(pos).isOf(Blocks.DIRT) || body.hands.count(Items.DIRT) != dirt - 1) {
                failed.add(pos);
                problems.add("raise:refused");
                return next(body);
            }
            dirtPlaced++;
            current = new Task(Job.TILL, pos);
            tillDelay = 4;
            return Outcome.RUNNING;
        }
        if (!aboveSoil() && !available(body, pos)) {
            failed.add(pos);
            problems.add("soil:changed");
            return next(body);
        }
        if (!plantingOnly && (!PlanService.gatheringArea(body).test(pos) || OwnerBlocks.isKept(pos))) {
            failed.add(pos);
            problems.add("protected");
            return next(body);
        }
        // The route ends within a fraction of a block of its planned centre.
        // Try the row itself once if this final angle is still occluded.
        if (!visible(body) && !closer) {
            closer = true;
            BlockPos stance = aboveSoil() ? pos : pos.up();
            if (world.getFluidState(stance).isEmpty() && Navigator.canStand(world, stance)) {
                Outcome adjust = garden != null ? garden.walk(body, stance, 0, false) : body.navigator.startExploring(stance, 0);
                if (adjust.running()) { repositioned++; return adjust; }
            }
        }
        switch (current.job()) {
            case UNCOVER -> {
                if (pos.equals(snowTop(body, snowSoil)) && visible(body) && body.hands.count(ANY_SEED) > 0
                    && body.hands.count(stack -> stack.isIn(ItemTags.HOES)) > 0 && body.hands.startDig(pos)) {
                    digging = true;
                    return Outcome.RUNNING;
                }
                failed.add(pos);
                problems.add("snow:unreachable");
            }
            case FEED -> {
                CropBlock wheat = (CropBlock) Blocks.WHEAT;
                if (!state.isOf(wheat) || !canFeed(pos) || !visible(body)) { failed.add(pos); break; }
                if (!wheat.isMature(state) && fed < 4 && body.hands.count(Items.BONE_MEAL) > 0) {
                    int before = body.hands.count(Items.BONE_MEAL);
                    if (!body.hands.useItemOn(pos, null, stack -> stack.isOf(Items.BONE_MEAL))
                            || body.hands.count(Items.BONE_MEAL) != before - 1) { failed.add(pos); break; }
                    fed++;
                    var after = world.getBlockState(pos);
                    if (!after.isOf(wheat) || wheat.getAge(after) <= wheat.getAge(state)) { failed.add(pos); break; }
                    if (!wheat.isMature(after)) {
                        if (fed < 4 && before > 1) tasks.add(new Task(Job.FEED, pos));
                        break;
                    }
                }
                if (wheat.isMature(world.getBlockState(pos))) tasks.add(new Task(Job.HARVEST, pos));
            }
            case HARVEST -> {
                if (state.getBlock() instanceof CropBlock crop && crop.isMature(state) && visible(body) && body.hands.startDig(pos)) {
                    digging = true;
                    harvestedCrop = crop;
                    return Outcome.RUNNING;
                }
                failed.add(pos);
            }
            case SOW -> {
                if (!state.isOf(Blocks.FARMLAND) || !world.getBlockState(pos.up()).isAir()) break;
                Predicate<ItemStack> seed = current.crop() != null && body.hands.count(seedFor(current.crop())) > 0 ? seedFor(current.crop()) : ANY_SEED;
                if (body.hands.count(seed) == 0) { problems.add("sow:no_seed"); break; }
                if (!sow(body, pos, seed)) {
                    failed.add(pos);
                    problems.add("sow:" + (body.hands.visible(pos, Direction.UP) == null ? "unseen" : "refused"));
                }
            }
            case TILL -> {
                if (dryPlot && (!safeDrySoil(body, pos) || !PlanService.gatheringArea(body).test(pos))) {
                    failed.add(pos);
                    problems.add(world.isSkyVisible(pos.up()) ? "dry:unsafe" : "dry:covered");
                    break;
                }
                if (dryPlot && state.isOf(Blocks.COARSE_DIRT) && world.getBlockState(pos.up()).isAir()) {
                    // The first use makes plain dirt, never farmland. Save
                    // enough durability for the second and recheck the site.
                    if (body.hands.count(ANY_SEED) > 0 && body.hands.useItemOn(pos, Direction.UP,
                        stack -> stack.isIn(ItemTags.HOES) && stack.getDamage() + 2 <= stack.getMaxDamage())
                            && world.getBlockState(pos).isOf(Blocks.DIRT)) {
                        coarseLoosened++;
                        tillDelay = 4;
                        return Outcome.RUNNING;
                    }
                    failed.add(pos);
                    problems.add("coarse:refused");
                    break;
                }
                if (!(state.isOf(Blocks.GRASS_BLOCK) || state.isOf(Blocks.DIRT)) || !world.getBlockState(pos.up()).isAir()) break;
                if (body.hands.useItemOn(pos, Direction.UP, stack -> stack.isIn(ItemTags.HOES)) && world.getBlockState(pos).isOf(Blocks.FARMLAND)) {
                    tilled++;
                    // Bare soil can revert. Sow as soon as possible, checking the newly lowered face.
                    current = new Task(Job.SOW, pos);
                    closer = false;
                    return approach(body);
                } else { failed.add(pos); problems.add("till:" + (body.hands.visible(pos, Direction.UP) == null ? "unseen" : "refused")); }
            }
        }
        return next(body);
    }

    private boolean sow(HerBody body, BlockPos pos, Predicate<ItemStack> seed) {
        if (!body.hands.useItemOn(pos, Direction.UP, seed)
                || !(body.getWorld().getBlockState(pos.up()).getBlock() instanceof CropBlock)) return false;
        if (firstSown == null) firstSown = pos.toImmutable();
        sown++;
        return true;
    }

    private void resow(HerBody body, BlockPos soil) {
        if (!body.getWorld().getBlockState(soil).isOf(Blocks.FARMLAND)) return;
        lastCrops.put(soil, harvestedCrop);
        // A single random tick can turn exposed dry farmland back to dirt
        // before a dropped seed is ready to pick up. If one is in hand,
        // plant the same crop now. Keep the second pass for missing seeds.
        var seed = seedFor(harvestedCrop);
        if (body.hands.count(seed) > 0 && available(body, soil) && !OwnerBlocks.isKept(soil.up())
            && PlanService.gatheringArea(body).test(soil) && body.hands.visible(soil, Direction.UP) != null)
            sow(body, soil, seed);
    }

    @Override
    public Outcome tick(HerBody body) {
        if (tillDelay > 0) {
            if (--tillDelay > 0) return Outcome.RUNNING;
            if (body.hands.count(ANY_SEED) == 0 || !body.getWorld().getBlockState(current.pos()).isOf(Blocks.DIRT))
                return next(body);
            return approach(body);
        }
        if (collect != null) {
            Outcome step = collect.tick(body);
            if (step.running()) return step;
            collect = null;
            planSowing(body);
            return next(body);
        }
        if (digging) {
            if (current.job() == Job.UNCOVER && !current.pos().equals(snowTop(body, snowSoil))) {
                body.hands.cancelDig();
                digging = false;
                failed.add(snowSoil);
                problems.add("snow:changed");
                return next(body);
            }
            Outcome step = body.hands.tickDig();
            if (step.running()) return step;
            digging = false;
            if (current.job() == Job.UNCOVER) {
                if (step.failed() || !body.getWorld().getBlockState(current.pos()).isAir()) {
                    failed.add(current.pos());
                    problems.add("snow:remains");
                    return next(body);
                }
                snowCleared++;
                if (current.pos().equals(snowSoil.up(2))) {
                    removedCap = true;
                    current = new Task(Job.UNCOVER, snowSoil.up());
                } else {
                    current = new Task(Job.TILL, snowSoil);
                    // Lighting is asynchronous. During a server burst the newly
                    // exposed row can remain dark longer than eight ticks. Stop
                    // waiting as soon as it clears, and still recheck every guard.
                    if (removedCap) { skyChecks = 40; return Outcome.RUNNING; }
                }
                closer = false;
                return approach(body);
            }
            if (step.status() == Outcome.Status.OK) {
                harvested++;
                resow(body, current.pos().down());
            } else failed.add(current.pos());
            return next(body);
        }
        if (skyChecks > 0) {
            if (--skyChecks > 0 && !body.getWorld().isSkyVisible(current.pos().up())) return Outcome.RUNNING;
            skyChecks = 0;
            closer = false;
            return approach(body);
        }
        Outcome step = body.navigator.tick();
        if (step.running()) return step;
        if (step.failed()) {
            // A snow bank can change the path while she is walking. The
            // newly uncovered soil may already be visible from this ledge.
            if (current.job() == Job.TILL && body.hands.withinReach(current.pos()) && visible(body)) return act(body);
            failed.add(current.pos());
            problems.add(current.job() + ":walk:" + step.reason());
            return next(body);
        }
        return act(body);
    }


    private Outcome finish(HerBody body) {
        var facts = new JsonObject();
        facts.addProperty("harvested", harvested);
        facts.addProperty("sown", sown);
        facts.addProperty("tilled", tilled);
        if (coarseLoosened > 0) facts.addProperty("coarseLoosened", coarseLoosened);
        if (dirtPlaced > 0) facts.addProperty("dirtPlaced", dirtPlaced);
        if (snowCleared > 0) facts.addProperty("snowCleared", snowCleared);
        if (fed > 0) facts.addProperty("boneMealUsed", fed);
        if (dryPlot && firstSown != null) facts.addProperty("dryPlot", true);
        if (firstSown != null) facts.add("firstSown", Things.pos(firstSown));
        if (findShore && sown == 0 && !failed.isEmpty()) {
            var nearest = failed.stream().min(Comparator.comparingDouble(centre::getSquaredDistance)).orElseThrow();
            facts.add("missedSoil", Things.pos(nearest));
        }
        // An unloaded field is unknown, not empty. Report standing plants only for a complete survey.
        var world = body.getWorld();
        var anchor = findShore ? firstSown : centre;
        int range = findShore ? 4 : radius;
        if ((!plantingOnly || findShore) && anchor != null && world.isRegionLoaded(anchor.add(-range, -3, -range), anchor.add(range, 3, range))) {
            var outside = PlanService.gatheringArea(body);
            var crops = Things.find(world, anchor, range, 3, 3, state -> state.getBlock() instanceof CropBlock,
                pos -> outside.test(pos) && !OwnerBlocks.isKept(pos), 128);
            int age = 0;
            for (var pos : crops) {
                var state = world.getBlockState(pos);
                age += ((CropBlock) state.getBlock()).getAge(state);
            }
            facts.addProperty("growing", crops.size());
            facts.addProperty("cropAge", age);
        }
        facts.addProperty("skipped", failed.size());
        if (repositioned > 0) facts.addProperty("repositioned", repositioned);
        if (!problems.isEmpty()) facts.addProperty("problems", String.join(",", problems.subList(0, Math.min(6, problems.size()))));
        return Outcome.ok(harvested + sown + tilled + fed + dirtPlaced > 0, facts);
    }
}
