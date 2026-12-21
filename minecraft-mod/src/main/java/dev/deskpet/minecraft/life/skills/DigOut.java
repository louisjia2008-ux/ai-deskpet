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
import java.util.Deque;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/**
 * Trapped (a cave with no way up, a pit she cannot climb out of): dig a staircase up until she can walk
 * off to open ground, toward home when it is known. Never through water, lava, or anything the owner placed.
 */
public final class DigOut implements Skill {
    private static final int MAX_STEPS = 120;
    /** Tunnelling home: one step a block, and home is at most {@code homeRange} off. */
    private static final int MAX_HOME_STEPS = 120;
    private final BlockPos toward;
    private final Deque<BlockPos> digs = new ArrayDeque<>();
    private Direction heading;
    private BlockPos stepTarget;
    private int steps;
    private int turns;
    private int redigs;
    private int settlingTicks, lostSight;
    /** Cells she has walked to along a level floor: in a closed hollow she would otherwise pace to and fro for ever. */
    private final java.util.Set<BlockPos> walked = new java.util.HashSet<>();
    /** Pillaring up: the cell she jumped from, to put a block in under her. */
    private BlockPos pillarFrom;
    private int pillarTicks;
    private int pillars;
    private int drainTicks;
    private final Deque<BlockPos> airRoute = new ArrayDeque<>();
    private int swimTicks;
    private boolean plugged;
    private boolean steppedOff;
    private static final int MAX_PILLAR = MAX_STEPS;
    /** High on a spire or a ledge with cliffs all round: the way out is down, not up. Decided at the start. */
    private boolean descend;
    private int canopySteps;
    /** Where her feet would be on the low ground round about. */
    private int ground;
    /** Dug the block under her: wait to land on the next one down. */
    private boolean landing;
    private int landingTicks;

    /** Out in the open, yet shut off from home by cliffs or water: tunnel home rather than stay. */
    private final boolean homeward;
    private boolean confirmRoute;
    private boolean cutOff;

    public DigOut(BlockPos toward) {
        this(toward, false);
    }

    /** {@code home}: {@code toward} is her home, and being free means being able to walk there when it is close. */
    public DigOut(BlockPos toward, boolean home) {
        this(toward, home, false);
    }

    public DigOut(BlockPos toward, boolean home, boolean pathFailed) {
        this.toward = toward;
        this.homeward = home && toward != null;
        this.confirmRoute = this.homeward && pathFailed;
    }

    @Override public String name() { return "dig_out"; }

    /** How far she must be able to walk, or how much ground she must reach, to count as free. Tests use a small arena. */
    public static int freeDistance = 16;
    public static int freeArea = 600;
    /** Home this close counts: further off, the walk home is a long one anyway, and not hers to judge from here. */
    public static int homeRange = 64;
    private static final int HOME_REACH = 6, HOME_BUDGET = 4000;

    /** She can walk off from here to open ground: not in a pit, a walled-in hollow, or a cave. */
    public static boolean free(HerBody body) {
        if (embedded(body) || afloat(body)) return false;
        BlockPos feet = body.navigator.feet();
        // Seeing a walkable edge from under the doorstep is not yet a safe place to repair it.
        if (!OwnerBlocks.inHome(feet.down()) && OwnerBlocks.inHome(feet.up(2))
            && !body.getWorld().isSkyVisible(feet.up())) return false;
        return Navigator.canLeave(body.getWorld(), feet, freeDistance, freeArea);
    }

