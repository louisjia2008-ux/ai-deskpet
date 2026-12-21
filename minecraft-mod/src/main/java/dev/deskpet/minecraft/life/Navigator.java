package dev.deskpet.minecraft.life;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.skills.Pen;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.PriorityQueue;
import java.util.Set;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.DoorBlock;
import net.minecraft.block.FenceGateBlock;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.fluid.FluidState;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;

/**
 * Walking search and waypoint following with ordinary player inputs. The search runs in slices
 * under a wall-clock budget each tick, so a long search never stalls the server.
 */
public final class Navigator {
    static final long SLICE_NANOS = 1_500_000L;
    private static final int MAX_EXPANSIONS = 24_000;
    private static final int RANGE = 160;
    /**
     * Falls of up to 3 blocks do not hurt. A drop of 4 or 5 costs her a heart at most and is how a player gets down
     * off a treetop or a ledge: allowed, but priced so that she only takes one when there is no other way (seed 22,
     * r18: she spawned on a tree's leaves, every way down was 4 blocks and she paced up there for three days).
     */
    static final int SAFE_DROP = 3, MAX_DROP = 5;
    private static final int MAX_REPLANS = 4;
    private static final int STALL_TICKS = 30;
    private static final int[][] DIRECTIONS = {{0, -1}, {-1, 0}, {1, 0}, {0, 1}, {-1, -1}, {1, -1}, {-1, 1}, {1, 1}};

    private record Node(BlockPos pos, Node previous, double cost, double score) {}
    private record Edge(BlockPos from, BlockPos to) {}

    private final HerBody body;
    private final PriorityQueue<Node> open = new PriorityQueue<>(Comparator.comparingDouble(Node::score)
        .thenComparing(Comparator.comparingDouble(Node::cost).reversed()).thenComparingLong(node -> node.pos().asLong()));
    private final Map<BlockPos, Double> bestCost = new HashMap<>();
    private final Set<Edge> blockedEdges = new HashSet<>();
    private final List<BlockPos> openedDoors = new ArrayList<>();
    private List<BlockPos> path = List.of();
    private ServerWorld world;
    private BlockPos origin;
    private BlockPos penExit, penGate;
    private BlockPos target;
    private double reach;
    private boolean active;
    private boolean searching;
    private boolean safeLanding;
    private Node bestPartial;
    private int ticks;
    private int tickLimit;
    private int expanded;
    private int replans;
    private int waypoint;
    private int stalledTicks;
    private int airborneTicks;
    private double closest;
    private long maxSliceNanos;
    /** Run instead of walk, e.g. while fleeing. Reset when a walk is cancelled. */
    public boolean sprint;
    private boolean exploring;
    private boolean findingWood;
    private final Map<BlockPos, Boolean> landings = new HashMap<>();
    private List<Vec3d> bears = List.of();
    private record Encounter(Vec3d at, long until) {}
    private final List<Encounter> pursuers = new ArrayList<>();
    private ServerWorld encounterWorld;
    private boolean needsTopFace;
    private java.util.function.Predicate<Vec3d> canPruneFrom;
    private BlockPos surveyOrigin;
    private BlockPos pastureDeparture;
    private List<BlockPos> pastureLosses = List.of();
    private int surveyRadius;
    private int surveyDepth;
    private java.util.function.Predicate<BlockPos> gardenRoute;
    private java.util.function.Predicate<BlockPos> allowedStep;
    private boolean recheckStep;

    Navigator(HerBody body) {
        this.body = body;
    }

    /** A patrol can still be on the way home after several detours. Bound
     * the extra cost in space and time, even if the same mob keeps moving. */
    public void rememberPursuit(List<net.minecraft.entity.Entity> threats) {
        forgetPursuits();
        var observed = threats.stream().filter(t -> Things.targeting(t, body) || body.canSee(t)).toList();
        long expires = body.getWorld().getTime() + (observed.size() >= 2 ? 4800 : 1200);
        for (var threat : observed) rememberEncounter(threat.getPos(), expires);
    }

    /** Keep the verified obstruction in the route cost after leaving by the other door. */
    public void rememberBlockade(BlockPos at) {
        forgetPursuits();
        rememberEncounter(Vec3d.ofCenter(at), body.getWorld().getTime() + 1200);
    }

    private void rememberEncounter(Vec3d at, long until) {
        for (int i = pursuers.size() - 1; i >= 0; --i) {
            var prior = pursuers.get(i);
            if (prior.at().squaredDistanceTo(at) >= 9) continue;
            until = Math.max(until, prior.until());
            pursuers.remove(i);
        }
        if (pursuers.size() >= 12) pursuers.remove(0);
        pursuers.add(new Encounter(at, until));
    }

    private void forgetPursuits() {
        if (encounterWorld != body.getWorld()) {
            pursuers.clear();
            encounterWorld = body.getWorld();
        }
        if (!pursuers.isEmpty()) {
            long now = encounterWorld.getTime();
            pursuers.removeIf(prior -> prior.until() <= now);
        }
    }

    // A cost, not a forbidden area. A narrow pass or the door itself can be
    // the only way home. Never slow the urgent first retreat.
    private double pursuitCost(BlockPos cell) {
        double nearest = 18 * 18;
        for (Encounter prior : pursuers)
            nearest = Math.min(nearest, cell.getSquaredDistanceFromCenter(prior.at().x, prior.at().y, prior.at().z));
        return (18 * 18 - nearest) / 36;
    }

    /** Walk until her eyes are within {@code reach} of the target block's centre, or onto it when reach is 0. */
    public Outcome start(BlockPos goal, double goalReach) {
        return start(goal, goalReach, false);
    }

    /** Constrain both the destination and intermediate stands on this leg. */
    public Outcome startPlacement(BlockPos goal, java.util.function.Predicate<BlockPos> allowed) {
        if (allowed == null) return start(goal, 0);
        if (!allowed.test(goal)) return Outcome.fail("target", "unsafe_stand");
        var walk = start(goal, 0);
        if (walk.running()) allowedStep = allowed;
        return walk;
    }

    /** Scout by a route she can climb back up. Ordinary travel can still drop off a ledge to escape. */
    public Outcome startExploring(BlockPos goal, double goalReach) {
        return start(goal, goalReach, true);
    }

    /** A reversible walk to the bank, keeping the actual path on dry ground too. */
    public Outcome startDryWalk(BlockPos goal) {
        return startChecked(goal, 0, true, p -> body.getWorld().getFluidState(p).isEmpty());
    }

    /** Recheck the chosen step just before moving. A lava flow can arrive after the search. */
    public Outcome startChecked(BlockPos goal, double reach, boolean scout, java.util.function.Predicate<BlockPos> allowed) {
        if (reach == 0 && !allowed.test(goal)) return Outcome.fail("target", "unsafe_stand");
        var walk = start(goal, reach, scout);
        if (walk.running()) {
            allowedStep = allowed;
            recheckStep = true;
        }
        return walk;
    }

