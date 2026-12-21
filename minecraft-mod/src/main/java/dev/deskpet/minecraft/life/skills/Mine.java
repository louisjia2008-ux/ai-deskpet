package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/**
 * Dig exposed blocks of a kind from the surface or a cave wall she can stand beside. Never the block under
 * her feet, never next to water or lava, never anything the owner placed.
 */
public final class Mine implements Skill {
    private enum Phase { WALK, DIG, COLLECT, CLIMB, STAIR, RELOCATE, RETURN }
    private final Predicate<BlockState> match;
    private final String label;
    private final int count;
    private final int radius;
    private final Set<BlockPos> tried = new HashSet<>();
    private Predicate<BlockPos> canGather;
    private Phase phase;
    private BlockPos current;
    private Collect collect;
    private DigOut climb;
    private int climbAttempts;
    private final java.util.Deque<BlockPos> stair = new java.util.ArrayDeque<>();
    private net.minecraft.util.math.Direction heading;
    private BlockPos stairTarget;
    private final Set<BlockPos> returnColumns = new HashSet<>();
    private int stairSteps;
    private boolean lowBench;
    private boolean stairCounts;
    private int stairRedigs;
    private BlockPos startedAt;
    private int dug;
    /** Ticks spent looking for a way to the current block, and blocks she could not find a way to. */
    private int searching, unreachable;
    /** A block within the mining radius has a short way to it: a search longer than this means there is none. */
    static final int WALK_PATIENCE = 60;
    /** This many blocks out of reach in a row: stop trying the ones showing and dig down where she stands. */
    static final int MAX_UNREACHABLE = 6;
    private boolean iron;
    private boolean seedPlants;
    private final boolean shallow;
    private final boolean kindling;
    private GardenRoute garden;
    private boolean finishing;
    private List<BlockPos> flowers;
    private boolean bedDye;
    private int carriedAtStart;
    private HerBody self;

    public Mine(Predicate<BlockState> match, String label, int count, int radius) {
        this(match, label, count, radius, false);
    }

    public Mine(Predicate<BlockState> match, String label, int count, int radius, boolean shallow) {
        this(match, label, count, radius, shallow, false);
    }

    private Mine(Predicate<BlockState> match, String label, int count, int radius, boolean shallow, boolean kindling) {
        this.match = match;
        this.kindling = kindling;
        this.shallow = kindling || shallow && match.test(Blocks.STONE.getDefaultState());
        this.label = label;
        this.count = Math.max(1, Math.min(64, count));
        this.radius = Math.max(4, Math.min(32, radius));
    }

    @Override public String name() { return "mine"; }

    public static Mine kindling() {
        return new Mine(s -> s.isOf(Blocks.DEAD_BUSH), "minecraft:dead_bush", 2, 14, true, true);
    }

    static Mine garden(boolean leaves, GardenRoute route) {
        var task = leaves ? new Mine(s -> s.isOf(Blocks.LEAF_LITTER), "minecraft:leaf_litter", 8, 4)
            : new Mine(s -> s.isOf(Blocks.SHORT_GRASS) || s.isOf(Blocks.TALL_GRASS)
                || s.isOf(Blocks.FERN) || s.isOf(Blocks.LARGE_FERN), "minecraft:short_grass", 16, 4);
        task.garden = route;
        return task;
    }

    static Mine lowerBench() {
        var quarry = new Mine(state -> state.isOf(net.minecraft.block.Blocks.STONE), "minecraft:stone", 12, 12, true);
        quarry.lowBench = true;
        return quarry;
    }

    /** Scan once, pick one colour with enough natural flowers and do not range beyond the search area. */
    public static Mine bedFlowers(HerBody body, com.google.gson.JsonArray choices, int radius) {
        int range = Math.clamp(radius, 4, 32);
        Predicate<BlockState> small = state -> state.getBlock() instanceof net.minecraft.block.FlowerBlock;
        var wild = PlanService.gatheringArea(body).and(pos -> !OwnerBlocks.nearPlacement(pos) && !OwnerBlocks.nearHome(pos, 5));
        var candidates = surfaceFlowers(body, range, small, wild);
        for (var choice : choices) {
            var group = choice.getAsJsonObject();
            int needed = group.get("count").getAsInt();
            if (needed < 1 || needed > 3) continue;
            var blocks = group.get("blocks");
            var allowed = small.and(Things.blocks(blocks));
            var found = candidates.stream().filter(p -> allowed.test(body.getWorld().getBlockState(p))).limit(MAX_UNREACHABLE).toList();
            if (found.size() < needed) continue;
            var task = new Mine(allowed, blocks.toString(), needed, range);
            task.flowers = found;
            task.bedDye = true;
            return task;
        }
        var empty = new Mine(state -> false, "flowers", 1, range);
        empty.flowers = List.of();
        return empty;
    }