    /**
     * Home is close, but nothing she can walk to gets her there: a dell under cliffs, a ledge, land cut off by water or
     * by her own mining (seed 33, r26: three days in a dell 40 blocks from her bed, walking about in it, never trapped).
     */
    private boolean cutOffFromHome(HerBody body) {
        if (!homeward) return false;
        BlockPos feet = body.navigator.feet();
        int range = Math.max(Math.abs(feet.getX() - toward.getX()), Math.abs(feet.getZ() - toward.getZ()));
        // A broad cavern just outside the normal radius is not a way out (seed 914725405).
        // A failed walk is stronger evidence than the height difference. A roofed
        // side tunnel just eight blocks below home also trapped her (575133519).
        // Keep the wider check bounded and never start it on open ground.
        if (range > homeRange + 48) {
            // The house is unloaded. A skylight elsewhere in a broad cave does not free her
            // after a failed return trip. Climb locally, never tunnel all the way home.
            return confirmRoute && (cutOff || feet.getY() <= toward.getY() - 12)
                && !body.getWorld().isSkyVisible(feet.up())
                && Things.surfaceY(body.getWorld(), feet.getX(), feet.getZ()) > feet.getY();
        }
        if (range > homeRange && !cutOff && (body.getWorld().isSkyVisible(feet.up())
            || !confirmRoute && feet.getY() > toward.getY() - 12)) return false;
        // A patch of daylight partway up the shaft is not the bed. Keep proving the
        // route for this entire climb, even when the height difference drops below six.
        if (feet.getY() <= toward.getY() - 6 && !body.getWorld().isSkyVisible(feet.up())) confirmRoute = true;
        if (confirmRoute) {
            // A storm of speculative searches at every stair is expensive. Recheck as
            // she climbs, on reaching daylight and before deciding she has made it out.
            if (cutOff && range > HOME_REACH + 3 && steps % 6 != 0) return true;
            return !Navigator.reachesKnown(body.getWorld(), feet, toward, HOME_REACH, HOME_BUDGET);
        }
        return !Navigator.reaches(body.getWorld(), feet, toward, HOME_REACH, HOME_BUDGET);
    }

    @Override
    public Outcome start(HerBody body) {
        if (free(body) && !cutOffFromHome(body)) return Outcome.ok(false, facts(body));
        heading = toward == null ? body.getHorizontalFacing()
            : Direction.getFacing(toward.getX() - body.getX(), 0, toward.getZ() - body.getZ());
        if (heading.getAxis().isVertical()) heading = Direction.NORTH;
        if (afloat(body)) {
            // In open water: swim to the nearest shore first.
            BlockPos land = Navigator.nearestLand(body.getWorld(), body.navigator.feet(), 6000);
            if (land != null) {
                Outcome swim = body.navigator.start(land, 0);
                if (swim.running()) return swim;
            }
            // No shore to swim to (a flooded hole): the next step climbs out on blocks if it can.
            return nextStep(body);
        }
        // Up on a spire with sheer drops all round (seed 20261209, r23: she was put down on one, dug and pillared
        // further up for three days). Digging up only takes her higher: dig down, then walk out at the bottom.
        // Under the open sky or not: halfway down she may be in a side tunnel. In a cave deep underground the
        // ground round about is above her, not below, and she digs up as before.
        BlockPos feet = body.navigator.feet();
        // A narrow ledge just below the front door can look like the top of a spire
        // (1553755893). Dropping to the valley floor would lose the entire climb.
        boolean uphill = homeward && feet.getY() <= toward.getY() + 2
            && Math.max(Math.abs(feet.getX() - toward.getX()), Math.abs(feet.getZ() - toward.getZ())) <= homeRange;
        Integer low = uphill ? null : lowGround(body.getWorld(), feet);
        if (low != null) {
            descend = true;
            ground = low;
            heading = downhill(body.getWorld(), feet);
        }
        return nextStep(body);
    }

    /**
     * Where her feet would be on the ground round about, when a good part of it (a third: halfway down a shaft in
     * a spire, the spire itself still stands round her) lies well below her, four or more blocks, more than she can
     * safely drop; null when she is not up high.
     */
    static Integer lowGround(ServerWorld world, BlockPos feet) {
        var below = new java.util.ArrayList<Integer>();
        int samples = 0;
        for (int radius : new int[]{4, 6, 8}) {
            for (int dx = -radius; dx <= radius; dx++) for (int dz = -radius; dz <= radius; dz++) {
                if (Math.max(Math.abs(dx), Math.abs(dz)) != radius) continue;
                int x = feet.getX() + dx, z = feet.getZ() + dz;
                if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
                samples++;
                int y = Things.surfaceY(world, x, z);
                if (y <= feet.getY() - 4) below.add(y);
            }
        }
        if (samples == 0 || below.size() * 3 < samples) return null;
        java.util.Collections.sort(below);
        return below.get(below.size() / 2);
    }