    /** Only a first timber search can step down a low natural ledge onto verified open ground. */
    public Outcome startForWood(BlockPos goal, double goalReach) {
        Outcome walk = startExploring(goal, goalReach);
        findingWood = walk.running();
        return walk;
    }

    /** For a low crown the approach may end at the first prunable leaf
     * on the line to the trunk. Interaction still uses her real eye position. */
    public Outcome startForTrunk(BlockPos goal, java.util.function.Predicate<Vec3d> prune) {
        var walk = start(goal, 3.45);
        if (walk.running()) canPruneFrom = prune;
        return walk;
    }

    /** A last, short way off a tangle of roots to known dry ground. */
    public Outcome startLanding(BlockPos goal) {
        Outcome walk = start(goal, 0);
        safeLanding = walk.running();
        return walk;
    }

    /** A click on the side of a block does not work for a hoe or a seed. */
    public Outcome startForTopFace(BlockPos goal, double goalReach, boolean scout) {
        return start(goal, goalReach, scout, true);
    }

    private Outcome start(BlockPos goal, double goalReach, boolean scout) {
        return start(goal, goalReach, scout, false);
    }

    private Outcome start(BlockPos goal, double goalReach, boolean scout, boolean topFace) {
        return start(goal, goalReach, scout, topFace, null, 0);
    }

    /** The bounds of a surface search apply to the walk and every replan, not just the destination. */
    public Outcome startSurface(BlockPos goal, double goalReach, BlockPos centre, int radius) {
        return start(goal, goalReach, true, false, centre, radius);
    }

    /** A starving gardener must stay on her ridge, including every replan.
     * Check the path before taking its first step. */
    public Outcome startGarden(BlockPos goal, double reach, boolean topFace, BlockPos home, java.util.function.Predicate<BlockPos> safe) {
        var walk = start(goal, reach, true, topFace, home, 20, 2);
        if (walk.running()) gardenRoute = safe;
        return walk;
    }

    /** Only the descent and exit of the bounded quarry have a deeper floor.
     * Keep ordinary surface surveys, hunts and gathering at six blocks. */
    public Outcome startQuarryStep(BlockPos goal, BlockPos lip) {
        return start(goal, 0, true, false, lip, 12, 12);
    }

    /** Keep the elevation of the original departure through every leg and
     * replan. A route to a pasture must never take a shortcut down a cave. */
    public Outcome startPasture(BlockPos goal, double goalReach, BlockPos departure) {
        return startPasture(goal, goalReach, departure, List.of());
    }

    public Outcome startHerd(BlockPos goal, double reach, BlockPos departure, List<BlockPos> avoid, java.util.function.Predicate<BlockPos> outside) {
        var walk = startPasture(goal, reach, departure, avoid);
        // Dry banks alone do not guarantee a safe return. Avoid swimming for an optional herd trip.
        if (walk.running()) allowedStep = p -> world.getFluidState(p).isEmpty()
            && world.getFluidState(p.down()).isEmpty() && outside.test(p);
        return walk;
    }

    public Outcome startPasture(BlockPos goal, double goalReach, BlockPos departure, List<BlockPos> avoid) {
        var walk = startAvoiding(goal, goalReach, true, avoid);
        if (walk.running()) pastureDeparture = departure.toImmutable();
        return walk;
    }

    /** The last leg home may pass under her roof. Keep the known danger
     * cells without applying the open-pasture rule to her destination. */
    public Outcome startAvoiding(BlockPos goal, double goalReach, boolean scout, List<BlockPos> avoid) {
        var walk = scout ? startExploring(goal, goalReach) : start(goal, goalReach);
        if (walk.running()) pastureLosses = List.copyOf(avoid);
        return walk;
    }

    private static double horizontalSquare(BlockPos a, BlockPos b) {
        double x = (double) a.getX() - b.getX(), z = (double) a.getZ() - b.getZ();
        return x * x + z * z;
    }

    private Outcome start(BlockPos goal, double goalReach, boolean scout, boolean topFace, BlockPos centre, int radius) {
        return start(goal, goalReach, scout, topFace, centre, radius, 6);
    }

    private Outcome start(BlockPos goal, double goalReach, boolean scout, boolean topFace, BlockPos centre, int radius, int depth) {
        cancel();
        surveyOrigin = centre;
        gardenRoute = null;
        pastureDeparture = null;
        pastureLosses = List.of();
        surveyRadius = radius;
        surveyDepth = depth;
        exploring = scout;
        findingWood = false;
        safeLanding = false;
        needsTopFace = topFace;
        world = body.getWorld();
        forgetPursuits();
        target = goal.toImmutable();
        reach = goalReach;
        ticks = 0; expanded = 0; replans = 0; maxSliceNanos = 0; airborneTicks = 0;
        blockedEdges.clear();
        if (!loaded(world, target)) return Outcome.fail("environment", "target_unloaded", facts());
        if (Math.abs(target.getX() - body.getBlockX()) > RANGE || Math.abs(target.getZ() - body.getBlockZ()) > RANGE)
            return Outcome.fail("target", "too_far", facts());
        if (reach <= 0 && !canStand(world, target)) return Outcome.fail("target", "goal_not_standable", facts());
        BlockPos here = feet();
        if (isGoal(here) && body.isOnGround()) return Outcome.ok(false);
        var pen = Pen.of(body);
        penExit = null;
        if (pen != null && pen.covers(here) && !pen.covers(target) && !pen.animals(world).isEmpty()) {
            penExit = pen.at(0, 1);
            penGate = pen.gate();
        }
        active = true;
        return beginSearch();
    }

    public boolean active() { return active; }

    /** Still working out a way, not walking yet. */
    public boolean searching() { return active && searching; }

    public void cancel() {
        canPruneFrom = null;
        gardenRoute = null;
        allowedStep = null;
        recheckStep = false;
        if (active) body.stopMovement();
        sprint = false;
        active = false;
        searching = false;
        open.clear();
        bestCost.clear();
    }

    public Outcome tick() {
        if (!active) return Outcome.fail("interrupted", "not_walking");
        if (body.isRemoved() || !body.isAlive() || body.getWorld() != world) { cancel(); return Outcome.fail("interrupted", "body_unavailable"); }
        if (++ticks > tickLimit) { cancel(); return Outcome.fail("target", "tick_limit", facts()); }
        if (searching) {
            long start = System.nanoTime();
            Outcome outcome = searchSlice(start);
            maxSliceNanos = Math.max(maxSliceNanos, System.nanoTime() - start);
            return outcome;
        }
        return follow();
    }

    public double maxSliceMillis() { return maxSliceNanos / 1_000_000.0; }

