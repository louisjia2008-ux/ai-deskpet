package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.entity.Entity;
import net.minecraft.block.Blocks;
import net.minecraft.block.FallingBlock;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.LightType;
import net.minecraft.world.World;

/**
 * A short daylight shift on a stair mine. Only observed, traversed steps go into the
 * notebook. The direction of the tunnel is independent of buried ores. The block checks
 * ahead are for footing, falling material, floods and protected terrain.
 */
public final class ProspectIron implements Skill {
    private static final int MAX_TRAIL = 160;
    private static final int MAX_STEP_COUNT = 32;
    private static final int ORE_LEVEL = 16;
    private static final int LAST_TICK = 9400;
    private final BlockPos home;
    private final int wanted;
    private final int rotation;
    private final boolean returning;
    private final List<BlockPos> route = new ArrayList<>();
    private final List<BlockPos> oldMouths = new ArrayList<>();
    private final Set<BlockPos> tested = new HashSet<>();
    private final Set<BlockPos> retired = new HashSet<>();
    private final MineForks forks = new MineForks();
    private final Set<BlockPos> pockets = new HashSet<>();
    private boolean deep, cooling, keepIron;
    private int rubble;
    private int draining;
    private BlockPos cutting;
    private int diamonds;
    private Direction branch;
    private BlockPos junction;
    private final ArrayDeque<BlockPos> face = new ArrayDeque<>();
    private Predicate<BlockPos> outside;
    private int before, steps, dug, lamps, ticks;
    private BlockPos mouth, target, vein;
    /** Where she stands off the stair while following a seam, and what is left to open there. */
    private BlockPos pocket;
    private final ArrayDeque<BlockPos> opening = new ArrayDeque<>();
    private static final int POCKET_REACH = 2;
    private Direction heading;
    /** A turn away from a mob heard ahead behind the rock, used for the next step; how many such turns this shift. */
    private Direction detour;
    private int detours;
    private enum Phase { APPROACH, RESUME, CLEAR, STEP, CHIP, PICKUP, OPEN, ENTER, COLLECT, BACK, EXIT, HOME }
    private Phase phase;
    private String reason;
    private int waiting;

    public ProspectIron(BlockPos home, JsonArray trail, int count, int rotation) {
        this(home, trail, count, rotation, false);
    }

    public ProspectIron(BlockPos home, JsonArray trail, int count, int rotation, boolean returning) {
        this(home, trail, count, rotation, returning, -1);
    }

    public ProspectIron(BlockPos home, JsonArray trail, int count, int rotation, boolean returning, int fork) {
        this(home, trail, count, rotation, returning, fork, 0);
    }

    public ProspectIron(BlockPos home, JsonArray trail, int count, int rotation, boolean returning, int fork, int turn) {
        this.returning = returning;
        this.home = home;
        this.wanted = Math.min(15, Math.max(1, count));
        this.rotation = Math.floorMod(rotation, 4);
        if (trail != null) {
            if (trail.size() > MAX_TRAIL) throw new IllegalArgumentException("mine too long");
            for (var element : trail) {
                JsonArray a = element.getAsJsonArray();
                if (a.size() != 3) throw new IllegalArgumentException("invalid mine step");
                BlockPos point = new BlockPos(a.get(0).getAsInt(), a.get(1).getAsInt(), a.get(2).getAsInt());
                if (!validStep(home, route, point)) throw new IllegalArgumentException("invalid mine route");
                route.add(point);
            }
        }
        if (fork != -1) {
            if (returning || fork < 1 || fork >= route.size() - 1)
                throw new IllegalArgumentException("invalid mine junction");
            var tail = route.subList(fork + 1, route.size());
            var along = horizontal(route.get(fork), tail.getFirst());
            var side = along.rotateYClockwise();
            // Head into a fresh side wall, keeping the full old passage and its floor intact.
            junction = route.get(fork);
            if (turn == 0) turn = junction.offset(side, 12).getSquaredDistance(home) >
                junction.offset(side.getOpposite(), 12).getSquaredDistance(home) ? -1 : 1;
            branch = turn < 0 ? side.getOpposite() : side;
            for (BlockPos step : tail) for (int y = -1; y <= 2; y++) retired.add(step.up(y));
            tail.clear();
        }
    }