    @Override
    public Outcome start(HerBody body) {
        // A staircase beside the doorstep can strand her directly beneath her house at night.
        canGather = PlanService.gatheringArea(body).and(Pen.outsideYard(body)).and(pos -> !OwnerBlocks.nearHome(pos, 5));
        startedAt = shallow ? body.navigator.feet() : body.getBlockPos();
        self = body;
        iron = match.test(net.minecraft.block.Blocks.IRON_ORE.getDefaultState())
            || match.test(net.minecraft.block.Blocks.DEEPSLATE_IRON_ORE.getDefaultState());
        if (iron) canGather = canGather.and(pos -> onSurface(body.getWorld(), pos));
        seedPlants = match.test(Blocks.SHORT_GRASS.getDefaultState()) || match.test(Blocks.TALL_GRASS.getDefaultState())
            || match.test(Blocks.FERN.getDefaultState()) || match.test(Blocks.LARGE_FERN.getDefaultState());
        if (seedPlants) canGather = canGather.and(pos -> !OwnerBlocks.nearPlacement(pos));
        if (garden != null) canGather = canGather.and(pos -> !OwnerBlocks.nearPlacement(pos) && !OwnerBlocks.isKept(pos.down())
            && !OwnerBlocks.nearPlacement(pos.down()) && Math.abs(pos.getY() - startedAt.getY()) <= 1
            && pos.getSquaredDistance(startedAt) <= 16 && body.getWorld().isSkyVisible(pos.up())
            && !Things.nearFluid(body.getWorld(), pos.down()) && Things.threats(body, 12).isEmpty());
        if (shallow) canGather = canGather.and(pos -> pos.getY() >= startedAt.getY() - (lowBench ? 12 : 6)
            && !pos.equals(startedAt.down()) && !OwnerBlocks.nearPlacement(pos)
            && Math.abs(pos.getX() - startedAt.getX()) <= radius && Math.abs(pos.getZ() - startedAt.getZ()) <= radius);
        if (bedDye) canGather = canGather.and(pos -> !OwnerBlocks.nearPlacement(pos));
        if (kindling) {
            var world = body.getWorld();
            canGather = canGather.and(pos -> {
                var ground = world.getBlockState(pos.down());
                return (ground.isIn(net.minecraft.registry.tag.BlockTags.SAND) || ground.isIn(net.minecraft.registry.tag.BlockTags.TERRACOTTA))
                    && Math.abs(startedAt.getY() - pos.getY()) <= 2 && world.isSkyVisible(pos.up())
                    && !OwnerBlocks.isKept(pos.down()) && !OwnerBlocks.nearPlacement(pos.down())
                    && world.isDay() && !world.isRaining() && !world.isThundering() && Things.threats(body, 12).isEmpty();
            });
        }
        if (flowers == null && match.test(net.minecraft.block.Blocks.POPPY.getDefaultState()) && count == 1)
            flowers = surfaceFlowers(body, 112, match, canGather).stream().limit(MAX_UNREACHABLE).toList();
        carriedAtStart = carried(body);
        if (lowBench) {
            Outcome down = nextStair(body);
            return down == null ? finish() : down;
        }
        return next(body);
    }

    /** A rare dye plant can be across a valley. Look only on the surface of already loaded chunks. */
    private static List<BlockPos> surfaceFlowers(HerBody body, int range, Predicate<BlockState> match, Predicate<BlockPos> canGather) {
        var world = body.getWorld();
        var feet = body.getBlockPos();
        var found = new java.util.ArrayList<BlockPos>();
        var pos = new BlockPos.Mutable();
        for (int dx = -range; dx <= range; dx++) for (int dz = -range; dz <= range; dz++) {
            if (dx * dx + dz * dz > range * range) continue;
            int x = feet.getX() + dx, z = feet.getZ() + dz;
            if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            pos.set(x, Things.surfaceY(world, x, z), z);
            if (match.test(world.getBlockState(pos)) && canGather.test(pos) && !OwnerBlocks.isKept(pos)
                && !Things.nearFluid(world, pos)) found.add(pos.toImmutable());
        }
        found.sort(java.util.Comparator.comparingDouble(p -> p.getSquaredDistance(feet)));
        return found;
    }

