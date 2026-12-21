package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.item.BlockItem;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/**
 * A night with no home: dig three blocks straight down, cover the hole at ground level over her head,
 * wait for morning, then dig two steps up and walk out. What a player does on their first night.
 */
public final class DigIn implements Skill {
    private enum Phase { SETTLE, WALK, RIM, PICKUP, RETURN, CENTER, DIG, FALL, COVER, WAIT, EXIT, CLIMB }
    static final Predicate<ItemStack> COVER = stack -> stack.getItem() instanceof BlockItem item
        && item.getBlock().getDefaultState().isFullCube(net.minecraft.world.EmptyBlockView.INSTANCE, BlockPos.ORIGIN)
        && !(item.getBlock() instanceof net.minecraft.block.FallingBlock)
        && !DigOut.belongings(item.getBlock().getDefaultState());

    /** Keep the three wool for her bed and the wood for her tools when there is rubble to hand. */
    static Predicate<ItemStack> filler(HerBody body) {
        Predicate<ItemStack> loose = stack -> stack.isOf(net.minecraft.item.Items.DIRT)
            || stack.isOf(net.minecraft.item.Items.COBBLESTONE) || stack.isOf(net.minecraft.item.Items.COBBLED_DEEPSLATE)
            || stack.isOf(net.minecraft.item.Items.GRANITE) || stack.isOf(net.minecraft.item.Items.ANDESITE)
            || stack.isOf(net.minecraft.item.Items.DIORITE);
        if (body.hands.count(loose) > 0) return loose;
        Predicate<ItemStack> spare = COVER.and(stack -> !stack.isIn(net.minecraft.registry.tag.ItemTags.WOOL));
        return body.hands.count(spare) > 0 ? spare : COVER;
    }
    private final int fixedWait;
    private final Deque<BlockPos> exitDigs = new ArrayDeque<>();
    private Phase phase;
    private BlockPos top;
    private Direction exit;
    private boolean carriesCover;
    private boolean sandLid;
    private int pickupTicks;
    private net.minecraft.block.Block sand;
    private int matchingSand(HerBody body) { return body.hands.count(sand.asItem()); }
    private boolean canHarvestStone;
    private int depth;
    private int waited;
    private int dawnChecks;
    private int guardedExit;
    private int falling;
    private int centering;
    private int settling;
    /** Mid-step, mid-jump or just knocked back when asked: wait this long for her feet to land before giving up. */
    static final int MAX_SETTLE = 60;

    /** Above 0: badly hurt, she stays in until her health is back to this, even by day. */
    private final int untilHealth;
    /** Healing needs a nearly full stomach; past this she comes out anyway (to eat). */
    static final int MAX_HEAL_WAIT = 20 * 120;

    public DigIn() { this(0, 0); }

    /** With {@code fixedWait} > 0 she stays that many ticks instead of until morning (tests). */
    public DigIn(int fixedWait) { this(fixedWait, 0); }

    public DigIn(int fixedWait, int untilHealth) { this.fixedWait = fixedWait; this.untilHealth = untilHealth; }

    @Override public String name() { return "dig_in"; }

    private static boolean diggable(ServerWorld world, BlockPos pos) {
        BlockState state = world.getBlockState(pos);
        return !state.isAir() && state.getFluidState().isEmpty() && !OwnerBlocks.isKept(pos) && !Things.nearFluid(world, pos) && !DigOut.belongings(state)
            && state.getHardness(world, pos) >= 0 && state.getHardness(world, pos) < 3 && !state.isIn(BlockTags.LEAVES)
            && (!(state.getBlock() instanceof net.minecraft.block.FallingBlock) || state.isOf(Blocks.SAND) || state.isOf(Blocks.RED_SAND));
    }

    private static boolean openOrDiggable(ServerWorld world, BlockPos pos) {
        BlockState state = world.getBlockState(pos);
        return (state.isAir() || state.isReplaceable()) && state.getFluidState().isEmpty() || diggable(world, pos);
    }

    private static boolean solid(ServerWorld world, BlockPos pos) {
        var state = world.getBlockState(pos);
        return state.isSolidBlock(world, pos) || state.isOf(Blocks.MUD);
    }

    /** Hiding to heal: health still low and coming back (a nearly full stomach), for two minutes at most. */
    private boolean healing(HerBody body) {
        return untilHealth > 0 && body.getHealth() < untilHealth && body.getHungerManager().getFoodLevel() >= 18 && waited < MAX_HEAL_WAIT;
    }