    /** Old entrances are exclusions only, never authorisation to dig or waypoints to travel to. */
    public ProspectIron avoid(JsonArray mouths) {
        if (mouths == null) return this;
        if (!route.isEmpty() || returning || mouths.size() > 24) throw new IllegalArgumentException("invalid old entrances");
        for (var element : mouths) {
            var a = element.getAsJsonArray();
            if (a.size() != 3) throw new IllegalArgumentException("invalid entrance");
            var pos = new BlockPos(a.get(0).getAsInt(), a.get(1).getAsInt(), a.get(2).getAsInt());
            if (home.getSquaredDistance(pos) > 32 * 32) throw new IllegalArgumentException("distant entrance");
            oldMouths.add(pos);
        }
        return this;
    }

    private boolean freshBank(BlockPos pos) {
        for (var old : oldMouths) {
            int dx = pos.getX() - old.getX(), dz = pos.getZ() - old.getZ();
            if (dx * dx + dz * dz < 36) return false;
        }
        return true;
    }

    public ProspectIron deep(boolean value) {
        deep = value;
        return this;
    }

    public ProspectIron links(JsonArray links) {
        forks.read(links, route);
        return this;
    }

    public ProspectIron reservePick(boolean reserve) {
        keepIron = reserve;
        return this;
    }

    private static boolean validStep(BlockPos home, List<BlockPos> trail, BlockPos point) {
        if (trail.isEmpty()) return home.getSquaredDistance(point) <= 32 * 32;
        BlockPos previous = trail.getLast();
        int dy = point.getY() - previous.getY();
        return (dy == 0 || dy == -1) && point.getManhattanDistance(previous) == 1 - dy
            && Math.abs(point.getX() - home.getX()) <= 52 && Math.abs(point.getZ() - home.getZ()) <= 52
            && !trail.contains(point);
    }

    @Override public String name() { return "prospect_iron"; }

    public static int pickUses(HerBody body) {
        int uses = 0;
        for (int i = 0; i < net.minecraft.entity.player.PlayerInventory.MAIN_SIZE; i++) {
            var stack = body.getInventory().getStack(i);
            if (stack.isSuitableFor(Blocks.IRON_ORE.getDefaultState()))
                uses += Math.max(0, stack.getMaxDamage() - stack.getDamage() - 1);
        }
        return uses;
    }