    /** The side the ground falls away lowest. */
    private static Direction downhill(ServerWorld world, BlockPos feet) {
        Direction best = Direction.NORTH;
        double lowest = Double.MAX_VALUE;
        for (Direction side : Direction.Type.HORIZONTAL) {
            double sum = 0;
            for (int out = 2; out <= 8; out++) {
                BlockPos column = feet.offset(side, out);
                sum += Things.surfaceY(world, column.getX(), column.getZ());
            }
            if (sum < lowest) { lowest = sum; best = side; }
        }
        return best;
    }

    /**
     * One step down off a spire: the block under her while she is still well above the ground round about (never
     * into a drop, water or lava), then along at that height, tunnelling if need be, until she walks out.
     */
    private Outcome descendStep(HerBody body) {
        var world = body.getWorld();
        BlockPos feet = body.navigator.feet();
        if (canopySteps < 8 && feet.getY() > ground + 2 && CanopyExit.leaf(world.getBlockState(feet.down()))) {
            BlockPos towardTrunk = CanopyExit.towardTrunk(body, feet, walked);
            if (towardTrunk != null) {
                canopySteps++;
                walked.add(towardTrunk);
                digs.clear();
                for (var cell : new BlockPos[]{towardTrunk.up(), towardTrunk})
                    if (!world.getBlockState(cell).isAir() && !world.getBlockState(cell).isReplaceable()) digs.add(cell);
                stepTarget = towardTrunk;
                return digNext(body);
            }
        }
        if (feet.getY() > ground + 2 && canDigDown(world, feet)) return digDown(body, feet);
        for (int attempt = 0; attempt < 4; attempt++) {
            BlockPos walk = Navigator.step(world, feet, heading.getOffsetX(), heading.getOffsetZ());
            if (walk != null && walk.getY() <= feet.getY() && walked.add(walk.toImmutable())) {
                digs.clear();
                stepTarget = walk;
                return digNext(body);
            }
            BlockPos ahead = feet.offset(heading);
            BlockPos floor = ahead.down();
            boolean floored = !world.getBlockState(floor).getCollisionShape(world, floor).isEmpty() && world.getFluidState(floor).isEmpty();
            if (walk == null && floored && safeToDig(world, ahead) && safeToDig(world, ahead.up()) && walked.add(ahead.toImmutable())) {
                digs.clear();
                for (BlockPos cell : new BlockPos[]{ahead.up(), ahead})
                    if (!world.getBlockState(cell).isAir() && !world.getBlockState(cell).isReplaceable()) digs.add(cell);
                stepTarget = ahead;
                return digNext(body);
            }
            heading = heading.rotateYClockwise();
            turns++;
        }
        // Walled in at this height: one more down, if the ground under her holds.
        if (canDigDown(world, feet)) return digDown(body, feet);
        var stair = EscapeRoute.stair(body, feet, walked);
        if (stair != null) {
            walked.add(stair);
            digs.clear();
            digs.add(feet.up(2));
            digs.add(stair);
            digs.add(stair.up());
            stepTarget = stair;
            return digNext(body);
        }
        if (body.getWorld().isSkyVisible(feet.up())) return Outcome.fail("start", "no_safe_descent", facts(body));
        return climbOrStop(body, feet);
    }

    private Outcome climbOrStop(HerBody body, BlockPos feet) {
        if (pillars < MAX_PILLAR && EscapeRoute.clearCeiling(body, feet.up(2))) {
            digs.clear();
            stepTarget = null;
            return Outcome.RUNNING;
        }
        Outcome climb = startPillar(body);
        return climb != null ? climb : Outcome.fail("start", "no_safe_dig", facts(body));
    }

    private boolean canDigDown(ServerWorld world, BlockPos feet) {
        BlockPos under = feet.down(), floor = feet.down(2);
        return !world.getBlockState(floor).getCollisionShape(world, floor).isEmpty() && world.getFluidState(floor).isEmpty()
            && !world.getBlockState(under).isAir() && safeToDig(world, under);
    }

    private Outcome digDown(HerBody body, BlockPos feet) {
        digs.clear();
        digs.add(feet.down());
        stepTarget = null;
        return digNext(body);
    }

