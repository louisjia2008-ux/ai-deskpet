package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.world.RaycastContext;

/** Pick up dropped items nearby by walking over them, the only way a player can. */
public final class Collect implements Skill {
    private final double radius;
    private boolean woodFirst;
    private boolean fibresOnly;
    private BlockPos bush;
    private BlockPos garden;
    private GardenRoute gardenRoute;
    private Pen excludedPen;
    private ItemEntity only;

    static Collect sticksAt(BlockPos start, int radius, BlockPos bush) {
        var collect = new Collect(6, start, radius, stack -> stack.isOf(net.minecraft.item.Items.STICK));
        collect.bush = bush;
        return collect;
    }

    static Collect single(ItemEntity item, BlockPos centre, int range) {
        var collect = new Collect(range * 2, centre, range, stack -> true);
        collect.only = item;
        return collect;
    }

    static Collect inGarden(BlockPos centre, boolean seeds, GardenRoute route) {
        var collect = new Collect(7, centre, 5, stack -> stack.isOf(seeds
            ? net.minecraft.item.Items.WHEAT_SEEDS : net.minecraft.item.Items.LEAF_LITTER));
        collect.garden = centre;
        collect.gardenRoute = route;
        return collect;
    }

    // A nearby egg can lure her through the gate with sowing seed still in hand.
    static Collect afterHarvest(HerBody body, int range) {
        var collect = new Collect(range);
        collect.excludedPen = Pen.of(body);
        return collect;
    }

    static Collect inField(BlockPos soil, GardenRoute route) {
        var collect = new Collect(7, soil, 5, stack -> stack.isOf(net.minecraft.item.Items.WHEAT)
            || stack.isOf(net.minecraft.item.Items.WHEAT_SEEDS));
        collect.garden = soil.up();
        collect.gardenRoute = route;
        return collect;
    }

    public static Collect forFibres() {
        Collect collect = new Collect(8);
        collect.fibresOnly = true;
        return collect;
    }

    private static boolean fibre(ItemEntity item) {
        return item.isAlive() && item.getOwner() == null && !dev.deskpet.minecraft.life.OwnerBlocks.nearPlacement(item.getBlockPos())
            && (item.getStack().isIn(net.minecraft.registry.tag.ItemTags.WOOL) || item.getStack().isOf(net.minecraft.item.Items.STRING));
    }

    public static boolean looseFibres(HerBody body) {
        return !body.getWorld().getEntitiesByClass(ItemEntity.class, new Box(body.getBlockPos()).expand(8, 4, 8), Collect::fibre).isEmpty();
    }

    public static Collect afterChopping() {
        return afterChopping(null);
    }

    public static Collect afterChopping(BlockPos stump) {
        Collect collect = new Collect(9);
        collect.woodFirst = true;
        collect.stump = stump;
        return collect;
    }
    private BlockPos stump;
    private BlockPos pruning;
    private int leavesCut;
    private final BlockPos mineStart;
    private final int mineRadius;
    private final Predicate<ItemStack> drop;
    private final Set<UUID> skipped = new HashSet<>();
    private ItemEntity current;
    private int picked;
    private int before;
    private int ticksOnItem;
    private int waitedForLogs;

    public Collect(double radius) {
        this(radius, null, 0, stack -> true);
    }

    /** Keep the same boundaries as the dig and ignore unrelated drops in a ravine. */
    Collect(double radius, BlockPos mineStart, int mineRadius, Predicate<ItemStack> drop) {
        this.radius = Math.min(16, radius);
        this.mineStart = mineStart;
        this.mineRadius = mineRadius;
        this.drop = drop;
    }

    @Override public String name() { return "collect"; }

    @Override
    public Outcome start(HerBody body) {
        before = totalItems(body);
        return next(body);
    }

    private int totalItems(HerBody body) {
        int total = 0;
        for (var stack : body.getInventory().getMainStacks()) {
            if (!fibresOnly || stack.isIn(net.minecraft.registry.tag.ItemTags.WOOL)
                || stack.isOf(net.minecraft.item.Items.STRING)) total += stack.getCount();
        }
        return total;
    }