    private JsonObject facts() {
        var facts = new JsonObject();
        if (target != null) { facts.addProperty("x", target.getX()); facts.addProperty("y", target.getY()); facts.addProperty("z", target.getZ()); }
        facts.addProperty("expanded", expanded);
        facts.addProperty("replans", replans);
        return facts;
    }

    /** The walkable cell above a floor, including mud and farmland. Vanilla
     * block coordinates put the player *in* a slightly short support block. */
    public BlockPos feet() {
        Vec3d pos = body.getPos();
        BlockPos cell = BlockPos.ofFloored(pos.x, pos.y + 0.2, pos.z);
        if (!(body.getWorld() instanceof ServerWorld here) || passable(here, cell) || canStand(here, cell)) return cell;
        // Pressed against a fence or a wall her centre can be inside its cell while her body stands beside it
        // (again 1283132139 day 5, blind 440444778 day 21: the north side of her pen's corner post). Count her as
        // standing in the open cell her body overlaps, or every walk starts inside the fence and fails.
        var box = body.getBoundingBox();
        BlockPos best = null;
        double nearest = Double.POSITIVE_INFINITY;
        for (int dx = -1; dx <= 1; dx++) for (int dz = -1; dz <= 1; dz++) {
            if (dx == 0 && dz == 0) continue;
            BlockPos side = cell.add(dx, 0, dz);
            if (box.maxX <= side.getX() || box.minX >= side.getX() + 1 || box.maxZ <= side.getZ() || box.minZ >= side.getZ() + 1) continue;
            if (!canStand(here, side)) continue;
            double d = side.toBottomCenterPos().squaredDistanceTo(pos.x, side.getY(), pos.z);
            if (d < nearest) { nearest = d; best = side; }
        }
        return best != null ? best : cell;
    }

    private boolean isGoal(BlockPos cell) {
        // A scouting radius must not turn swimming just offshore into a successful landing.
        if (exploring && (!world.getFluidState(cell).isEmpty() || !canStand(world, cell))) return false;
        if (reach <= 0) return cell.equals(target);
        double dx = cell.getX() + 0.5 - (target.getX() + 0.5);
        double dy = cell.getY() + 1.62 - (target.getY() + 0.5);
        double dz = cell.getZ() + 0.5 - (target.getZ() + 0.5);
        if (dx * dx + dy * dy + dz * dz > reach * reach) return false;
        if (!needsTopFace) return inView(cell) || canPruneFrom != null
            && canPruneFrom.test(cell.toBottomCenterPos().add(0, body.getStandingEyeHeight(), 0));
        if (!canStand(world, cell) || !world.getFluidState(cell).isEmpty()) return false;
        Vec3d eyes = cell.equals(feet()) ? body.getEyePos() : cell.toBottomCenterPos().add(0, 1.62, 0);
        return body.hands.visibleFrom(eyes, target, Direction.UP) != null;
    }

    /**
     * A block she walks up to in order to use it (a furnace, a chest) must be in view from where she stops, not
     * behind a wall: in reach of her furnace from outside her hut she can neither see nor open it.
     */
    private boolean inView(BlockPos cell) {
        BlockState state = world.getBlockState(target);
        if (state.isAir() || state.getOutlineShape(world, target).isEmpty()) return true;
        Vec3d eyes = new Vec3d(cell.getX() + 0.5, cell.getY() + 1.62, cell.getZ() + 0.5);
        Vec3d centre = Vec3d.ofCenter(target);
        for (Vec3d point : new Vec3d[]{centre, centre.add(0, 0.45, 0), centre.add(0.45, 0, 0), centre.add(-0.45, 0, 0), centre.add(0, 0, 0.45), centre.add(0, 0, -0.45)}) {
            var hit = world.raycast(new net.minecraft.world.RaycastContext(eyes, point, net.minecraft.world.RaycastContext.ShapeType.OUTLINE,
                net.minecraft.world.RaycastContext.FluidHandling.NONE, body));
            if (hit.getType() == net.minecraft.util.hit.HitResult.Type.MISS || hit.getBlockPos().equals(target)) return true;
        }
        return false;
    }

    private Outcome beginSearch() {
        BlockPos start = feet();
        if (!canStand(world, start) && !canSwim(world, start)) {
            BlockPos surface = surfaceAbove(world, start);
            if (canStand(world, start.down())) start = start.down();
            else if (surface != null) start = surface;
            else if (!body.isOnGround() && !body.isTouchingWater() && airborneTicks++ < 30) {
                // Mid-jump or falling: plan from where she lands.
                searching = true; open.clear(); bestCost.clear(); return Outcome.RUNNING;
            } else if (!body.isOnGround()) { cancel(); return Outcome.fail("start", "start_not_standable", facts()); }
            // Otherwise she is standing here, on deep snow, a slab or a bed, whatever the cell looks like: start from it
            // (seed 33, r16: stuck on a snowy mountain top at dusk, every walk refused, killed there).
        }
        origin = start;
        landings.clear();
        observeBears();
        body.stopMovement();
        open.clear(); bestCost.clear();
        bestCost.put(start, 0.0);
        bestPartial = null;
        open.add(new Node(start, null, 0.0, 1.2 * heuristic(start)));
        searching = true;
        double distance = Math.sqrt(start.getSquaredDistance(target));
        tickLimit = Math.max(tickLimit, ticks + 200 + (int) (distance * 30));
        return Outcome.RUNNING;
    }

    private Outcome searchSlice(long start) {
        if (open.isEmpty() && bestCost.isEmpty()) return beginSearch();
        while (System.nanoTime() - start < SLICE_NANOS) {
            Node node = open.poll();
            if (node == null || expanded >= MAX_EXPANSIONS) {
                cancel();
                return Outcome.fail("target", node == null ? "no_path" : "search_limit", facts());
            }
            if (node.cost() > bestCost.getOrDefault(node.pos(), Double.POSITIVE_INFINITY)) continue;
            if (isGoal(node.pos())) {
                List<BlockPos> route = new ArrayList<>();
                for (Node step = node; step != null; step = step.previous()) route.add(step.pos());
                Collections.reverse(route);
                path = route;
                waypoint = route.size() > 1 ? 1 : 0;
                stalledTicks = 0;
                closest = Double.POSITIVE_INFINITY;
                searching = false;
                tickLimit = Math.max(tickLimit, ticks + 100 + route.size() * 25);
                return Outcome.RUNNING;
            }
            expanded++;
            for (int[] offset : DIRECTIONS) {
                BlockPos next = neighbor(node.pos(), offset[0], offset[1]);
                if (next == null || blockedEdges.contains(new Edge(node.pos(), next))) continue;
                if (exploring && next.getY() < node.pos().getY()
                    && !node.pos().equals(step(world, next, -offset[0], -offset[1]))
                    && !canStepOffLedge(node.pos(), next)) continue;
                double cost = node.cost() + (offset[0] == 0 || offset[1] == 0 ? 1.0 : Math.sqrt(2));
                cost += 0.5 * Math.abs(next.getY() - node.pos().getY());
                int hurtingDrop = node.pos().getY() - next.getY() - SAFE_DROP;
                if (hurtingDrop > 0) {
                    // Hurt already: no jump that hurts more, she could not take the next blow.
                    if (body.getHealth() - hurtingDrop < 10) continue;
                    cost += 12.0 * hurtingDrop;
                }
                cost += cellCost(world, next);
                // Approach the gate sideways so she doesn't shove a follower straight back out.
                if (!sprint && next.equals(penExit) && node.pos().getSquaredDistance(penGate) > 2) cost += 5;
                if (!sprint && !pursuers.isEmpty()) cost += pursuitCost(next);
                if (!bears.isEmpty() && !sprint) {
                    double clearance = bearDistanceSquared(next);
                    // Permit a way out if she is already too close.
                    if (clearance < 81 && clearance < bearDistanceSquared(node.pos())) continue;
                    if (clearance < 144) cost += (144 - clearance) / 8;
                }
                if (cost >= bestCost.getOrDefault(next, Double.POSITIVE_INFINITY)) continue;
                bestCost.put(next, cost);
                open.add(new Node(next, node, cost, cost + 1.2 * heuristic(next)));
            }
        }
        return Outcome.RUNNING;
    }