    /** Swimming or sinking in water, nothing under her feet. */
    /** In water too deep to stand in: bobbing in shallow water or on a lily pad is not afloat. */
    public static boolean afloat(HerBody body) {
        if (body.isSubmergedInWater() && body.getAir() <= 220) return true;
        if (!body.isTouchingWater() || body.isOnGround()) return false;
        var world = body.getWorld();
        BlockPos feet = body.navigator.feet();
        return !Navigator.canStand(world, feet) && !Navigator.canStand(world, feet.down());
    }

    /** Inside a block (sand that fell on her feet) rather than standing in open air. */
    static boolean embedded(HerBody body) {
        return !body.getWorld().isSpaceEmpty(body, body.getBoundingBox().contract(1.0e-4));
    }

    /** Beds, doors, chests, furnaces and the like: hers or someone's, never dug through to get somewhere. */
    public static boolean belongings(BlockState state) {
        return state.hasBlockEntity() || state.isIn(net.minecraft.registry.tag.BlockTags.BEDS) || state.isIn(net.minecraft.registry.tag.BlockTags.DOORS)
            || state.isIn(net.minecraft.registry.tag.BlockTags.TRAPDOORS) || state.isIn(net.minecraft.registry.tag.BlockTags.FENCE_GATES)
            || state.isOf(net.minecraft.block.Blocks.CRAFTING_TABLE);
    }

    static boolean safeToDig(ServerWorld world, BlockPos pos) {
        return safeToDig(world, pos, false);
    }

    static boolean safeToDig(ServerWorld world, BlockPos pos, boolean underHut) {
        BlockState state = world.getBlockState(pos);
        if (state.isAir() || state.isReplaceable() && state.getFluidState().isEmpty()) return true;
        // Sand and gravel are fine: what falls in is dug again (see digNext).
        return state.getFluidState().isEmpty() && !belongings(state) && !OwnerBlocks.isOwners(pos)
            && (!OwnerBlocks.inHome(pos) || underHut && !OwnerBlocks.inHome(pos.down())
                && !state.isIn(net.minecraft.registry.tag.BlockTags.PLANKS))
            && !Things.couldFlood(world, pos)
            && state.getHardness(world, pos) >= 0 && state.getHardness(world, pos) < 20;
    }

    /**
     * One step home, on the side home lies most (or the other side when that is barred): walk when she can, else
     * tunnel at this height, else a stair up when home is higher or the ground ahead too. Null when neither side goes.
     */
    private Outcome homeStep(HerBody body, BlockPos feet) {
        var world = body.getWorld();
        int dx = toward.getX() - feet.getX(), dz = toward.getZ() - feet.getZ();
        Direction alongX = dx >= 0 ? Direction.EAST : Direction.WEST, alongZ = dz >= 0 ? Direction.SOUTH : Direction.NORTH;
        Direction[] sides = Math.abs(dx) >= Math.abs(dz) ? new Direction[]{alongX, alongZ} : new Direction[]{alongZ, alongX};
        // A saved door-wall anchor is the solid floor, not a place to stand in.
        // Just tunnelling to one below it can leave the whole last rise impassable.
        int level = toward.getY() - 1;
        if (confirmRoute && Navigator.loaded(world, toward))
            level = toward.getY() + (world.getBlockState(toward).isSolidBlock(world, toward) ? 1 : 0);
        boolean climb = feet.getY() < level;
        for (Direction side : sides) {
            BlockPos walk = Navigator.step(world, feet, side.getOffsetX(), side.getOffsetZ());
            if (walk != null && (!climb || walk.getY() >= feet.getY()) && walked.add(walk.toImmutable())) {
                heading = side;
                digs.clear();
                stepTarget = walk;
                return digNext(body);
            }
            BlockPos ahead = feet.offset(side);
            BlockPos floor = ahead.down();
            boolean floored = !world.getBlockState(floor).getCollisionShape(world, floor).isEmpty() && world.getFluidState(floor).isEmpty();
            if (!climb && floored && safeToDig(world, ahead) && safeToDig(world, ahead.up()) && walked.add(ahead.toImmutable())) {
                heading = side;
                digs.clear();
                for (BlockPos cell : new BlockPos[]{ahead.up(), ahead})
                    if (!world.getBlockState(cell).isAir() && !world.getBlockState(cell).isReplaceable()) digs.add(cell);
                stepTarget = ahead;
                return digNext(body);
            }
            BlockPos next = ahead.up();
            boolean up = world.getBlockState(ahead).isSolidBlock(world, ahead);
            for (BlockPos cell : new BlockPos[]{feet.up(2), next, next.up()}) up &= safeToDig(world, cell);
            if (up && walked.add(next.toImmutable())) {
                heading = side;
                digs.clear();
                for (BlockPos cell : new BlockPos[]{feet.up(2), next, next.up()})
                    if (!world.getBlockState(cell).isAir() && !world.getBlockState(cell).isReplaceable()) digs.add(cell);
                stepTarget = next;
                return digNext(body);
            }
            turns++;
        }
        return null;
    }