    private Outcome next(HerBody body) {
        var box = new Box(body.getBlockPos()).expand(radius, woodFirst ? 6 : 4, radius);
        current = body.getWorld().getEntitiesByClass(ItemEntity.class, box, item -> item.isAlive() && !skipped.contains(item.getUuid())
                && (excludedPen == null || !excludedPen.covers(item.getBlockPos()))
                && (bush == null || item.getOwner() == null && bush.isWithinDistance(item.getBlockPos(), 2)
                    && !dev.deskpet.minecraft.life.OwnerBlocks.nearPlacement(item.getBlockPos()))
                && (garden == null || item.getOwner() == null && item.getBlockPos().getSquaredDistance(garden) <= 25
                    && !OwnerBlocks.nearPlacement(item.getBlockPos()) && !OwnerBlocks.isKept(item.getBlockPos())
                    && dev.deskpet.minecraft.plan.PlanService.gatheringArea(body).test(item.getBlockPos()))
                && (only == null || item == only) && (!fibresOnly || fibre(item)))
            .stream().filter(item -> drop.test(item.getStack())).min(Comparator
                .comparingInt((ItemEntity item) -> woodFirst && item.getStack().isIn(net.minecraft.registry.tag.ItemTags.LOGS) ? 0 : 1)
                .thenComparingDouble(item -> item.squaredDistanceTo(body))).orElse(null);
        if (current == null) {
            picked = Math.max(0, totalItems(body) - before);
            var facts = new JsonObject();
            facts.addProperty("picked", picked);
            return Outcome.ok(picked > 0, facts);
        }
        ticksOnItem = 0;
        // The last log can still be five blocks above the path. Don't mark
        // the item unreachable just because no one can stand in mid-air.
        // Bound the delay for the whole collection, including floating drops.
        if (woodFirst && !current.isOnGround() && current.getStack().isIn(net.minecraft.registry.tag.ItemTags.LOGS)
                && waitedForLogs < 24) {
            waitedForLogs++;
            current = null;
            return Outcome.RUNNING;
        }
        BlockPos cell = current.getBlockPos();
        var world = body.getWorld();
        var pen = Pen.of(body);
        if (pen != null && pen.covers(cell)) cell = pen.pickupFrom(body, current);
        if (!Navigator.canStand(world, cell)) {
            // An item can balance on the lip of a composter with its centre
            // over empty air. Eye reach there is not pickup range. Walk to
            // the floor under it rather than repeatedly aiming at the air.
            if (current.isOnGround() && Navigator.canStand(world, cell.down())) cell = cell.down();
            else if (Navigator.canStand(world, cell.up())) cell = cell.up();
        }
        double reach = Navigator.canStand(world, cell) ? 0 : 1.6;
        Outcome walk = gardenRoute != null ? gardenRoute.walk(body, cell, reach, false)
            : mineStart == null ? body.navigator.start(cell, reach)
            : body.navigator.startSurface(cell, reach, mineStart, mineRadius);
        if (walk.failed()) return retryOrSkip(body);
        return Outcome.RUNNING;
    }

    private boolean safeLeaf(HerBody body, BlockPos pos) {
        return pos.getSquaredDistance(stump) <= 12 && !OwnerBlocks.isKept(pos)
            && !OwnerBlocks.nearPlacement(pos) && BuildHut.canPrune(body, pos);
    }

    private Outcome retryOrSkip(HerBody body) {
        // A branch of the next tree can keep a low canopy alive over the drops.
        // Only open a short line to timber at the stump we have just cut.
        BlockPos cell = current.getBlockPos();
        if (stump != null && leavesCut < 3 && cell.getSquaredDistance(stump) <= 12
            && current.isAlive() && current.isOnGround() && current.getOwner() == null && current.getStack().isIn(ItemTags.LOGS)) {
            BlockPos through = cell.getY() <= stump.getY() ? cell.up() : cell.down();
            var hit = body.getWorld().raycast(new RaycastContext(body.getEyePos(), through.toCenterPos(),
                RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.ANY, body));
            BlockPos leaf = hit.getBlockPos();
            if (hit.getType() == HitResult.Type.BLOCK && safeLeaf(body, leaf)
                && body.hands.visible(leaf, null) != null && body.hands.startDig(leaf)) {
                body.navigator.cancel();
                pruning = leaf;
                leavesCut++;
                return Outcome.RUNNING;
            }
        }
        skipped.add(current.getUuid());
        return next(body);
    }

    @Override
    public Outcome tick(HerBody body) {
        if (current == null) return next(body);
        if (pruning != null) {
            if (current.isAlive() && safeLeaf(body, pruning)) {
                var step = body.hands.tickDig();
                if (step.running()) return step;
                if (step.failed()) skipped.add(current.getUuid());
            } else body.hands.cancelDig();
            pruning = null;
            return next(body);
        }
        if (!current.isAlive() || ++ticksOnItem > 240) {
            if (current.isAlive()) skipped.add(current.getUuid());
            body.navigator.cancel();
            return next(body);
        }
        if (!body.navigator.active()) {
            // Arrived (or gave up) but the item is still there, e.g. it bounced: step onto it directly.
            if (current.squaredDistanceTo(body) < 2.0) {
                body.hands.aimAt(current.getPos());
                body.setMovement(0.3f, 0, false, false, false);
                return Outcome.RUNNING;
            }
            return retryOrSkip(body);
        }
        Outcome step = body.navigator.tick();
        if (step.failed()) return retryOrSkip(body);
        return Outcome.RUNNING;
    }
}