    /** Only an intact lid over her actual head counts as shelter. */
    public boolean covered(HerBody body) {
        return phase == Phase.WAIT && top != null && body.navigator.feet().equals(top.down(3))
            && solid(body.getWorld(), top.down()) && body.getAir() > 100 && !body.isSubmergedInWater();
    }

    /** The lid is no longer reliable cover during the morning climb. Report
     * the short exit separately while her feet are still below the rim. */
    public boolean exiting(HerBody body) {
        if (top == null || (phase != Phase.EXIT && phase != Phase.CLIMB)) return false;
        var feet = body.navigator.feet();
        return feet.getY() < top.getY() && feet.isWithinDistance(top, 4);
    }

    private boolean guarded(HerBody body) {
        if (fixedWait > 0 || !covered(body) || guardedExit >= 1200) return false;
        if (guardedExit % 10 == 0 && Things.threats(body, 9).stream()
            .noneMatch(t -> t.getBlockY() >= top.getY() - 1)) return false;
        guardedExit++;
        return true;
    }

    private boolean night(HerBody body) {
        if (fixedWait > 0) return waited < fixedWait;
        long time = Math.floorMod(body.getWorld().getTimeOfDay(), 24_000L);
        // A bed accepts a sleeping player only until 23460. It can still be
        // dangerous outside at that instant. Give the new day time to brighten.
        return time >= 11_300 || body.getWorld().isThundering() || (time < 600 && ++dawnChecks < 800);
    }

    @Override
    public Outcome start(HerBody body) {
        // Asked the moment a walk or a flight was cut short she is often still in the air for a few ticks; failing then
        // barred digging in for minutes and left her standing outside all night (seed 20261209, accept-2).
        if (!body.isOnGround()) { phase = Phase.SETTLE; return Outcome.RUNNING; }
        return settled(body);
    }

    private Outcome settled(HerBody body) {
        var world = body.getWorld();
        BlockPos here = body.navigator.feet();
        carriesCover = body.hands.count(COVER) > 0;
        canHarvestStone = body.hands.canHarvest(Blocks.STONE.getDefaultState());
        String why = unsuitable(world, here);
        if (why == null) return begin(body, here);
        // Not here (rock too hard, a slope, a cave below): look around for ground that will do.
        BlockPos site = findSite(world, here);
        // A single layer of water is walkable, but it is not ground for
        // a shelter. If already standing in it, look for a nearby bank.
        // Do not cross water from dry land or set out for a distant shore.
        if (site == null && !world.getFluidState(here).isEmpty() && Navigator.canStand(world, here)
            && body.getAir() > 220 && !body.isSubmergedInWater() && Things.threats(body, 16).isEmpty()) {
            site = Navigator.nearestLand(world, here, 480,
                at -> here.getSquaredDistance(at) <= 12 * 12 && unsuitable(world, at) == null);
        }
        if (site == null) return Outcome.fail("target", why);
        top = site;
        phase = Phase.WALK;
        Outcome walk = body.navigator.start(site, 0);
        if (walk.failed()) return Outcome.fail("target", why);
        return walk.running() ? walk : begin(body, site);
    }

    /** Why this spot will not do, or null when it will (and then {@link #exit} is set). */
    private String unsuitable(ServerWorld world, BlockPos at) {
        exit = null;
        for (int down = 1; down <= 3; down++) if (!diggable(world, at.down(down))) return "ground_not_diggable";
        // Something to cover the hole with: carried, or what she digs out (earth, or stone with a pickaxe).
        BlockState first = world.getBlockState(at.down());
        // Collect the fourth sand block from the exit rim first. Sand itself falls,
        // so only a crafted sandstone block can be used as the lid.
        sand = first.getBlock();
        sandLid = !carriesCover && (sand == Blocks.SAND || sand == Blocks.RED_SAND)
            && world.getBlockState(at.down(2)).isOf(sand) && world.getBlockState(at.down(3)).isOf(sand);
        if (!sandLid && !carriesCover && !first.isIn(BlockTags.DIRT) && !(canHarvestStone && first.isIn(BlockTags.PICKAXE_MINEABLE))) return "nothing_to_cover_with";
        if (!solid(world, at.down(4))) return "hollow_below";
        // The lid needs one solid edge to rest against; the walls beside her body must all be solid.
        boolean edge = false;
        for (Direction side : Direction.Type.HORIZONTAL) edge |= solid(world, at.down().offset(side));
        if (!edge) return "no_edge_for_cover";
        for (Direction side : Direction.Type.HORIZONTAL) for (int down = 2; down <= 3; down++)
            if (!solid(world, at.down(down).offset(side))) return "open_walls";
        for (Direction side : Direction.Type.HORIZONTAL) {
            BlockPos step = at.offset(side), next = step.offset(side);
            if (sandLid && (!world.getBlockState(step.down()).isOf(sand)
                || !world.getBlockState(step).isAir() || !world.getBlockState(next).isAir())) continue;
            if (world.getBlockState(step).getBlock() instanceof net.minecraft.block.FallingBlock
                || world.getBlockState(next).getBlock() instanceof net.minecraft.block.FallingBlock) continue;
            if (openOrDiggable(world, step.down(2)) && openOrDiggable(world, step.down()) && solid(world, step.down(3))
                && openOrDiggable(world, next.down()) && solid(world, next.down(2))) { exit = side; break; }
        }
        return exit == null ? "no_way_out" : null;
    }