    /** One stair: clear headroom above her, the two cells of the next step, then walk up onto it. */
    private Outcome nextStep(HerBody body) {
        // Failed jumps and crumbling cave floors can move her eyes a full block
        // during a dig. Recompute headroom only after landing, never from mid-air.
        if (!body.isOnGround() && !body.isTouchingWater() && !embedded(body)) {
            body.stopMovement();
            if (++settlingTicks <= 40) return Outcome.RUNNING;
            return Outcome.fail("start", "still_underground", facts(body));
        }
        settlingTicks = 0;
        var world = body.getWorld();
        var trunk = body.navigator.feet().down();
        // A five-block drop can be a possible exit for a healthy explorer.
        // On the trunk we can finish descending without taking fall damage.
        if (canopySteps > 0 && steps < MAX_STEPS && world.getBlockState(trunk).isIn(net.minecraft.registry.tag.BlockTags.LOGS)
                && world.getBlockState(trunk.down()).isOf(world.getBlockState(trunk).getBlock())
                && !OwnerBlocks.nearPlacement(trunk) && PlanService.gatheringArea(body).test(trunk)
                && canDigDown(world, trunk.up())) {
            steps++;
            return digDown(body, trunk.up());
        }
        if (free(body) && !cutOffFromHome(body)) return done(body);
        if (++steps > (cutOff ? MAX_STEPS + MAX_HOME_STEPS : MAX_STEPS)) return Outcome.fail("start", "still_underground", facts(body));
        if (afloat(body)) {
            if (swimTicks == 0 && findAir(body)) return swimToAir(body);
            // A flooded hole with no shore to swim to: climb out on blocks.
            Outcome climb = startPillar(body);
            if (climb != null) return climb;
            if (!plugged && stopSideInflow(body)) {
                plugged = true;
                drainTicks = 40;
                body.navigator.cancel();
                body.stopMovement();
                return Outcome.RUNNING;
            }
            return Outcome.fail("start", "water_no_support", facts(body));
        }
        BlockPos feet = body.navigator.feet();
        if (embedded(body)) {
            // Sand or gravel landed in her feet or head cell and there was no side to step out to: dig it.
            digs.clear();
            for (BlockPos cell : new BlockPos[] {feet.up(), feet})
                if (!world.getBlockState(cell).getCollisionShape(world, cell).isEmpty() && safeToDig(world, cell, true)) digs.add(cell);
            if (!digs.isEmpty()) { stepTarget = feet; return digNext(body); }
        }
        if (descend) return descendStep(body);
        if (cutOff || homeward && free(body)) {
            cutOff = true;
            Outcome home = homeStep(body, feet);
            if (home != null) return home;
        }
        for (int attempt = 0; attempt < 4; attempt++) {
            BlockPos ahead = feet.offset(heading);
            if (Navigator.canStand(world, ahead) && safeToDig(world, ahead.up(2)) && walked.add(ahead.toImmutable())) {
                // Open floor ahead at this level: walk on until the wall, then climb.
                digs.clear();
                stepTarget = ahead;
                return digNext(body);
            }
            BlockPos next = ahead.up();
            BlockPos[] cells = {feet.up(2), next, next.up()};
            BlockState support = world.getBlockState(ahead);
            boolean ok = (support.isSolidBlock(world, ahead) || support.isOf(net.minecraft.block.Blocks.MUD))
                && safeToDig(world, ahead.up(2));
            for (BlockPos cell : cells) ok &= safeToDig(world, cell);
            if (ok) {
                digs.clear();
                for (BlockPos cell : cells) if (!world.getBlockState(cell).isAir() && !world.getBlockState(cell).isReplaceable()) digs.add(cell);
                stepTarget = next;
                return digNext(body);
            }
            heading = heading.rotateYClockwise();
            turns++;
        }
        // No way up from here (every stair would open into water, an underground lake over her head): tunnel along at
        // this height, away from the water, and look for a way up from there (acceptance 1, seeds 101 and 7: she had
        // mined a shaft under a lake shore, gave up at once, and stood in it for three days).
        // If buried directly under the floor, allow a level escape through the lowest
        // layer of soil in the saved box. Never use the floor itself as a staircase.
        boolean underHut = OwnerBlocks.nearHome(feet, 0);
        if (underHut) {
            // At the very edge, step onto the open bank instead of turning back
            // under the floor to excavate another row of the foundation.
            Outcome bank = stepOff(body, feet, true);
            if (bank != null) return bank;
        }
        for (int attempt = 0; attempt < 4; attempt++) {
            BlockPos ahead = feet.offset(heading);
            BlockPos floor = ahead.down();
            boolean floored = !world.getBlockState(floor).getCollisionShape(world, floor).isEmpty() && world.getFluidState(floor).isEmpty();
            if (floored && safeToDig(world, ahead, underHut) && safeToDig(world, ahead.up(), underHut) && walked.add(ahead.toImmutable())) {
                digs.clear();
                for (BlockPos cell : new BlockPos[]{ahead.up(), ahead})
                    if (!world.getBlockState(cell).isAir() && !world.getBlockState(cell).isReplaceable()) digs.add(cell);
                stepTarget = ahead;
                return digNext(body);
            }
            heading = heading.rotateYClockwise();
            turns++;
        }
        // Seed 101: on a single block in a low chamber, every neighbour has a floor one block
        // lower. She cannot jump or build a stair here. Step down once onto dry ground to get
        // her head clear, only after trying every upward and level route.
        Outcome lower = stepOff(body, feet, false);
        if (lower != null) return lower;
        // Nothing she may dig (rock too hard, water all round): climb out on blocks.
        return climbOrStop(body, feet);
    }

