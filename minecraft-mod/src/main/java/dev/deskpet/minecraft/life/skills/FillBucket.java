package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Set;
import java.util.stream.StreamSupport;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.util.Hand;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;

/**
 * Fill an empty bucket from a still water source with open air above it, standing on the dry bank.
 * She never wades in for it. A source she cannot reach or fill from is skipped; three misses end the trip.
 */
public final class FillBucket implements Skill {
    private final int radius;
    private final boolean findShore;
    private BlockPos origin, stand;
    private final Set<BlockPos> missed = new HashSet<>();
    private BlockPos water;
    private int walking;
    private String why = "none";
    /** A house on a hill can be 70 blocks from the nearest river. The brain budgets the trip with the same reach. */
    static final int BANK_REACH = 88;

    public FillBucket(int radius) { this(radius, false); }

    public FillBucket(int radius, boolean findShore) {
        this.radius = Math.max(4, Math.min(32, radius));
        this.findShore = findShore;
    }

    @Override public String name() { return "fill_bucket"; }

    @Override public Outcome start(HerBody body) {
        if (body.hands.count(Items.BUCKET) == 0) {
            if (body.hands.count(Items.WATER_BUCKET) > 0) return done(body, false);
            return Outcome.material("minecraft:bucket", 1, 0);
        }
        origin = body.getBlockPos();
        return next(body);
    }

    private Outcome next(HerBody body) {
        body.navigator.cancel();
        if (missed.size() >= 3) return Outcome.fail("target", "no_reachable_water", facts());
        if (findShore) return shore(body);
        var world = body.getWorld();
        var feet = body.getBlockPos();
        water = StreamSupport.stream(BlockPos.iterate(feet.add(-radius, -4, -radius), feet.add(radius, 3, radius)).spliterator(), false)
            .filter(p -> !missed.contains(p) && Navigator.loaded(world, p) && source(body, p) && bank(body, p) != null)
            .map(BlockPos::toImmutable)
            .min(Comparator.comparingDouble(p -> p.getSquaredDistance(feet))).orElse(null);
        if (water == null) return Outcome.fail("target", "no_reachable_water", facts());
        walking = 0;
        var route = body.navigator.start(bank(body, water), 0); // reach 0: exactly that bank cell
        if (!route.running() && !close(body)) { why = "route"; missed.add(water); return next(body); }
        return Outcome.RUNNING;
    }

    /** The house can stand well above the river. Search from dry cells she can
     * walk to and back from, out to {@link #BANK_REACH}. */
    private Outcome shore(HerBody body) {
        var world = body.getWorld();
        var outside = PlanService.gatheringArea(body);
        water = null;
        stand = Navigator.nearestDryRoundTrip(world, body.getBlockPos(), 32000, cell -> {
            if (!cell.isWithinDistance(origin, BANK_REACH) || !world.isSkyVisible(cell) || !outside.test(cell)) return false;
            for (Direction d : Direction.Type.HORIZONTAL) for (int y = 0; y <= 1; y++) {
                var p = cell.offset(d).down(y);
                if (missed.contains(p) || !Navigator.loaded(world, p) || !source(body, p)
                    || !world.isSkyVisible(p.up()) || !outside.test(p) || OwnerBlocks.isKept(p) || OwnerBlocks.nearPlacement(p)) continue;
                water = p.toImmutable();
                return true;
            }
            return false;
        });
        if (stand == null || water == null) return Outcome.fail("target", "no_reachable_water", facts());
        walking = 0;
        var route = body.navigator.startDryWalk(stand);
        if (route.failed()) { why = "route"; missed.add(water); return next(body); }
        return Outcome.RUNNING;
    }

    private static boolean source(HerBody body, BlockPos p) {
        var world = body.getWorld();
        var fluid = world.getFluidState(p);
        return fluid.isIn(FluidTags.WATER) && fluid.isStill() && world.getBlockState(p).getBlock() == net.minecraft.block.Blocks.WATER
            && world.getBlockState(p.up()).isAir();
    }

    /** A dry cell beside the source, level with it or one higher, where she can stand. */
    private static BlockPos bank(HerBody body, BlockPos p) {
        var world = body.getWorld();
        for (int up = 0; up <= 1; up++) for (Direction side : Direction.Type.HORIZONTAL) {
            BlockPos q = p.offset(side).up(up);
            if (world.getFluidState(q).isEmpty() && world.getFluidState(q.down()).isEmpty() && Navigator.canStand(world, q)) return q;
        }
        return null;
    }

    private JsonObject facts() {
        var facts = new JsonObject();
        facts.addProperty("missed", missed.size());
        facts.addProperty("why", why);
        if (water != null) facts.add("water", Things.pos(water));
        return facts;
    }

    private boolean close(HerBody body) {
        return body.getEyePos().squaredDistanceTo(Vec3d.ofCenter(water)) <= 3.5 * 3.5;
    }

    private Outcome done(HerBody body, boolean progress) {
        var facts = new JsonObject();
        facts.addProperty("filled", body.hands.count(Items.WATER_BUCKET));
        if (water != null) facts.add("water", Things.pos(water));
        return Outcome.ok(progress, facts);
    }

    @Override public Outcome tick(HerBody body) {
        if (!source(body, water)) { why = "gone"; missed.add(water); return next(body); }
        if (findShore && (!Things.threats(body, 10).isEmpty() || body.getWorld().isThundering()))
            return Outcome.fail("environment", "unsafe_bank", facts());
        if (close(body) && (!findShore || body.getBlockPos().equals(stand)) && body.isOnGround() && !body.isTouchingWater()) {
            body.navigator.cancel();
            body.stopMovement();
            int before = body.hands.count(Items.WATER_BUCKET);
            if (!body.hands.hold(Items.BUCKET)) return Outcome.fail("material", "no_bucket");
            body.hands.aimAt(new Vec3d(water.getX() + 0.5, water.getY() + 0.85, water.getZ() + 0.5));
            if (body.interactionManager.interactItem(body, body.getWorld(), body.getMainHandStack(), Hand.MAIN_HAND).isAccepted()
                && body.hands.count(Items.WATER_BUCKET) > before) {
                body.swingHand(Hand.MAIN_HAND, true);
                return done(body, true);
            }
            why = "scoop";
            missed.add(water);
            return next(body);
        }
        if (++walking > (findShore ? 1500 : 600)) { why = "slow"; missed.add(water); return next(body); }
        var step = body.navigator.tick();
        if (step.failed() || !body.navigator.active() && !close(body)) { why = step.failed() ? "path:" + step.reason() : "short"; missed.add(water); return next(body); }
        return Outcome.RUNNING;
    }
}