    private boolean canStepOffLedge(BlockPos from, BlockPos landing) {
        if (!findingWood || from.getY() - landing.getY() > SAFE_DROP || body.getHealth() < 14
            || from.getSquaredDistance(origin) > 16 * 16 || !canStand(world, landing)
            || !world.getFluidState(landing).isEmpty() || !world.getFluidState(landing.down()).isEmpty()) return false;
        var support = world.getBlockState(from.down());
        if (!support.isIn(BlockTags.LEAVES) && !support.isIn(BlockTags.LOGS)
            && !support.isOf(Blocks.MANGROVE_ROOTS) && !support.isOf(Blocks.MUDDY_MANGROVE_ROOTS)
            && !support.isIn(BlockTags.BASE_STONE_OVERWORLD) && !support.isIn(BlockTags.DIRT)
            && !support.isOf(Blocks.SAND) && !support.isOf(Blocks.RED_SAND)
            && !support.isOf(Blocks.SANDSTONE) && !support.isOf(Blocks.RED_SANDSTONE)
            && !support.isIn(BlockTags.TERRACOTTA)) return false;
        if (OwnerBlocks.isKept(from.down()) || OwnerBlocks.nearPlacement(from.down())) return false;
        // A landing under leaves or roots can still lead out. Require the route
        // from there to reach daylight on dry, reversible steps.
        return landings.computeIfAbsent(landing, this::hasDryExit);
    }

    private boolean hasDryExit(BlockPos landing) {
        if (inTrench(world, landing)) return false;
        var seen = new HashSet<BlockPos>();
        var queue = new java.util.ArrayDeque<BlockPos>();
        queue.add(landing);
        seen.add(landing);
        while (!queue.isEmpty() && seen.size() < 220) {
            BlockPos cell = queue.poll();
            if (cell.getY() >= landing.getY() - 2 && (world.isSkyVisible(cell.up()) || underLeavesOnly(world, cell))
                && Math.max(Math.abs(cell.getX() - landing.getX()), Math.abs(cell.getZ() - landing.getZ())) >= 6
                && !inTrench(world, cell)) return true;
            for (int[] d : DIRECTIONS) {
                BlockPos next = step(world, cell, d[0], d[1]);
                if (next == null || seen.contains(next) || !world.getFluidState(next).isEmpty()
                    || !world.getFluidState(next.down()).isEmpty() || !canStand(world, next)) continue;
                if (!cell.equals(step(world, next, -d[0], -d[1]))) continue;
                seen.add(next);
                queue.add(next);
            }
        }
        return false;
    }

    private double heuristic(BlockPos position) {
        double horizontal = Math.hypot(position.getX() - target.getX(), position.getZ() - target.getZ());
        return Math.max(0, horizontal - Math.max(0, reach - 1)) + 0.2 * Math.abs(position.getY() - target.getY());
    }

    private BlockPos neighbor(BlockPos from, int dx, int dz) {
        BlockPos side = from.add(dx, 0, dz);
        if (Math.abs(side.getX() - origin.getX()) > RANGE || Math.abs(side.getZ() - origin.getZ()) > RANGE) return null;
        BlockPos next = step(world, from, dx, dz);
        if (safeLanding && next != null) {
            if (next.getY() < origin.getY() - 6 || next.getSquaredDistance(origin) > 48 * 48) return null;
            if (from.getY() - next.getY() > SAFE_DROP) {
                // The top water cell of a deep pond is one block lower than
                // its bank. Never step off into shallow or waterlogged roots.
                BlockPos below = next.down();
                if (from.getY() - next.getY() != SAFE_DROP + 1 || !canSwim(world, next)
                    || !world.getFluidState(next).isStill() || !world.getFluidState(below).isIn(FluidTags.WATER)
                    || !world.getBlockState(below).getCollisionShape(world, below).isEmpty()) return null;
            }
        }
        if (pastureDeparture != null && next != null && next.getY() < pastureDeparture.getY() - 3
            && (next.getY() < target.getY() - 4 || !underLeavesOnly(world, next.up()))) return null;
        // A fall can put her inside a remembered valley. Permit every
        // step away from its centre on both the outward and return legs.
        if (next != null && !pastureLosses.isEmpty()) for (var loss : pastureLosses) {
            double after = horizontalSquare(next, loss);
            if (after < 20 * 20 && after < horizontalSquare(from, loss)) return null;
        }
        if (next != null && allowedStep != null && !allowedStep.test(next)) return null;
        if (next != null && gardenRoute != null && (next.getY() > surveyOrigin.getY() + 2 || !gardenRoute.test(next))) return null;
        if (surveyOrigin != null && next != null && (next.getY() < surveyOrigin.getY() - surveyDepth
            || Math.abs(next.getX() - surveyOrigin.getX()) > surveyRadius + 3
            || Math.abs(next.getZ() - surveyOrigin.getZ()) > surveyRadius + 3)) return null;
        return next;
    }

    /** Nothing over her but leaves: a forest floor is open ground, though no sky light reaches it. */
    static boolean underLeavesOnly(ServerWorld world, BlockPos cell) {
        return world.getTopY(net.minecraft.world.Heightmap.Type.MOTION_BLOCKING_NO_LEAVES, cell.getX(), cell.getZ()) <= cell.getY();
    }

