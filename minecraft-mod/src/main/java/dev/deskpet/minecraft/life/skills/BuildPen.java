package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.function.Predicate;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.math.BlockPos;

/** The pen needs no wand plan. Use the same hands and walking as Place, from the middle out. */
public final class BuildPen implements Skill {
    private static final Predicate<ItemStack> RAIL = stack -> stack.isIn(ItemTags.WOODEN_FENCES);
    private static final Predicate<ItemStack> GATE = stack -> stack.isIn(ItemTags.FENCE_GATES);
    private final BlockPos home;
    private final PenSite search;
    private Pen pen;
    private int placed, ticks, travel, settle, stalls;
    private boolean resumed;

    public BuildPen(BlockPos home) { this(home, null); }

    /** With her bed known, a new pen keeps out of the space where a monster stops her sleeping. */
    public BuildPen(BlockPos home, BlockPos bed) {
        this.home = home;
        search = new PenSite(home, bed);
    }

    @Override public String name() { return "build_pen"; }
    public int changes() { return placed; }

    @Override public Outcome start(HerBody body) {
        if (!OwnerBlocks.inHome(home) || !home.isWithinDistance(body.getBlockPos(), 48))
            return Outcome.fail("target", "not_near_home");
        pen = Pen.of(body);
        resumed = pen != null;
        var world = body.getWorld();
        if (resumed && (!pen.loaded(world) || !pen.gate().isWithinDistance(home, PenSite.RANGE + 4)))
            return Outcome.fail("target", "pen_unavailable");
        int rails = resumed ? pen.missing(world) : 17;
        if (body.hands.count(RAIL) < rails)
            return Outcome.material("#minecraft:wooden_fences", rails, body.hands.count(RAIL));
        if ((!resumed || !pen.hasGate(world)) && body.hands.count(GATE) == 0)
            return Outcome.material("#minecraft:fence_gates", 1, 0);
        return resumed ? walk(body) : Outcome.RUNNING;
    }

    private Outcome walk(HerBody body) {
        if (!safe(body)) return Outcome.fail("target", "pen_site_changed");
        var walk = body.navigator.startPasture(pen.at(0, 2), 0, home);
        settle = 4;
        return walk.failed() ? walk : Outcome.RUNNING;
    }

    private boolean safe(HerBody body) {
        return PenSite.clear(body, pen, resumed || placed > 0, PlanService.gatheringArea(body))
            && PenSite.approach(body.getWorld(), pen);
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 1200) return Outcome.fail("target", "pen_took_too_long");
        if (pen == null) {
            if (search.exhausted()) return Outcome.fail("target", "no_flat_site");
            pen = search.next(body);
            return pen == null ? Outcome.RUNNING : walk(body);
        }
        if (body.navigator.active()) {
            if (placed == 0) travel++;
            var step = body.navigator.tick();
            if (step.running()) return step;
            if (step.failed()) {
                if (resumed || placed > 0) return step;
                pen = null;
                return Outcome.RUNNING;
            }
        }
        body.stopMovement();
        if (settle-- > 0) return Outcome.RUNNING;
        if (!safe(body)) return Outcome.fail("target", "pen_site_changed");
        if (body.hands.digging()) {
            var dig = body.hands.tickDig();
            return dig.failed() ? dig : Outcome.RUNNING;
        }
        var world = body.getWorld();
        // Clear sight through tall grass before enclosing the work area. Leave the grass blocks for sheep.
        for (int z = 0; z <= 5; z++) for (int x = -2; x <= 2; x++) {
            var cell = pen.at(x, z);
            var state = world.getBlockState(cell);
            if (!state.isAir() && PenSite.empty(state) && body.hands.visible(cell, null) != null
                && body.hands.startDig(cell)) return Outcome.RUNNING;
        }
        for (var cell : pen.fences())
            if (!world.getBlockState(cell).isIn(BlockTags.WOODEN_FENCES)) return put(body, cell, RAIL);
        if (!pen.hasGate(world)) return put(body, pen.gate(), GATE);
        boolean open = pen.open(world);
        if (!pen.setOpen(body, false) || !pen.intact(world)) return Outcome.fail("target", "pen_not_closed");
        var facts = new JsonObject();
        facts.add("pen", pen.survey(world));
        return Outcome.ok(placed > 0 || open, facts).withFact("placed", placed).withFact("elapsed", ticks).withFact("travel", travel);
    }

    private Outcome put(HerBody body, BlockPos at, Predicate<ItemStack> item) {
        int before = body.hands.count(item);
        if (before == 0) return Outcome.material(item == GATE ? "fence_gate" : "fence", 1, 0);
        var result = body.hands.placeInto(at, item);
        var world = body.getWorld();
        boolean there = item == GATE ? pen.hasGate(world) : world.getBlockState(at).isIn(BlockTags.WOODEN_FENCES);
        if (there && result.isAccepted() && body.hands.count(item) == before - 1) {
            if (++placed == 1) pen.remember(body);
            stalls = 0;
            return Outcome.RUNNING;
        }
        if (there || body.hands.count(item) != before || ++stalls >= 40)
            return Outcome.fail("target", "pen_placement_refused").withFact("placed", placed);
        if (stalls % 10 == 0) {
            var step = body.navigator.start(pen.at(0, stalls % 20 == 0 ? 2 : 3), 0);
            if (step.failed()) return step;
            settle = 3;
        }
        return Outcome.RUNNING;
    }
}