    private boolean onSurface(ServerWorld world, BlockPos pos) {
        if (pos.getY() < startedAt.getY() - 5 || Math.abs(pos.getX() - startedAt.getX()) > radius
            || Math.abs(pos.getZ() - startedAt.getZ()) > radius || OwnerBlocks.nearPlacement(pos)
            || world.getBlockState(pos.up()).getBlock() instanceof net.minecraft.block.FallingBlock) return false;
        if (world.isSkyVisible(pos.up())) return true;
        for (Direction d : Direction.Type.HORIZONTAL) {
            BlockPos side = pos.offset(d);
            if (world.getBlockState(side).isAir() && world.isSkyVisible(side)) return true;
        }
        return false;
    }

    private Outcome next(HerBody body) {
        if (dug >= count || kindling && carried(body) > carriedAtStart) return collectThenFinish(body);
        var world = body.getWorld();
        BlockPos feet = body.navigator.feet();
        List<BlockPos> candidates = flowers != null ? flowers.stream()
            .filter(pos -> !tried.contains(pos) && world.isChunkLoaded(pos) && match.test(world.getBlockState(pos))).toList()
            : Things.find(world, iron ? startedAt : feet, radius, iron ? 5 : 3, iron ? 16 : 6, match,
            pos -> !tried.contains(pos) && !OwnerBlocks.isKept(pos) && Things.exposed(world, pos) && canGather.test(pos) && !Things.couldFlood(world, pos)
                && (!shallow || onSurface(world, pos)) && !pos.equals(feet.down()) && !pos.equals(feet.down(2)), 24);
        for (BlockPos pos : candidates) {
            if (unreachable >= MAX_UNREACHABLE) break;
            tried.add(pos);
            BlockState state = world.getBlockState(pos);
            if (!body.hands.canHarvest(state)) {
                var facts = new JsonObject();
                facts.addProperty("need", "#minecraft:pickaxes");
                facts.addProperty("block", Things.id(state.getBlock()));
                return Outcome.fail("material", "needs_tool", facts);
            }
            Outcome walk = garden != null ? garden.walk(body, pos, 3.6, false)
                : iron || shallow || bedDye ? body.navigator.startSurface(pos, 3.6, startedAt, radius)
                : match.test(net.minecraft.block.Blocks.STONE.getDefaultState()) ? body.navigator.startExploring(pos, 3.6)
                : body.navigator.start(pos, 3.6);
            if (walk.failed()) { unreachable++; continue; }
            current = pos;
            searching = 0;
            phase = Phase.WALK;
            return walk.status() == Outcome.Status.OK ? beginDig(body) : Outcome.RUNNING;
        }
        if (shallow && dug > 0) return collectThenFinish(body);
        // Nothing showing: for stone, dig a staircase down to it, as a player does.
        if (dug < count && match.test(net.minecraft.block.Blocks.STONE.getDefaultState()) && stairSteps < MAX_STAIRS
            && body.hands.canHarvest(net.minecraft.block.Blocks.STONE.getDefaultState())) {
            if (stairSteps == 0 && (!canGather.test(feet) || shallow && !surfaceStart(world, feet))) {
                BlockPos start = Navigator.nearestLand(world, feet, 1200, pos -> canGather.test(pos)
                    && (!shallow || surfaceStart(world, pos))
                    && !OwnerBlocks.nearHome(pos, 7) && !Things.nearFluid(world, pos.down())
                    && !OwnerBlocks.isOwners(pos.down()) && world.getBlockState(pos.down()).isSolidBlock(world, pos.down()));
                if (start != null) {
                    phase = Phase.RELOCATE;
                    Outcome walk = shallow ? body.navigator.startSurface(start, 0, startedAt, radius) : body.navigator.start(start, 0);
                    if (walk.running()) return walk;
                }
                if (shallow) return Outcome.fail("target", "none_nearby");
            }
            Outcome down = nextStair(body);
            if (down != null) return down;
        }
        if (dug > 0) return collectThenFinish(body);
        var facts = new JsonObject();
        facts.addProperty("block", label);
        facts.addProperty("radius", radius);
        return Outcome.fail("target", "none_nearby", facts);
    }

    private static final int MAX_STAIRS = 16;