    /**
     * Whether she can walk away from here: somewhere at least {@code distance} blocks off under open sky, or
     * more ground than {@code budget} cells (no small enclosure is that big) with open sky somewhere on it. False
     * in a pit she cannot climb out of, a walled-in hollow, or a cave with no way up, however big: seed 22, r19
     * fled from a creeper into a great cave under a hill, counted its floor as open ground and spent three days
     * down there trying to build her hut on the hilltop 30 blocks above.
     */
    public static boolean canLeave(ServerWorld world, BlockPos feet, int distance, int budget) {
        var seen = new java.util.HashSet<BlockPos>();
        var queue = new java.util.ArrayDeque<BlockPos>();
        queue.add(feet);
        seen.add(feet);
        // Under the open sky, but only ever along the floor of a ravine: a lot of ground, none of it a way out.
        boolean open = false;
        while (!queue.isEmpty()) {
            if (seen.size() >= budget) return open;
            BlockPos cell = queue.poll();
            // The search budget can run out underground after passing a skylight or a pool far below.
            // Require the same walkable exit height even when we stop counting early.
            if (cell.getY() >= feet.getY() - 1 && canStand(world, cell)
                && (world.isSkyVisible(cell.up()) || underLeavesOnly(world, cell)) && !inTrench(world, cell)
                && !aloftOnLeaves(world, cell)) {
                open = true;
                if (Math.max(Math.abs(cell.getX() - feet.getX()), Math.abs(cell.getZ() - feet.getZ())) >= distance) return true;
            }
            for (int[] d : DIRECTIONS) {
                BlockPos next = step(world, cell, d[0], d[1]);
                if (next != null && seen.add(next)) queue.add(next);
            }
        }
        return false;
    }

    /**
     * Standing up in a tree, on its leaves or the top of its trunk, well above the real ground: a jungle canopy
     * can be wide enough to walk about on, but none of it is a way out (blind9 1191325721: a day and a night on
     * one, until a phantom knocked her off). A bush, a hedge or a stump at ground level is not aloft.
     */
    static boolean aloftOnLeaves(ServerWorld world, BlockPos cell) {
        BlockState support = world.getBlockState(cell.down());
        boolean leaf = support.isIn(BlockTags.LEAVES) && support.contains(net.minecraft.block.LeavesBlock.PERSISTENT)
            && !support.get(net.minecraft.block.LeavesBlock.PERSISTENT);
        if (!leaf && !support.isIn(BlockTags.LOGS)) return false;
        BlockPos below = cell.down();
        for (int depth = 1; depth <= SAFE_DROP + 1; depth++, below = below.down()) {
            BlockState state = world.getBlockState(below);
            boolean tree = state.isIn(BlockTags.LEAVES) || state.isIn(BlockTags.LOGS) || state.isOf(Blocks.VINE)
                || state.getCollisionShape(world, below).isEmpty();
            if (!tree || !world.getFluidState(below).isEmpty()) return false;
        }
        return true;
    }

    /** A goal this close (sideways, each way) that a search of {@code budget} cells has not reached is out of walking reach. */
    static final int NEAR_GOAL = 24;

    /**
     * Whether walking from {@code feet} gets her within {@code reach} blocks sideways of {@code goal}, at about its
     * height (the foot of the cliff her hut stands on is not home). No when everything she can walk to is a small
     * closed piece of land without the goal in it (seed 33, r26: a dell under cliffs 40 blocks from her hut, 749
     * cells; she could walk about in it, so she did not count as trapped, and spent three days in it unable to get
     * home to her bed). More ground than {@code budget} cells counts as yes (open country, not a closed hollow: the
     * walk itself will find the way), unless the goal is within {@link #NEAR_GOAL} blocks.
     */
    public static boolean reaches(ServerWorld world, BlockPos feet, BlockPos goal, int reach, int budget) {
        return reaches(world, feet, goal, reach, budget, false);
    }

    /** Deep under a known home, an unloaded neighbour or a wide cave is not proof of an exit. */
    public static boolean reachesKnown(ServerWorld world, BlockPos feet, BlockPos goal, int reach, int budget) {
        return reaches(world, feet, goal, reach, budget, true);
    }

    private static boolean reaches(ServerWorld world, BlockPos feet, BlockPos goal, int reach, int budget, boolean confirmed) {
        var seen = new java.util.HashSet<BlockPos>();
        var queue = new java.util.ArrayDeque<BlockPos>();
        queue.add(feet);
        seen.add(feet);
        int highest = feet.getY();
        while (!queue.isEmpty()) {
            BlockPos cell = queue.poll();
            highest = Math.max(highest, cell.getY());
            if (Math.abs(cell.getX() - goal.getX()) <= reach && Math.abs(cell.getZ() - goal.getZ()) <= reach
                && Math.abs(cell.getY() - goal.getY()) <= 3) return true;
            // Searched that much ground without getting near: open country, so yes, unless the goal is close by. A
            // walk to somewhere that close does not need thousands of cells: she is below a cliff it stands on
            // (acceptance 4, 33-1: her hut 9 blocks off and 14 up, she wandered under it all afternoon until dusk).
            // A large cave or ravine floor far below the last safe surface is no evidence of a way up.
            if (seen.size() >= budget) return !confirmed && highest >= goal.getY() - 8
                && (Math.abs(feet.getX() - goal.getX()) > NEAR_GOAL || Math.abs(feet.getZ() - goal.getZ()) > NEAR_GOAL);
            for (int[] d : DIRECTIONS) {
                // Ground not loaded yet: unknown, not a wall.
                if (!loaded(world, cell.add(d[0], 0, d[1]))) {
                    if (!confirmed) return true;
                    continue;
                }
                BlockPos next = step(world, cell, d[0], d[1]);
                if (next != null && seen.add(next)) queue.add(next);
            }
        }
        return false;
    }

    /**
     * Walls of ground rising well above her on two opposite sides: the floor of a ravine or a deep cut, open to the
     * sky yet no way out. A wall is three columns in a row solid from her feet to four up (not one tree trunk). Looks
     * at the blocks themselves, not the height map, which counts a ceiling (a test area's barrier roof) as ground.
     */
    static boolean inTrench(ServerWorld world, BlockPos feet) {
        return wall(world, feet, Direction.NORTH) && wall(world, feet, Direction.SOUTH)
            || wall(world, feet, Direction.EAST) && wall(world, feet, Direction.WEST);
    }

    private static boolean wall(ServerWorld world, BlockPos feet, Direction side) {
        int run = 0;
        for (int out = 1; out <= 10; out++) {
            BlockPos column = feet.offset(side, out);
            boolean high = true;
            for (int up = 0; up <= 3 && high; up++) high = world.getBlockState(column.up(up)).isSolidBlock(world, column.up(up));
            run = high ? run + 1 : 0;
            if (run >= 3) return true;
        }
        return false;
    }