    private BlockPos findSite(ServerWorld world, BlockPos here) {
        // Follow walkable ground instead of picking the closest point in a +/-3 vertical slice.
        // Seed 681007: the ridge was too narrow to dig in, with safe ground seven blocks below.
        return Navigator.nearestLand(world, here, 4200, false,
            at -> here.getSquaredDistance(at) <= 40 * 40 && unsuitable(world, at) == null);
    }

    private Outcome begin(HerBody body, BlockPos at) {
        var world = body.getWorld();
        if (!body.navigator.feet().equals(at) || unsuitable(world, at) != null) return Outcome.fail("target", "site_changed");
        top = at;
        if (sandLid) {
            phase = Phase.RIM;
            return body.hands.startDig(top.offset(exit).down()) ? Outcome.RUNNING : Outcome.fail("target", "could_not_dig");
        }
        return shaft(body);
    }

    private Outcome shaft(HerBody body) {
        // A foot on the next block can support the entire player over an empty shaft.
        // Step in with normal movement and bleed off momentum before removing the floor.
        body.stopMovement();
        if (!top.equals(body.navigator.feet()) || ++centering > 40) return Outcome.fail("target", "site_changed");
        double dx = top.getX() + .5 - body.getX(), dz = top.getZ() + .5 - body.getZ();
        var velocity = body.getVelocity();
        if (!body.isOnGround() || Math.abs(dx) > .11 || Math.abs(dz) > .11 || velocity.horizontalLengthSquared() > .001) {
            phase = Phase.CENTER;
            dx -= velocity.x * 1.2;
            dz -= velocity.z * 1.2;
            body.look((float) Math.toDegrees(Math.atan2(-dx, dz)), 0);
            body.setMovement((float) Math.min(.65, Math.hypot(dx, dz) * 3.5), 0, false, false, false);
            return Outcome.RUNNING;
        }
        phase = Phase.DIG;
        depth = 0;
        return body.hands.startDig(top.down()) ? Outcome.RUNNING : Outcome.fail("target", "could_not_dig", Things.reason(body.hands.digRefusal));
    }