    private boolean surfaceStart(ServerWorld world, BlockPos feet) {
        return Things.surfaceY(world, feet.getX(), feet.getZ()) <= feet.getY()
            && feet.getY() >= startedAt.getY() - 3 && world.getFluidState(feet).isEmpty();
    }

    /** One step of a staircase down: clear the cell ahead, the one above it and the one below it, then step down. */
    private Outcome nextStair(HerBody body) {
        var world = body.getWorld();
        BlockPos feet = body.navigator.feet();
        // A starter hut is not worth opening a cave. Return even if a
        // six-deep stair only yielded dirt (124435425, day one).
        int depth = lowBench ? 12 : 6;
        if (shallow && (stairSteps >= depth || feet.getY() <= startedAt.getY() - depth
                || !Things.threats(body, 10).isEmpty())) return null;
        if (lowBench && (world.isRaining() || world.isThundering() || Math.floorMod(world.getTimeOfDay(), 24000L) >= 8500
                || body.getHealth() < 16 || body.getHungerManager().getFoodLevel() < 12 || StoneQuarry.stoneUses(body) < 5))
            return null;
        // Protect every landing of a shallow quarry, not just the first
        // block below the surface. Two turns can otherwise remove the
        // previous tread or drop its sand into the only way back up.
        if (shallow) {
            returnColumns.add(new BlockPos(startedAt.getX(), 0, startedAt.getZ()));
            returnColumns.add(new BlockPos(feet.getX(), 0, feet.getZ()));
        }
        if (heading == null) heading = body.getHorizontalFacing();
        for (int attempt = 0; attempt < 4; attempt++) {
            BlockPos ahead = feet.offset(heading), next = ahead.down();
            BlockPos[] cells = {ahead.up(), ahead, next};
            // Not under sand or gravel: it would slide down onto her head.
            boolean ok = world.getBlockState(next.down()).isSolidBlock(world, next.down()) && !Things.nearFluid(world, next.down())
                && !(world.getBlockState(ahead.up(2)).getBlock() instanceof net.minecraft.block.FallingBlock);
            if (shallow) ok &= !returnColumns.contains(new BlockPos(next.getX(), 0, next.getZ()))
                && world.getBlockState(next.down(2)).isSolidBlock(world, next.down(2))
                && !world.getBlockState(next).isAir() && (stairSteps == 0 || !world.getBlockState(ahead).isAir());
            for (BlockPos cell : cells) ok &= canGather.test(cell) && DigOut.safeToDig(world, cell) && !Things.nearFluid(world, cell);
            if (ok && lowBench) ok = intactBench(body, cells);
            if (ok) {
                stair.clear();
                for (BlockPos cell : cells) if (!world.getBlockState(cell).isAir() && !world.getBlockState(cell).isReplaceable()) stair.add(cell);
                stairTarget = next;
                stairSteps++;
                phase = Phase.STAIR;
                return digStair(body);
            }
            heading = heading.rotateYClockwise();
        }
        return null;
    }

    /** Do not open the sides or ceiling of an underground cavity. The
     * previous step and real open sky are the only gaps in this flight. */
    private boolean intactBench(HerBody body, BlockPos[] cells) {
        var world = body.getWorld();
        for (var cell : cells) {
            var state = world.getBlockState(cell);
            if (state.isAir() && world.isSkyVisible(cell)) continue;
            if (!state.isFullCube(world, cell) || !(state.isIn(net.minecraft.registry.tag.BlockTags.TERRACOTTA)
                || state.isIn(net.minecraft.registry.tag.BlockTags.BASE_STONE_OVERWORLD))) return false;
            for (var side : net.minecraft.util.math.Direction.Type.HORIZONTAL) {
                var other = cell.offset(side);
                if (returnColumns.contains(new BlockPos(other.getX(), 0, other.getZ()))) continue;
                if (!world.getBlockState(other).isFullCube(world, other) && !world.isSkyVisible(other)) return false;
            }
        }
        var ceiling = cells[0].up();
        return world.getBlockState(ceiling).isFullCube(world, ceiling) || world.isSkyVisible(ceiling);
    }