    private Outcome stepOff(HerBody body, BlockPos feet, boolean openBank) {
        if (steppedOff || !body.isOnGround()) return null;
        var world = body.getWorld();
        for (Direction side : Direction.Type.HORIZONTAL) {
            BlockPos landing = Navigator.step(world, feet, side.getOffsetX(), side.getOffsetZ());
            if (landing == null || landing.getY() != feet.getY() - 1
                || openBank && (OwnerBlocks.nearHome(landing, 0) || !world.isSkyVisible(landing.up()))
                || !Navigator.canStand(world, landing) || !world.getFluidState(landing).isEmpty()
                || !walked.add(landing.toImmutable())) continue;
            steppedOff = true;
            walked.add(feet.toImmutable());
            heading = side;
            digs.clear();
            stepTarget = landing;
            return digNext(body);
        }
        return null;
    }

    /** In a frozen lake the nearest surface is not directly overhead. Look for
     * a connected, two-block-deep opening. Swim there without changing the lake. */
    private boolean findAir(HerBody body) {
        if (!body.isSubmergedInWater()) return false;
        var world = body.getWorld();
        var start = body.getBlockPos();
        for (int rise = 0; rise < 4 && clearWater(world, start.up()); rise++) start = start.up();
        if (!clearWater(world, start) || !clearWater(world, start.down()) || Navigator.canSwim(world, start)) return false;
        var queue = new ArrayDeque<BlockPos>();
        var previous = new java.util.HashMap<BlockPos, BlockPos>();
        previous.put(start, start);
        queue.add(start);
        while (!queue.isEmpty() && previous.size() < 320) {
            var here = queue.poll();
            for (var dir : Direction.Type.HORIZONTAL) {
                var side = here.offset(dir);
                if (previous.containsKey(side) || !clearWater(world, side) || !clearWater(world, side.down())) continue;
                previous.put(side, here);
                if (Navigator.canSwim(world, side) || Navigator.canSwim(world, side.up())) {
                    for (var step = side; !step.equals(start); step = previous.get(step)) airRoute.addFirst(step);
                    body.navigator.cancel();
                    return true;
                }
                queue.add(side);
            }
        }
        return false;
    }