    @Override
    public Outcome tick(HerBody body) {
        var world = body.getWorld();
        switch (phase) {
            case SETTLE -> {
                if (body.isOnGround()) return settled(body);
                if (++settling >= MAX_SETTLE) return Outcome.fail("start", "not_on_ground");
                return Outcome.RUNNING;
            }
            case WALK -> {
                Outcome step = body.navigator.tick();
                if (step.running()) return step;
                if (step.failed()) return Outcome.fail("target", "no_place_to_dig");
                return begin(body, top);
            }
            case RIM -> {
                Outcome step = body.hands.tickDig();
                if (step.running() || step.failed()) return step;
                phase = Phase.PICKUP;
                var walk = body.navigator.start(top.offset(exit).down(), 0);
                return walk.failed() ? walk : Outcome.RUNNING;
            }
            case PICKUP -> {
                if (body.navigator.active()) {
                    var step = body.navigator.tick();
                    if (step.running() || step.failed()) return step;
                }
                if (matchingSand(body) > 0) {
                    pickupTicks = 0;
                    phase = Phase.RETURN;
                    var walk = body.navigator.start(top, 0);
                    return walk.failed() ? walk : Outcome.RUNNING;
                }
                return ++pickupTicks < 30 ? Outcome.RUNNING : Outcome.fail("target", "sand_not_collected");
            }
            case RETURN -> {
                if (body.navigator.active()) {
                    var step = body.navigator.tick();
                    if (step.running() || step.failed()) return step;
                }
                if (!body.navigator.feet().equals(top) || !body.isOnGround()) return Outcome.fail("target", "site_changed");
                return shaft(body);
            }
            case CENTER -> { return shaft(body); }
            case DIG -> {
                Outcome step = body.hands.tickDig();
                if (step.running()) return step;
                if (step.failed()) return Outcome.fail("target", "could_not_dig", Things.reason(step.reason()));
                depth++;
                phase = Phase.FALL;
                falling = 0;
                return Outcome.RUNNING;
            }
            case FALL -> {
                boolean landed = body.isOnGround() && body.navigator.feet().equals(top.down(depth));
                if (!landed) return ++falling < 30 ? Outcome.RUNNING : Outcome.fail("target", "missed_shaft");
                if (depth < 3) {
                    phase = Phase.DIG;
                    return body.hands.startDig(top.down(depth + 1)) ? Outcome.RUNNING : Outcome.fail("target", "could_not_dig", Things.reason(body.hands.digRefusal));
                }
                phase = Phase.COVER;
                return Outcome.RUNNING;
            }
            case COVER -> {
                if (!body.navigator.feet().equals(top.down(3))) return Outcome.fail("target", "missed_shaft");
                BlockPos lid = top.down();
                if (world.getBlockState(lid).isReplaceable()) {
                    if (sandLid && body.hands.count(COVER) == 0) {
                        if (matchingSand(body) < 4 && ++pickupTicks < 30) return Outcome.RUNNING;
                        var made = new Craft(sand == Blocks.RED_SAND ? "minecraft:red_sandstone" : "minecraft:sandstone", 1).start(body);
                        if (made.status() != Outcome.Status.OK) return Outcome.material("sand", 4, matchingSand(body));
                    }
                    if (body.hands.count(COVER) == 0) return Outcome.material("dirt", 1, 0);
                    var result = body.hands.placeInto(lid, filler(body));
                    if (!result.isAccepted() || world.getBlockState(lid).isReplaceable()) return Outcome.fail("target", "could_not_cover");
                }
                phase = Phase.WAIT;
                return Outcome.RUNNING;
            }
            case WAIT -> {
                body.stopMovement();
                if (!covered(body)) return Outcome.fail("target", "lost_cover");
                if (night(body) || healing(body) || guarded(body)) { waited++; return Outcome.RUNNING; }
                BlockPos step = top.offset(exit), next = step.offset(exit);
                exitDigs.add(top.down());
                exitDigs.add(step.down(2));
                exitDigs.add(step.down());
                exitDigs.add(next.down());
                phase = Phase.EXIT;
                return digNextExit(body);
            }
            case EXIT -> {
                Outcome step = body.hands.tickDig();
                if (step.running()) return step;
                return digNextExit(body);
            }
            case CLIMB -> {
                Outcome step = body.navigator.tick();
                if (step.running()) return step;
                var facts = new JsonObject();
                facts.addProperty("waitedTicks", waited);
                return step.status() == Outcome.Status.OK ? Outcome.ok(true, facts) : Outcome.fail("start", "stuck_in_pit", facts);
            }
        }
        return Outcome.fail("environment", "unknown_phase");
    }

    /** Open the lid, then two steps up toward the exit side, then walk out. */
    private Outcome digNextExit(HerBody body) {
        var world = body.getWorld();
        while (!exitDigs.isEmpty()) {
            BlockPos cell = exitDigs.poll();
            BlockState state = world.getBlockState(cell);
            if (state.isAir() || state.isReplaceable()) continue;
            if (body.hands.startDig(cell)) return Outcome.RUNNING;
            return Outcome.fail("start", "stuck_in_pit");
        }
        BlockPos out = top.offset(exit, 3);
        BlockPos landing = Navigator.canStand(world, out) ? out : Navigator.canStand(world, top.offset(exit, 2)) ? top.offset(exit, 2) : top.offset(exit, 2).down();
        phase = Phase.CLIMB;
        Outcome walk = body.navigator.start(landing, 0);
        return walk.running() ? walk : walk.status() == Outcome.Status.OK ? Outcome.ok(true) : Outcome.fail("start", "stuck_in_pit");
    }

    static boolean isStone(BlockState state) { return state.isOf(Blocks.STONE); }
}