    private Outcome digStair(HerBody body) {
        while (!stair.isEmpty()) {
            BlockPos cell = stair.peek();
            BlockState state = body.getWorld().getBlockState(cell);
            // Sand or gravel sliding into the stair is dug again until it stays open.
            if (state.isAir() || state.isReplaceable() || ++stairRedigs > 24) { stair.poll(); continue; }
            if (!canGather.test(cell) || !DigOut.safeToDig(body.getWorld(), cell))
                return dug > 0 || shallow ? collectThenFinish(body) : Outcome.fail("target", "could_not_dig");
            stairCounts = match.test(state) && body.hands.canHarvest(state);
            if (body.hands.startDig(cell)) return Outcome.RUNNING;
            return dug > 0 || shallow ? collectThenFinish(body) : Outcome.fail("target", "could_not_dig", Things.reason(body.hands.digRefusal));
        }
        stairRedigs = 0;
        Outcome walk = lowBench ? body.navigator.startQuarryStep(stairTarget, startedAt)
            : shallow ? body.navigator.startSurface(stairTarget, 0, startedAt, radius) : body.navigator.start(stairTarget, 0);
        if (walk.failed()) return dug > 0 || shallow ? collectThenFinish(body) : Outcome.fail("target", "could_not_dig", Things.reason(walk.reason()));
        return walk.running() ? walk : afterStair(body);
    }

    private Outcome afterStair(HerBody body) {
        if (dug >= count || stairSteps >= MAX_STAIRS) return collectThenFinish(body);
        Outcome down = nextStair(body);
        return down != null ? down : dug > 0 || shallow ? collectThenFinish(body) : Outcome.fail("target", "none_nearby");
    }

    private Outcome beginDig(HerBody body) {
        phase = Phase.DIG;
        if (!canGather.test(current) || !body.hands.canHarvest(body.getWorld().getBlockState(current))
            || !match.test(body.getWorld().getBlockState(current)) || OwnerBlocks.isKept(current)
            || Things.couldFlood(body.getWorld(), current) || !body.hands.startDig(current)) return next(body);
        return Outcome.RUNNING;
    }

    private static boolean stoneDrop(ItemStack stack) {
        return stack.isOf(Items.COBBLESTONE) || stack.isOf(Items.COBBLED_DEEPSLATE)
            || stack.isOf(Items.STONE) || stack.isOf(Items.DEEPSLATE);
    }

    private boolean flowerDrop(ItemStack stack) {
        return stack.getItem() instanceof net.minecraft.item.BlockItem item && match.test(item.getBlock().getDefaultState());
    }

    private Collect gatherDrops() {
        if (garden != null) return Collect.inGarden(startedAt, seedPlants, garden);
        if (kindling) return Collect.sticksAt(startedAt, radius, current);
        if (lowBench) return new Collect(3, self.navigator.feet(), 3, Mine::stoneDrop);
        if (bedDye) return new Collect(8, startedAt, radius, this::flowerDrop);
        if (iron) return new Collect(8, startedAt, radius, stack -> stack.isOf(Items.RAW_IRON));
        return shallow ? new Collect(8, startedAt, radius, Mine::stoneDrop) : new Collect(8);
    }

    private Outcome collectThenFinish(HerBody body) {
        finishing = shallow || garden != null;
        if (shallow && dug == 0) return climbThenFinish(body);
        phase = Phase.COLLECT;
        collect = gatherDrops();
        Outcome begun = collect.start(body);
        return begun.running() ? begun : climbThenFinish(body);
    }

    /** Digging can leave her down a hole: climb back out before calling it done. */
    private Outcome climbThenFinish(HerBody body) {
        if (shallow && !body.navigator.feet().equals(startedAt)) {
            phase = Phase.RETURN;
            var walk = lowBench ? body.navigator.startQuarryStep(startedAt, startedAt)
                : body.navigator.startSurface(startedAt, 0, startedAt, radius);
            if (walk.running()) return walk;
            if (!walk.failed() && body.navigator.feet().equals(startedAt)) return finish();
            return Outcome.fail("start", "stuck_in_pit");
        }
        if (shallow || garden != null || dug == 0) return finish();
        // Open ground in the valley is not necessarily connected to the way back. A broken pick,
        // a fallen block or a failed step must not send her straight to the supply chest from a pit.
        phase = Phase.CLIMB;
        ++climbAttempts;
        climb = new DigOut(startedAt, match.test(net.minecraft.block.Blocks.STONE.getDefaultState()));
        return afterClimb(body, climb.start(body));
    }