    /** The cell one walking step from {@code from}, or null when she cannot step that way. */
    public static BlockPos step(ServerWorld world, BlockPos from, int dx, int dz) {
        BlockPos side = from.add(dx, 0, dz);
        if (!loaded(world, side)) return null;
        boolean diagonal = dx != 0 && dz != 0;
        if (diagonal) {
            BlockPos sideX = from.add(dx, 0, 0), sideZ = from.add(0, 0, dz);
            if (isDoorway(world, from) || isDoorway(world, side)) return null;
            if (!standOrSwim(world, sideX) || !standOrSwim(world, sideZ) || isDoorway(world, sideX) || isDoorway(world, sideZ)) return null;
            return standOrSwim(world, side) ? side : null;
        }
        Direction direction = Direction.fromVector(dx, 0, dz, null);
        if ((isDoorway(world, from) && !alongDoorway(world, from, direction))
            || (isDoorway(world, side) && !alongDoorway(world, side, direction))) return null;
        if (canStand(world, side) || canSwim(world, side)) return side;
        if (!passable(world, side)) {
            // The top of a fence is 1.5 blocks up. A normal jump from the yard cannot get over it.
            if (world.getBlockState(side).isIn(BlockTags.FENCES)) return null;
            // One block up: needs headroom for the jump.
            return clear(world, from.up(2)) && clear(world, side.up(2)) && canStand(world, side.up()) && !isDoorway(world, side.up()) ? side.up() : null;
        }
        if (!passable(world, side.up())) return null;
        for (int fall = 1; fall <= MAX_DROP; fall++) {
            BlockPos landing = side.down(fall);
            if (!passable(world, landing)) return null;
            if (canStand(world, landing) || canSwim(world, landing)) return landing;
        }
        return null;
    }

    /** A cell she can stand in: room for her body, and a floor she won't sink through or get hurt by. */
    public static boolean canStand(ServerWorld world, BlockPos feet) {
        if (!loaded(world, feet) || world.isOutOfHeightLimit(feet.down()) || world.isOutOfHeightLimit(feet.up())
            || !world.getWorldBorder().contains(feet) || !passable(world, feet.up())) return false;
        if (!world.getFluidState(feet.up()).isEmpty()) return false; // head under water
        // A thin floor in her own cell (a lily pad, a carpet, a layer of snow): she stands on top of it.
        if (!passable(world, feet)) {
            // A wool carpet raises her feet by only 1/16. Even under the two-block
            // ceiling of her hut there is room to walk upright. Slabs do not fit.
            boolean rug = world.getBlockState(feet).isIn(BlockTags.WOOL_CARPETS);
            return thinFloor(world, feet) && (rug || clear(world, feet.up(2))) && !besideDanger(world, feet);
        }
        BlockPos below = feet.down();
        BlockState floor = world.getBlockState(below);
        if (!floor.getFluidState().isEmpty() || hurts(floor)) return false;
        var shape = floor.getCollisionShape(world, below);
        if (shape.isEmpty() || shape.getMax(Direction.Axis.Y) < 0.8) return false;
        if (besideDanger(world, feet)) return false;
        return world.getFluidState(feet).isEmpty() || world.getFluidState(feet).isIn(FluidTags.WATER);
    }

    private static boolean besideDanger(ServerWorld world, BlockPos feet) {
        for (Direction side : Direction.Type.HORIZONTAL) {
            BlockState beside = world.getBlockState(feet.offset(side));
            if (beside.isOf(Blocks.CACTUS) || beside.getFluidState().isIn(FluidTags.LAVA)) return true;
        }
        return false;
    }

    /**
     * A block she stands on top of inside its own cell: solid, and low enough that her feet (see {@link #feet}, 0.2
     * above where she stands) are still in this cell: deep snow, a slab, a bed, a carpet. Higher than 0.8 and her
     * feet are in the cell above, where the block is an ordinary floor.
     */
    static boolean thinFloor(ServerWorld world, BlockPos cell) {
        BlockState block = world.getBlockState(cell);
        if (hurts(block) || block.getFluidState().isIn(FluidTags.LAVA) || isOpenable(block)) return false;
        var shape = block.getCollisionShape(world, cell);
        return !shape.isEmpty() && shape.getMax(Direction.Axis.Y) < 0.8;
    }

    /**
     * Swimming at the surface: water here, open air above for her head. Slower than walking and she can't
     * work or rest there, so routes prefer land; but a river or a lake is no longer a wall.
     */
    public static boolean canSwim(ServerWorld world, BlockPos cell) {
        if (!loaded(world, cell) || world.isOutOfHeightLimit(cell.up()) || !world.getWorldBorder().contains(cell)) return false;
        BlockState water = world.getBlockState(cell);
        if (!water.getFluidState().isIn(FluidTags.WATER) || !water.getCollisionShape(world, cell).isEmpty()) return false;
        return passable(world, cell.up()) && world.getFluidState(cell.up()).isEmpty();
    }

    static boolean standOrSwim(ServerWorld world, BlockPos cell) {
        return canStand(world, cell) || canSwim(world, cell);
    }

    /** The surface cell above her when she is under water (a few blocks at most). */
    static BlockPos surfaceAbove(ServerWorld world, BlockPos feet) {
        for (int up = 0; up <= 4; up++) {
            BlockPos cell = feet.up(up);
            if (canSwim(world, cell)) return cell;
            if (!world.getFluidState(cell).isIn(FluidTags.WATER)) return null;
        }
        return null;
    }

    /** The nearest dry place to stand, by swimming and walking from here; null when none within {@code budget} cells. */
    public static BlockPos nearestLand(ServerWorld world, BlockPos feet, int budget) {
        return nearestLand(world, feet, budget, pos -> true);
    }

    /** Closest reachable patch of dry ground meeting an additional constraint, without digging. */
    public static BlockPos nearestLand(ServerWorld world, BlockPos feet, int budget, java.util.function.Predicate<BlockPos> accept) {
        return nearestLand(world, feet, budget, true, accept);
    }

    /** A shelter should be reachable over land even on a steep coast at night. */
    public static BlockPos nearestLand(ServerWorld world, BlockPos feet, int budget, boolean allowWater,
                                       java.util.function.Predicate<BlockPos> accept) {
        return nearestLand(world, feet, budget, allowWater, false, accept);
    }

    /** A field needs a walk in both directions, including from the very first ledge. */
    public static BlockPos nearestDryRoundTrip(ServerWorld world, BlockPos feet, int budget,
                                               java.util.function.Predicate<BlockPos> accept) {
        return nearestLand(world, feet, budget, false, true, accept);
    }