    private static boolean clearWater(ServerWorld world, BlockPos pos) {
        return world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4)
            && world.getWorldBorder().contains(pos) && world.getBlockState(pos).isOf(Blocks.WATER);
    }

    private Outcome swimToAir(HerBody body) {
        var target = airRoute.getFirst();
        if (!body.isSubmergedInWater() || ++swimTicks > 160 || !clearWater(body.getWorld(), target)) {
            airRoute.clear();
            body.stopMovement();
            if (!body.isSubmergedInWater()) return start(body);
            return Outcome.fail("start", "still_in_water", facts(body));
        }
        double dx = target.getX() + .5 - body.getX(), dz = target.getZ() + .5 - body.getZ();
        double gap = Math.hypot(dx, dz);
        if (gap < .32 && airRoute.size() > 1) airRoute.removeFirst();
        body.look((float) Math.toDegrees(Math.atan2(-dx, dz)), -15);
        body.setMovement((float) Math.min(1, gap * 1.6), 0, true, false, false);
        return Outcome.RUNNING;
    }

    /** Under a low ceiling a waterfall can pin her beneath its lip. Seal just the
     * falling stream where it turns sideways, then wait for vanilla to drain it.
     * Never block a source, open water, a waterlogged block or a player build. */
    private boolean stopSideInflow(HerBody body) {
        var world = body.getWorld();
        BlockPos head = body.navigator.feet().up();
        var water = world.getBlockState(head);
        if (!water.isOf(Blocks.WATER) || water.getFluidState().isStill()
            || !world.getBlockState(head.up()).isSolidBlock(world, head.up())) return false;
        for (Direction side : Direction.Type.HORIZONTAL) {
            BlockPos inlet = head.offset(side);
            var stream = world.getBlockState(inlet);
            if (!stream.isOf(Blocks.WATER) || stream.getFluidState().isStill()
                || !world.getFluidState(inlet.up()).isIn(FluidTags.WATER)
                || !world.getBlockState(inlet.down()).isSolidBlock(world, inlet.down())
                || OwnerBlocks.nearPlacement(inlet) || OwnerBlocks.nearHome(inlet, 1)
                || !world.canEntityModifyAt(body, inlet) || !PlanService.gatheringArea(body).test(inlet)) continue;
            if (body.hands.placeInto(inlet, DigIn.filler(body)).isAccepted()
                && world.getFluidState(inlet).isEmpty()) return true;
        }
        return false;
    }

    /** Jump and put a block in under her feet, as a player does; null when she can't (no blocks, no headroom). */
    private Outcome startPillar(HerBody body) {
        if (pillars >= MAX_PILLAR || body.hands.count(DigIn.COVER) == 0) return null;
        var world = body.getWorld();
        BlockPos feet = body.navigator.feet();
        if (!world.getBlockState(feet.up(2)).getCollisionShape(world, feet.up(2)).isEmpty()) return null;
        BlockState here = world.getBlockState(feet);
        if (!here.isReplaceable() && !here.isAir()) return null;
        // Something to set the block against: the floor or a wall beside the cell (not the open sea).
        boolean support = false;
        for (Direction side : new Direction[]{Direction.DOWN, Direction.NORTH, Direction.SOUTH, Direction.EAST, Direction.WEST}) {
            BlockPos next = feet.offset(side);
            BlockState state = world.getBlockState(next);
            support |= !state.isReplaceable() && !state.getCollisionShape(world, next).isEmpty();
        }
        if (!support) return null;
        pillarFrom = feet.toImmutable();
        pillarTicks = 0;
        pillars++;
        body.navigator.cancel();
        return Outcome.RUNNING;
    }

    private Outcome tickPillar(HerBody body) {
        var world = body.getWorld();
        if (++pillarTicks > 80) {
            body.stopMovement();
            pillarFrom = null;
            return Outcome.fail("start", "could_not_climb", facts(body));
        }
        BlockState cell = world.getBlockState(pillarFrom);
        if (!cell.isReplaceable() && !cell.isAir()) {
            // The block is in: wait to land on it.
            body.setMovement(0, 0, false, false, false);
            if (body.isOnGround() || pillarTicks > 40) {
                pillarFrom = null;
                return nextStep(body);
            }
            return Outcome.RUNNING;
        }
        if (EscapeRoute.center(body, pillarFrom)) return Outcome.RUNNING;
        body.setMovement(0, 0, true, false, false);
        if (body.getBoundingBox().minY >= pillarFrom.getY() + 1.0) body.hands.placeInto(pillarFrom, DigIn.filler(body));
        return Outcome.RUNNING;
    }

    private Outcome changeDirection(HerBody body) {
        digs.clear();
        redigs = 0;
        heading = heading.rotateYClockwise();
        return nextStep(body);
    }

    private Outcome digNext(HerBody body) {
        while (!digs.isEmpty()) {
            BlockPos cell = digs.peek();
            var state = body.getWorld().getBlockState(cell);
            // Done once it stays open: sand or gravel that slides in is dug again, a few times at most.
            if (state.isAir() || state.isReplaceable() && state.getFluidState().isEmpty() || ++redigs > 24) { digs.poll(); continue; }
            if (body.hands.startDig(cell, OwnerBlocks.inHome(cell))) return Outcome.RUNNING;
            if (++lostSight <= 3) return changeDirection(body);
            return Outcome.fail("start", "could_not_dig", withRefusal(facts(body), body));
        }
        redigs = 0;
        if (stepTarget == null) {
            // Dug the block under her: she drops onto the next one.
            landing = true;
            landingTicks = 0;
            return Outcome.RUNNING;
        }
        Outcome walk = body.navigator.start(stepTarget, 0);
        if (walk.failed()) {
            // The step is not standable after all (no floor): try another way round.
            heading = heading.rotateYClockwise();
            return nextStep(body);
        }
        return walk.running() ? walk : nextStep(body);
    }

    @Override
    public Outcome tick(HerBody body) {
        if (!airRoute.isEmpty()) return swimToAir(body);
        if (drainTicks > 0) {
            if (--drainTicks > 0 && body.isTouchingWater()) return Outcome.RUNNING;
            drainTicks = 0;
            return nextStep(body);
        }
        if (pillarFrom != null) return tickPillar(body);
        if (landing) {
            if (++landingTicks > 40 || body.isOnGround() && landingTicks > 2) { landing = false; return nextStep(body); }
            return Outcome.RUNNING;
        }
        if (body.hands.digging()) {
            Outcome step = body.hands.tickDig();
            if (step.running()) return step;
            if (step.failed()) {
                if ("out_of_sight".equals(step.reason()) && ++lostSight <= 3) {
                    return changeDirection(body);
                }
                var details = withRefusal(facts(body), body);
                details.addProperty("digFailure", step.reason());
                return Outcome.fail("start", "could_not_dig", details);
            }
            return digNext(body);
        }
        if (body.navigator.active()) {
            Outcome step = body.navigator.tick();
            if (step.running()) return step;
            if (step.failed()) { heading = heading.rotateYClockwise(); return nextStep(body); }
        }
        return nextStep(body);
    }

    private static JsonObject withRefusal(JsonObject facts, HerBody body) {
        if (body.hands.digRefusal != null) facts.addProperty("why", body.hands.digRefusal);
        return facts;
    }

    private JsonObject facts(HerBody body) {
        var facts = new JsonObject();
        facts.add("at", Things.pos(body.getBlockPos()));
        facts.addProperty("steps", steps);
        facts.addProperty("turns", turns);
        if (canopySteps > 0) facts.addProperty("canopySteps", canopySteps);
        if (plugged) facts.addProperty("pluggedInlet", true);
        if (swimTicks > 0) facts.addProperty("swamToAir", swimTicks);
        return facts;
    }

    private Outcome done(HerBody body) {
        return Outcome.ok(true, facts(body));
    }
}