    private Outcome afterClimb(HerBody body, Outcome step) {
        if (step.running()) return step;
        if (!step.failed()) return finish();
        climb.stop(body);
        if (climbAttempts < 2) return climbThenFinish(body);
        var facts = new JsonObject();
        facts.addProperty("dug", dug);
        facts.addProperty("gained", carried(body) - carriedAtStart);
        facts.addProperty("escape", step.reason());
        facts.add("at", Things.pos(body.getBlockPos()));
        return Outcome.fail("start", "stuck_in_pit", facts);
    }

    private Outcome finish() {
        var facts = new JsonObject();
        facts.addProperty("dug", dug);
        facts.addProperty("block", label);
        if (lowBench) facts.addProperty("stairs", stairSteps);
        // Broken but never picked up (it fell somewhere she could not reach): nothing gained, not worth repeating.
        int gained = self == null ? dug : carried(self) - carriedAtStart;
        facts.addProperty("gained", gained);
        if (self != null && gained <= 0) facts.addProperty("lyingAround", self.getWorld().getEntitiesByClass(net.minecraft.entity.ItemEntity.class,
            self.getBoundingBox().expand(8), item -> item.isAlive()).size());
        return dug > 0 ? Outcome.ok(gained > 0, facts) : Outcome.fail("target", "none_dug", facts);
    }

    private int carried(HerBody body) {
        if (garden != null) return body.hands.count(seedPlants ? Items.WHEAT_SEEDS : Items.LEAF_LITTER);
        if (kindling) return body.hands.count(Items.STICK);
        if (bedDye) return body.hands.count(this::flowerDrop);
        if (iron) return body.hands.count(Items.RAW_IRON);
        if (shallow) return body.hands.count(Mine::stoneDrop);
        if (seedPlants) return body.hands.count(Items.WHEAT_SEEDS);
        int total = 0;
        for (int slot = 0; slot < body.getInventory().size(); slot++) total += body.getInventory().getStack(slot).getCount();
        return total;
    }

    @Override
    public Outcome tick(HerBody body) {
        return switch (phase) {
            case WALK -> {
                // Seed 101, r22: from her doorstep every stone in sight was out of reach, and each search ran its
                // whole budget; she stood still "mining" from morning to night.
                if (body.navigator.searching() && ++searching > (flowers == null ? WALK_PATIENCE : WALK_PATIENCE * 3)) {
                    body.navigator.cancel();
                    unreachable++;
                    yield next(body);
                }
                Outcome step = body.navigator.tick();
                if (step.running()) yield step;
                if (step.failed()) { unreachable++; yield next(body); }
                unreachable = 0;
                yield beginDig(body);
            }
            case DIG -> {
                Outcome step = body.hands.tickDig();
                if (step.running()) yield step;
                if (step.status() == Outcome.Status.OK) dug++;
                // Pick up as she goes when the drops pile up.
                yield dug > 0 && (kindling || dug % 8 == 0) && dug < count ? collectThenContinue(body) : next(body);
            }
            case COLLECT -> {
                Outcome step = collect.tick(body);
                if (step.running()) yield step;
                yield finishing || dug >= count || tried.size() > 200 ? climbThenFinish(body) : next(body);
            }
            case RELOCATE -> {
                Outcome walk = body.navigator.tick();
                if (walk.running() || walk.failed()) yield walk;
                startedAt = body.getBlockPos();
                Outcome down = nextStair(body);
                yield down != null ? down : dug > 0 ? collectThenFinish(body) : Outcome.fail("target", "none_nearby");
            }
            case STAIR -> {
                if (body.hands.digging()) {
                    Outcome step = body.hands.tickDig();
                    if (step.running()) yield step;
                    if (step.status() == Outcome.Status.OK && stairCounts) dug++;
                    yield digStair(body);
                }
                if (body.navigator.active()) {
                    Outcome step = body.navigator.tick();
                    if (step.running()) yield step;
                    if (step.failed()) yield dug > 0 || shallow ? collectThenFinish(body) : Outcome.fail("target", "could_not_dig", Things.reason(body.hands.digRefusal));
                }
                yield afterStair(body);
            }
            case CLIMB -> afterClimb(body, climb.tick(body));
            case RETURN -> {
                var step = body.navigator.tick();
                if (step.running()) yield step;
                yield !step.failed() && body.navigator.feet().equals(startedAt) ? finish() : Outcome.fail("start", "stuck_in_pit");
            }
        };
    }

    private Outcome collectThenContinue(HerBody body) {
        phase = Phase.COLLECT;
        collect = gatherDrops();
        Outcome begun = collect.start(body);
        return begun.running() ? begun : next(body);
    }
}