    private static BlockPos nearestLand(ServerWorld world, BlockPos feet, int budget, boolean allowWater, boolean roundTrip,
                                        java.util.function.Predicate<BlockPos> accept) {
        BlockPos start = canStand(world, feet) || canSwim(world, feet) ? feet : surfaceAbove(world, feet);
        if (start == null) return null;
        var seen = new java.util.HashSet<BlockPos>();
        var queue = new java.util.ArrayDeque<BlockPos>();
        queue.add(start);
        seen.add(start);
        while (!queue.isEmpty() && seen.size() < budget) {
            BlockPos cell = queue.poll();
            if (canStand(world, cell) && world.getFluidState(cell).isEmpty() && accept.test(cell)) return cell;
            for (int[] d : DIRECTIONS) {
                BlockPos next = step(world, cell, d[0], d[1]);
                if (next == null || (!allowWater && !world.getFluidState(next).isEmpty())) continue;
                if (roundTrip && next.getY() != cell.getY() && !cell.equals(step(world, next, -d[0], -d[1]))) continue;
                if (seen.add(next)) queue.add(next);
            }
        }
        return null;
    }

    /**
     * Where to run: of the places she can actually walk or swim to from here (within {@code radius} blocks and
     * {@code budget} cells), the one furthest from every threat, never by way of a cell within 2.5 blocks of one (or nearer than she is now, when one is already that close).
     * Water counts as 6 blocks closer: a bear or a drowned is faster there than she is. Null when nowhere is at
     * least 3 blocks further from them than where she stands. Picking a spot from the map ahead of her and
     * hoping a way there existed sent her at the same unreachable spot over and over (seed 20261209, r17: a
     * polar bear killed her twice while she worked out ways across a frozen sea).
     */
    public static BlockPos escape(ServerWorld world, BlockPos feet, List<Vec3d> threats, int radius, int budget, java.util.Set<BlockPos> avoid) {
        return escape(world, feet, threats, radius, budget, avoid, false);
    }

    /** At the end of a run, a short last step along the bank may be all that is left.
     * Keep the original threshold for entering or crossing water. */
    public static BlockPos escape(ServerWorld world, BlockPos feet, List<Vec3d> threats, int radius, int budget,
                                  java.util.Set<BlockPos> avoid, boolean continuing) {
        BlockPos start = canStand(world, feet) || canSwim(world, feet) ? feet
            : canStand(world, feet.down()) ? feet.down() : java.util.Objects.requireNonNullElse(surfaceAbove(world, feet), feet);
        var seen = new java.util.HashSet<BlockPos>();
        var queue = new java.util.ArrayDeque<BlockPos>();
        queue.add(start);
        seen.add(start);
        double from = threatDistance(start, threats);
        boolean startSwimming = !canStand(world, start) || !world.getFluidState(start).isEmpty();
        BlockPos best = null;
        BlockPos bank = null;
        double bankScore = from + (continuing && !startSwimming ? 1 : 3);
        double bestScore = from + 3;
        while (!queue.isEmpty() && seen.size() < budget) {
            BlockPos cell = queue.poll();
            boolean swimming = !canStand(world, cell) || !world.getFluidState(cell).isEmpty();
            double score = threatDistance(cell, threats) - (swimming ? 6 : 0);
            if (!swimming && score > bankScore && !avoid.contains(cell)) { bank = cell; bankScore = score; }
            // From dry land, never run into water: she is slow there, and a drowned is at home in it.
            if (score > bestScore && !avoid.contains(cell) && !(swimming && !startSwimming)) { best = cell; bestScore = score; }
            for (int[] d : DIRECTIONS) {
                BlockPos next = step(world, cell, d[0], d[1]);
                if (next == null || Math.max(Math.abs(next.getX() - start.getX()), Math.abs(next.getZ() - start.getZ())) > radius) continue;
                if (threatDistance(next, threats) < Math.min(2.5, from) || !seen.add(next)) continue;
                queue.add(next);
            }
        }
        // Standing in a one-block pool still leaves her in the water.
        // Prefer a bank that also increases the distance from the pursuers.
        return bank != null ? bank : best;
    }

    private static double threatDistance(BlockPos cell, List<Vec3d> threats) {
        double nearest = Double.POSITIVE_INFINITY;
        for (Vec3d threat : threats) nearest = Math.min(nearest, Math.hypot(cell.getX() + 0.5 - threat.x, cell.getZ() + 0.5 - threat.z));
        return nearest;
    }

    private static double cellCost(ServerWorld world, BlockPos feet) {
        double cost = 0;
        if (canSwim(world, feet) && !canStand(world, feet)) cost += 3.0;
        if (world.getBlockState(feet.down()).isIn(BlockTags.LEAVES)) cost += 2.0;
        if (!world.getFluidState(feet).isEmpty()) cost += 2.5;
        if (isDoorway(world, feet)) cost += 1.0;
        return cost;
    }

    private static boolean hurts(BlockState floor) {
        return floor.isOf(Blocks.MAGMA_BLOCK) || floor.isOf(Blocks.CACTUS) || floor.isOf(Blocks.CAMPFIRE)
            || floor.isOf(Blocks.SOUL_CAMPFIRE) || floor.isOf(Blocks.POWDER_SNOW) || floor.isIn(BlockTags.FIRE);
    }