    @Override
    public Outcome start(HerBody body) {
        ServerWorld world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD || home.getSquaredDistance(body.getBlockPos()) > (returning ? 192 * 192 : 48 * 48))
            return Outcome.fail("start", "too_far_from_home");
        before = body.hands.count(Items.RAW_IRON);
        diamonds = body.hands.count(Items.DIAMOND);
        outside = PlanService.gatheringArea(body).and(Pen.outsideYard(body));
        if (returning) {
            if (route.isEmpty()) return Outcome.fail("target", "empty_mine_route");
            mouth = route.getFirst();
            return leave(body, "resumed");
        }
        if (deep && !DeepMine.equipped(body)) return Outcome.fail("start", "deep_equipment");
        String stop = limit(body);
        if (stop != null) return Outcome.fail("start", stop);
        if (body.hands.count(Items.TORCH) < 1) return Outcome.material("minecraft:torch", 1, 0);
        if (route.isEmpty()) {
            // Prefer a dry, reachable bank of natural ground. Stay clear of the whole
            // foundation, paths around the house and anything placed by the owner.
            mouth = Navigator.nearestLand(world, body.getBlockPos(), 3500, false, p -> {
                int r = Math.max(Math.abs(home.getX() - p.getX()), Math.abs(home.getZ() - p.getZ()));
                if (r < 12 || r > 25 || home.getSquaredDistance(p) > 32 * 32 || Math.abs(p.getY() - home.getY()) > 8
                    || !freshBank(p) || !world.isSkyVisible(p) || !world.getBlockState(p).isAir() || !safeFloor(world, p.down())
                    || !natural(world.getBlockState(p.down())) || !allowed(p.down())) return false;
                return chooseStep(world, p, outward(p), true) != null;
            });
        } else mouth = route.getFirst();
        if (mouth == null) return Outcome.fail("target", "no_mine_site");
        if (!Navigator.canStand(world, mouth) || !world.getFluidState(mouth).isEmpty() || !allowed(mouth.down()) || !landing(world, mouth))
            return Outcome.fail("target", "entrance_blocked");
        phase = Phase.APPROACH;
        return walk(body, mouth, true);
    }

    private Direction outward(BlockPos pos) {
        Direction d = Direction.getFacing(pos.getX() - home.getX(), 0, pos.getZ() - home.getZ());
        if (d.getAxis().isVertical()) d = Direction.NORTH;
        for (int i = 0; i < rotation; i++) d = d.rotateYClockwise();
        return d;
    }

    private boolean allowed(BlockPos pos) {
        return !retired.contains(pos) && outside.test(pos) && !OwnerBlocks.nearHome(pos, 7)
            && !OwnerBlocks.isKept(pos) && !OwnerBlocks.nearPlacement(pos)
            && (Math.abs(home.getX() - pos.getX()) >= 9 || Math.abs(home.getZ() - pos.getZ()) >= 9);
    }

    private static boolean iron(BlockState b) {
        return b.isOf(Blocks.IRON_ORE) || b.isOf(Blocks.DEEPSLATE_IRON_ORE);
    }

    private static boolean natural(BlockState b) {
        return b.isIn(BlockTags.BASE_STONE_OVERWORLD) || b.isOf(Blocks.DIRT) || b.isOf(Blocks.GRASS_BLOCK)
            || b.isOf(Blocks.COARSE_DIRT) || b.isOf(Blocks.SANDSTONE) || b.isOf(Blocks.RED_SANDSTONE)
            || b.isIn(BlockTags.TERRACOTTA) || b.isOf(Blocks.CALCITE) || b.isOf(Blocks.DRIPSTONE_BLOCK)
            || b.isIn(BlockTags.COAL_ORES) || b.isIn(BlockTags.COPPER_ORES) || iron(b);
    }

    private static boolean safeFloor(ServerWorld world, BlockPos pos) {
        BlockState floor = world.getBlockState(pos);
        return floor.isSolidBlock(world, pos) && !(floor.getBlock() instanceof FallingBlock)
            && floor.getFluidState().isEmpty() && !Things.nearFluid(world, pos) && !DigOut.belongings(floor);
    }

    private boolean clearable(ServerWorld world, BlockPos pos) {
        BlockState b = world.getBlockState(pos);
        return allowed(pos) && (b.isAir() || natural(b) || deep && DeepMine.mineral(b)) && DigOut.safeToDig(world, pos)
            && !Things.nearFluid(world, pos) && !(world.getBlockState(pos.up()).getBlock() instanceof FallingBlock);
    }

    private boolean landing(ServerWorld world, BlockPos pos) {
        return !deep || DeepMine.dryBelow(world, pos) && world.getFluidState(pos).isEmpty();
    }

    /** All cuts, including the second cut into a pocket, are checked again at contact. */
    private boolean beginCut(HerBody body, BlockPos pos) {
        if (!clearable(body.getWorld(), pos) || !body.hands.canHarvest(body.getWorld().getBlockState(pos))
            || body.hands.visible(pos, null) == null || !body.hands.startMineCut(pos, keepIron)) return false;
        cutting = pos;
        return true;
    }

    /** A lit stair can still admit a fall from an unlit chamber above it. Treat the walked
     * passage and its headroom as known. Probe only air connected directly to the cut,
     * leaving space for a small notch where a few ore blocks were removed. */
    private boolean opensCave(ServerWorld world, BlockPos first, int height) {
        if (mouth == null || first.getY() > mouth.getY() - 4) return false;
        var queue = new ArrayDeque<BlockPos>();
        var visited = new HashSet<BlockPos>();
        for (int h = 0; h < height; h++) {
            var cell = first.up(h);
            visited.add(cell);
            for (var side : Direction.Type.HORIZONTAL) queue.add(cell.offset(side));
        }
        queue.add(first.up(height));
        int open = 0;
        while (!queue.isEmpty()) {
            var p = queue.poll();
            if (!visited.add(p)) continue;
            if (!world.isChunkLoaded(p)) return true;
            if (!world.isAir(p) || retired.contains(p)
                || route.contains(p) || route.contains(p.down()) || route.contains(p.down(2))) continue;
            if (++open > 8) return true;
            for (var d : Direction.values()) queue.add(p.offset(d));
        }
        return false;
    }

    private BlockPos chooseStep(ServerWorld world, BlockPos from, Direction forward, boolean descend) {
        Direction[] choices = steps == 0 && branch != null
            ? new Direction[]{forward, forward.getOpposite()}
            : new Direction[]{forward, forward.rotateYClockwise(), forward.rotateYCounterclockwise()};
        for (Direction d : choices) {
            BlockPos p = from.offset(d).down(descend ? 1 : 0);
            if (!validStep(home, route, p) || world.isOutOfHeightLimit(p.down())
                || !world.getChunkManager().isChunkLoaded(p.getX() >> 4, p.getZ() >> 4)
                || !world.getWorldBorder().contains(p) || !allowed(p.down()) || !safeFloor(world, p.down()) || !landing(world, p)) continue;
            // No crossing an earlier flight or removing its backing.
            if (route.contains(p.down()) || route.contains(p.up()) || route.contains(p.up(2)) || route.contains(p.up(3))) continue;
            if (!clearable(world, p) || !clearable(world, p.up()) || !clearable(world, p.up(2))) continue;
            if (world.getBlockState(p).isAir() && world.getBlockState(p.up()).isAir()) continue;
            if (opensCave(world, p, 3)) continue;
            return p;
        }
        return null;
    }

    private String limit(HerBody body) {
        var world = body.getWorld();
        long time = Math.floorMod(world.getTimeOfDay(), 24000L);
        if (time >= LAST_TICK || world.isThundering() || ticks >= 3600) return "daylight";
        if (body.getHealth() < 16 || body.getHungerManager().getFoodLevel() < 14) return "rest";
        if (deep && !DeepMine.timeLeft(home, route, ticks == 0 ? 0 : route.size() - 1, ticks, LAST_TICK - time)) return "daylight";
        if (deep && body.hands.count(Items.DIAMOND) - diamonds >= wanted) return "diamond";
        if (deep && !DeepMine.equipped(body)) return "deep_equipment";
        if (!deep && body.hands.count(Items.RAW_IRON) - before >= wanted) return "iron";
        if (pickUses(body) < 5) return "pick";
        int free = 0;
        for (int i = 0; i < net.minecraft.entity.player.PlayerInventory.MAIN_SIZE; i++)
            if (body.getInventory().getStack(i).isEmpty()) free++;
        if (free < 2) return "full";
        if (steps >= MAX_STEP_COUNT || route.size() >= MAX_TRAIL) return "shift";
        return null;
    }

    /** One work face at a time. Only exposed ore visible from the current step. */
    private BlockPos visibleVein(HerBody body, BlockPos feet) {
        ServerWorld world = body.getWorld();
        for (Direction dir : Direction.Type.HORIZONTAL) {
            for (int dy = 0; dy <= 2; dy++) {
                BlockPos p = feet.offset(dir).up(dy);
                var state = world.getBlockState(p);
                if (tested.contains(p) || !(iron(state) || deep && DeepMine.mineral(state)) || !allowed(p)
                    || route.contains(p.up()) || !clearable(world, p) || !safeFloor(world, feet.down())
                    || body.hands.visible(p, null) == null) continue;
                // Do not open a hole onto a drop, nor undermine the route home.
                if (!safeFloor(world, feet.offset(dir).down()) || !landing(world, feet.offset(dir)) || route.contains(feet.offset(dir).up())) continue;
                if (opensCave(world, p, 1)) continue;
                return p;
            }
        }
        // Only the exposed bottom face of a roof with a solid dry cap. Never
        // reach down through a stair, even when its support is diamond ore.
        if (deep) {
            BlockPos roof = feet.up(world.isAir(feet.up(2)) ? 3 : 2);
            var state = world.getBlockState(roof);
            if (!tested.contains(roof) && (iron(state) || DeepMine.mineral(state))
                && !route.contains(roof.up()) && clearable(world, roof) && safeFloor(world, roof.up())
                && safeFloor(world, feet.down()) && landing(world, feet)
                && body.hands.visible(roof, Direction.DOWN) != null && !opensCave(world, roof, 1)) return roof;
        }
        return null;
    }

    /** A seam goes on past the block she just took. Open a two-high pocket into it, at most two
     * steps off the stair, so she can look further in from there, as a player follows a vein. */
    private boolean seam(HerBody body) {
        var world = body.getWorld();
        BlockPos base = pocket != null ? pocket : route.getLast(), stair = route.getLast();
        BlockPos side = new BlockPos(vein.getX(), base.getY(), vein.getZ());
        if (side.equals(base) || Math.abs(side.getX() - stair.getX()) + Math.abs(side.getZ() - stair.getZ()) > POCKET_REACH
            || Math.abs(vein.getY() - base.getY()) > 1 || route.contains(side) || route.contains(side.up())
            || route.contains(side.down()) || !safeFloor(world, side.down()) || !landing(world, side) || opensCave(world, side, 2)) return false;
        opening.clear();
        for (BlockPos p : List.of(side.up(), side)) {
            BlockState b = world.getBlockState(p);
            if (b.isAir()) continue;
            if (!clearable(world, p) || !body.hands.canHarvest(b)) return false;
            opening.add(p);
        }
        target = side;
        phase = Phase.OPEN;
        return true;
    }

    private Outcome open(HerBody body) {
        var world = body.getWorld();
        while (!opening.isEmpty()) {
            BlockPos p = opening.poll();
            if (world.getBlockState(p).isAir()) continue;
            if (!beginCut(body, p)) break;
            return Outcome.RUNNING;
        }
        opening.clear();
        if (!Navigator.canStand(world, target) || !landing(world, target)) { phase = Phase.BACK; return walk(body, route.getLast(), false); }
        phase = Phase.ENTER;
        return walk(body, target, true);
    }

    /** A mob that sees her, is after her or just hurt her ends the shift. One unseen behind the rock counts only
     * when it lies ahead of the cut, where the next step could break in on it; caves to the side or behind are left be. */
    private boolean menaced(HerBody body) {
        Entity hidden = null;
        // Before the first new step, the way the walked stair runs is the way she will dig.
        if (heading == null && route.size() >= 2) heading = horizontal(route.get(route.size() - 2), route.getLast());
        for (Entity e : Things.threats(body, 8)) {
            if (body.canSee(e) || e == body.getAttacker()
                || e instanceof net.minecraft.entity.mob.MobEntity mob && mob.getTarget() == body) return true;
            if (heading == null) return true;
            double ahead = (e.getX() - body.getX()) * heading.getOffsetX() + (e.getZ() - body.getZ()) * heading.getOffsetZ();
            if (ahead >= 1.5 && hidden == null) hidden = e;
        }
        if (hidden == null) return false;
        // Heard, not seen, ahead of the cut: turn the gallery away from it (twice at most) rather than give up the shift.
        if (detours >= 2 || phase != Phase.CLEAR && phase != Phase.STEP && phase != Phase.BACK && phase != Phase.RESUME) return true;
        Direction left = heading.rotateYCounterclockwise();
        double side = (hidden.getX() - body.getX()) * left.getOffsetX() + (hidden.getZ() - body.getZ()) * left.getOffsetZ();
        detour = side > 0 ? left.getOpposite() : left;
        detours++;
        heading = detour;
        if (phase == Phase.CLEAR || phase == Phase.STEP) {
            // Abandon the step toward it: back to the last walked step, then choose again.
            body.hands.cancelDig();
            body.navigator.cancel();
            face.clear();
            phase = Phase.BACK;
        }
        return false;
    }

    private int cursor;

    private Outcome leg(HerBody body, BlockPos pos, boolean scout) {
        if (!deep) return scout ? body.navigator.startExploring(pos, 0) : body.navigator.start(pos, 0);
        boolean surface = phase == Phase.APPROACH || phase == Phase.HOME;
        return body.navigator.startChecked(pos, phase == Phase.HOME ? 3.5 : 0, scout,
            step -> (surface || scout && step.equals(pos) || route.contains(step) || pockets.contains(step))
                && landing(body.getWorld(), step));
    }

    private Outcome walk(HerBody body, BlockPos pos, boolean scout) {
        var result = leg(body, pos, scout);
        return result.failed() ? walkFailed(body) : Outcome.RUNNING;
    }

    private Outcome walkFailed(HerBody body) {
        if (phase == Phase.APPROACH) return Outcome.fail("target", "entrance_blocked", facts(body, "blocked"));
        if (phase == Phase.HOME || phase == Phase.EXIT)
            return Outcome.fail("start", "mine_return_blocked", facts(body, "return"));
        return leave(body, "blocked");
    }

    private Outcome advance(HerBody body) {
        if (cursor < route.size() - 1) {
            long left = LAST_TICK - Math.floorMod(body.getWorld().getTimeOfDay(), 24000L);
            if (deep && !DeepMine.timeLeft(home, route, cursor, ticks, left)) return leave(body, "daylight");
            // Check the next flight before walking it. Never cut off a retreat from below.
            int next = Math.min(route.size() - 1, cursor + 8);
            for (int i = cursor + 1; i <= next; i++) {
                if (!opensCave(body.getWorld(), route.get(i), 3) && landing(body.getWorld(), route.get(i))) continue;
                route.subList(i, route.size()).clear();
                return leave(body, "unsafe");
            }
            phase = Phase.RESUME;
            cursor = next;
            return walk(body, route.get(cursor), false);
        }
        return work(body);
    }

    private Outcome work(HerBody body) {
        BlockPos at = route.getLast();
        if (!body.getBlockPos().equals(at) || !body.isOnGround()) {
            if (++waiting < 8) return Outcome.RUNNING;
            return leave(body, "footing");
        }
        waiting = 0;
        var world = body.getWorld();
        String stop = limit(body);
        if (stop != null) return leave(body, stop);
        if (!allowed(at) || !safeFloor(world, at.down()) || !world.getFluidState(at).isEmpty() || !landing(world, at)) return leave(body, "unsafe");
        // Leave a lit route even when the sun is shining into its first steps.
        if (world.getLightLevel(LightType.BLOCK, at) <= 5) {
            if (world.getBlockState(at).isAir() && body.hands.count(Items.TORCH) > 0
                && body.hands.placeInto(at, stack -> stack.isOf(Items.TORCH)).isAccepted()) lamps++;
            else if (!world.getBlockState(at).isOf(Blocks.TORCH)) return leave(body, "light");
        }
        vein = visibleVein(body, at);
        if (vein != null) {
            tested.add(vein);
            if (beginCut(body, vein)) {
                phase = Phase.CHIP;
                return Outcome.RUNNING;
            }
        }

        heading = direction();
        // Even on a low plateau the entrance needs headroom before the first level tunnel.
        boolean down = deep ? at.getY() > DeepMine.LEVEL : at.getY() > ORE_LEVEL || world.isSkyVisible(at.up());
        target = chooseStep(world, at, heading, down);
        if (target == null && down) target = chooseStep(world, at, heading, false);
        if (target == null) return leave(body, "unsafe");
        face.clear();
        face.add(target.up(2));
        face.add(target.up());
        face.add(target);
        phase = Phase.CLEAR;
        return clear(body);
    }

    // Turn before the mine leaves walking distance from home. Direction changes
    // depend on the walked path, never on the contents of the surrounding rock.
    private Direction direction() {
        if (detour != null) { Direction d = detour; detour = null; return d; }
        if (steps == 0 && branch != null) return branch;
        if (route.size() < 2) return outward(mouth);
        BlockPos last = route.getLast();
        Direction d = horizontal(route.get(route.size() - 2), last);
        int straight = 0;
        for (int i = route.size() - 1; i > 0 && horizontal(route.get(i - 1), route.get(i)) == d; i--) straight++;
        if (deep && last.getY() <= ORE_LEVEL && last.getY() > DeepMine.LEVEL)
            return DeepMine.spiral(home, last, d, straight);
        // At depth, keep a horizontal gallery straight until near the edge
        // of the walkable area. Tight squares repeatedly hit old tunnels.
        if (last.getY() <= ORE_LEVEL
            && Math.abs(last.offset(d, 4).getX() - home.getX()) <= 52
            && Math.abs(last.offset(d, 4).getZ() - home.getZ()) <= 52) return d;
        if (straight < 16) return d;
        Direction right = d.rotateYClockwise(), left = d.rotateYCounterclockwise();
        return last.offset(right, 8).getSquaredDistance(home) > last.offset(left, 8).getSquaredDistance(home)
            && last.offset(right, 8).getSquaredDistance(mouth) > 32 * 32 ? left : right;
    }

    private static Direction horizontal(BlockPos a, BlockPos b) {
        return Direction.getFacing(b.getX() - a.getX(), 0, b.getZ() - a.getZ());
    }

    private Outcome clear(HerBody body) {
        var world = body.getWorld();
        while (!face.isEmpty()) {
            BlockPos p = face.poll();
            if (world.getBlockState(p).isAir()) continue;
            if (!beginCut(body, p)) return leave(body, "face");
            return Outcome.RUNNING;
        }
        if (!safeFloor(world, target.down()) || !Navigator.canStand(world, target) || !landing(world, target)) return leave(body, "footing");
        phase = Phase.STEP;
        return walk(body, target, true);
    }

    private Outcome leave(HerBody body, String why) {
        reason = why;
        rubble += Rubble.leave(body);
        body.navigator.cancel();
        body.hands.cancelDig();
        // Find the nearest point already traversed; a failed approach to the face may
        // have stopped midway through the stairs.
        cursor = 0;
        for (int i = 1; i < route.size(); i++) if (route.get(i).getSquaredDistance(body.getBlockPos())
            < route.get(cursor).getSquaredDistance(body.getBlockPos())) cursor = i;
        return back(body);
    }

    private Outcome back(HerBody body) {
        if (cursor > 0 || !body.getBlockPos().equals(mouth)) {
            cursor = Math.max(0, cursor - 8);
            phase = Phase.EXIT;
            return walk(body, route.get(cursor), false);
        }
        phase = Phase.HOME;
        var result = deep ? leg(body, home, false) : body.navigator.start(home, 3.5);
        return result.failed() ? walkFailed(body) : Outcome.RUNNING;
    }

    public JsonObject facts(HerBody body, String why) {
        JsonObject facts = new JsonObject();
        if (rubble > 0) facts.addProperty("rubble", rubble);
        var trail = new JsonArray();
        for (var p : route) trail.add(Things.pos(p));
        facts.add("home", Things.pos(home));
        facts.add("trail", trail);
        if (branch != null) {
            facts.addProperty("branch", true);
            facts.add("junction", Things.pos(junction));
        }
        facts.addProperty("dug", dug);
        facts.addProperty("lamps", lamps);
        facts.addProperty("steps", steps);
        boolean onWayOut = returning || phase == Phase.EXIT || phase == Phase.HOME;
        facts.addProperty("why", onWayOut && why.equals("working") ? "returning" : why);
        facts.addProperty("raw", Math.max(0, body.hands.count(Items.RAW_IRON) - before));
        if (deep) {
            facts.addProperty("deep", true);
            facts.addProperty("diamonds", Math.max(0, body.hands.count(Items.DIAMOND) - diamonds));
        }
        facts.addProperty("returned", body.getBlockPos().getSquaredDistance(home) <= 6 * 6);
        return facts;
    }

    private Outcome checkFlow(HerBody body) {
        if (draining > 0) {
            int i = route.indexOf(body.getBlockPos());
            // A passing flow may be diagonally below the first step back. Never
            // step over it. Allow one lava update and recheck from dry ground.
            if (--draining > 0 && i > 0 && !body.isInLava() && !DeepMine.dryBelow(body.getWorld(), route.get(i - 1)))
                return Outcome.RUNNING;
            draining = 0;
            return leave(body, "lava");
        }
        if (cooling) {
            if (body.heat.recovering(body)) return Outcome.RUNNING;
            cooling = false;
            return leave(body, "lava");
        }
        if (phase == Phase.HOME || phase == Phase.APPROACH || "lava".equals(reason)) return null;
        BlockPos flow = DeepMine.flow(body);
        if (flow == null) return null;
        body.navigator.cancel();
        body.hands.cancelDig();
        body.stopMovement();
        if (allowed(body.getBlockPos()) && allowed(flow) && body.heat.quench(body, flow)) {
            cooling = true;
            return Outcome.RUNNING;
        }
        draining = 40;
        return Outcome.RUNNING;
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 5800) return Outcome.fail("start", "mine_return_blocked", facts(body, "return"));
        if (deep) {
            var flow = checkFlow(body);
            if (flow != null) return flow;
            if (body.hands.digging() && !DeepMine.dryCut(body.getWorld(), cutting)) return leave(body, "unsafe");
        }
        // React on the server even while the next DeskPet observation is in flight.
        // Use only the route we actually walked, never approach a mob through a wall.
        if (phase != Phase.EXIT && phase != Phase.HOME && phase != Phase.APPROACH && !route.isEmpty()
            && ticks % 5 == 0 && menaced(body)) return leave(body, "danger");
        if (body.navigator.active()) {
            var walked = body.navigator.tick();
            if (walked.running()) return walked;
            if (walked.failed()) return walkFailed(body);
        }
        if (body.hands.digging()) {
            Outcome hit = body.hands.tickDig();
            if (hit.running()) return hit;
            if (hit.failed()) return leave(body, "face");
            dug++;
        }
        return progress(body);
    }

    private Outcome progress(HerBody body) {
        return switch (phase) {
            case APPROACH -> {
                if (!body.getBlockPos().equals(mouth)) yield walkFailed(body);
                if (route.isEmpty()) route.add(mouth);
                forks.restore(body.getWorld(), this::allowed, retired);
                yield advance(body);
            }
            case RESUME -> advance(body);
            case STEP -> {
                if (!target.equals(body.getBlockPos())) yield leave(body, "footing");
                route.add(target);
                steps++;
                rubble += Rubble.leave(body);
                phase = Phase.BACK;
                yield work(body);
            }
            case CLEAR -> clear(body);
            case CHIP -> {
                phase = Phase.PICKUP;
                waiting = 0;
                yield Outcome.RUNNING;
            }
            case PICKUP -> {
                if (++waiting < 12) yield Outcome.RUNNING;
                waiting = 0;
                if (seam(body)) yield open(body);
                // Reach drops on a neighbouring block with a short, reversible step.
                BlockPos at = pocket != null ? pocket : route.getLast();
                BlockPos side = new BlockPos(vein.getX(), at.getY(), vein.getZ());
                if (!side.equals(at) && Navigator.canStand(body.getWorld(), side) && allowed(side) && landing(body.getWorld(), side)
                    && safeFloor(body.getWorld(), side.down())) {
                    var w = leg(body, side, true);
                    if (w.running()) {
                        if (deep) { target = side; phase = Phase.COLLECT; }
                        else phase = Phase.BACK;
                        yield w;
                    }
                }
                phase = Phase.BACK;
                yield work(body);
            }
            case OPEN -> open(body);
            case ENTER -> {
                if (!target.equals(body.getBlockPos())) { phase = Phase.BACK; yield walk(body, route.getLast(), false); }
                pocket = target;
                if (deep) pockets.add(pocket);
                vein = visibleVein(body, pocket);
                if (vein != null) {
                    tested.add(vein);
                    if (beginCut(body, vein)) {
                        phase = Phase.CHIP;
                        yield Outcome.RUNNING;
                    }
                }
                phase = Phase.BACK;
                yield walk(body, route.getLast(), false);
            }
            case COLLECT -> {
                if (target.equals(body.getBlockPos())) pockets.add(target);
                phase = Phase.BACK;
                yield walk(body, route.getLast(), false);
            }
            case BACK -> {
                if (!route.getLast().equals(body.getBlockPos())) yield walk(body, route.getLast(), false);
                pocket = null;
                pockets.clear();
                yield work(body);
            }
            case EXIT -> back(body);
            case HOME -> Outcome.ok(steps > 0 || dug > 0 || lamps > 0, facts(body, reason));
        };
    }
}