    public static boolean loaded(ServerWorld world, BlockPos pos) {
        return world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4);
    }

    /** Air-like for walking: no collision, nothing that hurts or traps, or a wooden door or gate she can open. */
    static boolean passable(ServerWorld world, BlockPos pos) {
        BlockState block = world.getBlockState(pos);
        if (isOpenable(block)) return !occupiedDoor(world, pos, block);
        FluidState fluid = block.getFluidState();
        if (fluid.isIn(FluidTags.LAVA)) return false;
        return block.getCollisionShape(world, pos).isEmpty() && !block.isOf(Blocks.POWDER_SNOW) && !block.isOf(Blocks.COBWEB)
            && !block.isOf(Blocks.SWEET_BERRY_BUSH) && !block.isIn(BlockTags.FIRE) && !block.isOf(Blocks.WITHER_ROSE);
    }

    static boolean clear(ServerWorld world, BlockPos pos) {
        BlockState block = world.getBlockState(pos);
        return block.getFluidState().isEmpty() && block.getCollisionShape(world, pos).isEmpty() && !block.isIn(BlockTags.FIRE);
    }

    static boolean isOpenable(BlockState block) {
        return (block.isIn(BlockTags.WOODEN_DOORS) && block.getBlock() instanceof DoorBlock) || block.isIn(BlockTags.FENCE_GATES);
    }

    static boolean isDoorway(ServerWorld world, BlockPos feet) {
        return isOpenable(world.getBlockState(feet)) || isOpenable(world.getBlockState(feet.up()));
    }

    private static boolean alongDoorway(ServerWorld world, BlockPos feet, Direction direction) {
        BlockState block = world.getBlockState(feet);
        if (!isOpenable(block)) block = world.getBlockState(feet.up());
        Direction facing = block.contains(DoorBlock.FACING) ? block.get(DoorBlock.FACING)
            : block.contains(FenceGateBlock.FACING) ? block.get(FenceGateBlock.FACING) : null;
        return facing != null && facing.getAxis() == direction.getAxis();
    }

    /** An unprovoked bear is not an attacker. Give it space before walking
     * past, particularly on long journeys across frozen coastlines. */
    private void observeBears() {
        var nearby = world.getEntitiesByClass(net.minecraft.entity.passive.PolarBearEntity.class,
            body.getBoundingBox().expand(24, 6, 24), bear -> bear.isAlive() && body.canSee(bear));
        bears = nearby.isEmpty() ? List.of() : nearby.stream().map(bear -> bear.getPos()).toList();
    }

    private double bearDistanceSquared(BlockPos cell) {
        double nearest = Double.POSITIVE_INFINITY;
        for (Vec3d bear : bears) {
            if (Math.abs(bear.y - cell.getY()) > 6) continue;
            double x = cell.getX() + 0.5 - bear.x, z = cell.getZ() + 0.5 - bear.z;
            nearest = Math.min(nearest, x * x + z * z);
        }
        return nearest;
    }

    private Outcome follow() {
        Vec3d position = body.getPos();
        BlockPos next = path.get(waypoint);
        Vec3d offset = next.toBottomCenterPos().subtract(position);
        double distance = Math.hypot(offset.x, offset.z);
        boolean last = waypoint == path.size() - 1;
        boolean swimming = body.isTouchingWater() && !body.isOnGround();
        boolean steady = Math.abs(offset.y) < (swimming ? 1.2 : 0.6) && (body.isOnGround() || body.isTouchingWater());
        if (steady && distance < (last ? 0.2 : onwardStraight() ? 0.55 : 0.3)) {
            closeDoorsBehind();
            if (last) {
                cancel();
                return Outcome.ok(true);
            }
            waypoint++;
            next = path.get(waypoint);
            offset = next.toBottomCenterPos().subtract(position);
            distance = Math.hypot(offset.x, offset.z);
            stalledTicks = 0;
            closest = Double.POSITIVE_INFINITY;
        }
        if (recheckStep && !allowedStep.test(next)) { body.stopMovement(); return replan(next); }
        if (!sprint && ticks % 10 == 0) {
            observeBears();
            if (!bears.isEmpty()) {
                double minimum = Math.min(81, bearDistanceSquared(feet()));
                for (int i = waypoint; i < Math.min(path.size(), waypoint + 10); i++)
                    if (bearDistanceSquared(path.get(i)) < minimum) return replan(next);
            }
        }
        if (openDoorAhead(next)) { body.stopMovement(); return Outcome.RUNNING; }
        double distance3d = distance + Math.abs(offset.y);
        if (distance3d + 0.015 < closest) {
            closest = distance3d;
            stalledTicks = 0;
        } else if (++stalledTicks >= STALL_TICKS) {
            return replan(next);
        }
        Vec3d velocity = body.getVelocity();
        double dx = offset.x - 1.2 * velocity.x;
        double dz = offset.z - 1.2 * velocity.z;
        body.look((float) Math.toDegrees(Math.atan2(-dx, dz)), 0);
        boolean climb = offset.y > 0.4 && distance < 1.2;
        // A two-block-deep pool can end in a submerged ledge. Do not stop kicking
        // when the feet are still 0.4 blocks below its lip (seed 170933).
        boolean rise = body.isTouchingWater() && (offset.y > 0 || body.isSubmergedInWater() || body.getVelocity().y < -0.05);
        boolean jump = (body.isOnGround() && climb) || rise;
        float forward = (float) Math.min(1, Math.hypot(dx, dz) * 4.5);
        body.setMovement(forward, 0, jump, false, sprint && body.getHungerManager().getFoodLevel() > 6);
        return Outcome.RUNNING;
    }

    private static boolean occupiedDoor(ServerWorld world, BlockPos cell, BlockState state) {
        return state.isIn(BlockTags.WOODEN_DOORS) && !state.get(DoorBlock.OPEN) && OwnerBlocks.inHome(cell)
            && !world.getEntitiesByClass(net.minecraft.entity.mob.MobEntity.class, new Box(cell),
                mob -> mob.isAlive() && mob instanceof net.minecraft.entity.mob.Monster).isEmpty();
    }

    /** Open a closed wooden door or gate in the next cell, the way a person presses use on it. */
    private boolean openDoorAhead(BlockPos next) {
        for (BlockPos cell : new BlockPos[]{next, next.up()}) {
            BlockState state = world.getBlockState(cell);
            if (!isOpenable(state)) continue;
            boolean open = state.contains(DoorBlock.OPEN) ? state.get(DoorBlock.OPEN) : state.get(FenceGateBlock.OPEN);
            if (open || occupiedDoor(world, cell, state)) return false;
            BlockPos lower = state.contains(DoorBlock.HALF) && state.get(DoorBlock.HALF) == DoubleBlockHalf.UPPER ? cell.down() : cell;
            if (body.hands.use(lower)) {
                if (!openedDoors.contains(lower)) openedDoors.add(lower);
                return true;
            }
            return false;
        }
        return false;
    }

    /**
     * Shut a door she opened once she is through it, as a person does: right away, even when she stops just inside
     * (her spot in her hut is two steps from the door). A door left open lets monsters see her and walk in.
     */
    private void closeDoorsBehind() {
        BlockPos here = feet();
        var box = body.getBoundingBox();
        List<BlockPos> ahead = path.subList(Math.min(waypoint + 1, path.size()), path.size());
        openedDoors.removeIf(door -> {
            if (door.getSquaredDistance(here) > 4 * 4) return true;
            if (box.intersects(new Box(door)) || box.intersects(new Box(door.up()))) return false;
            if (ahead.contains(door) || ahead.contains(door.up()) || ahead.contains(door.down())) return false;
            BlockState state = world.getBlockState(door);
            if (!isOpenable(state)) return true;
            boolean open = state.contains(DoorBlock.OPEN) ? state.get(DoorBlock.OPEN) : state.get(FenceGateBlock.OPEN);
            if (open) body.hands.use(door);
            return true;
        });
    }

    private boolean onwardStraight() {
        if (waypoint == 0 || waypoint == path.size() - 1) return false;
        BlockPos from = path.get(waypoint - 1), through = path.get(waypoint), to = path.get(waypoint + 1);
        return from.getY() == through.getY() && through.getY() == to.getY()
            && to.getX() - through.getX() == through.getX() - from.getX() && to.getZ() - through.getZ() == through.getZ() - from.getZ();
    }

    private Outcome replan(BlockPos stuckAt) {
        if (replans >= MAX_REPLANS) { cancel(); return Outcome.fail("target", "movement_stalled", facts()); }
        if (waypoint > 0) blockedEdges.add(new Edge(path.get(waypoint - 1), stuckAt));
        replans++;
        return beginSearch();
    }
}
