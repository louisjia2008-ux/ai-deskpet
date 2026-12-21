package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import net.minecraft.item.Items;
import net.minecraft.util.math.BlockPos;

/** A short round trip when the last seed is gone. The whole walk, the
 * composter, the grass and the return are one job, with separate receipts. */
public final class SeedGarden implements Skill {
    private enum Phase { OUT, LEAVES, COMPOST, FERTILIZE, GATHER, BACK }
    private final BlockPos home, turf;
    private final int budget;
    private enum Source { GRASS, LEAVES, BONE_MEAL }
    private final Source source;
    private final JsonObject facts = new JsonObject();
    private Phase phase = Phase.OUT;
    private Skill work;
    private int ticks;
    private GardenRoute garden;
    private int seeds;
    private int initialLeaves;

    public SeedGarden(BlockPos home, BlockPos turf, int budget) {
        this(home, turf, budget, Source.LEAVES);
    }

    public static SeedGarden gather(BlockPos home, BlockPos plant) {
        return new SeedGarden(home, plant.down(), 0, Source.GRASS);
    }

    public static SeedGarden resume(BlockPos home, BlockPos turf) {
        return new SeedGarden(home, turf, 0, Source.BONE_MEAL);
    }

    private SeedGarden(BlockPos home, BlockPos turf, int budget, Source source) {
        this.home = home.toImmutable();
        this.turf = turf.toImmutable();
        this.budget = Math.clamp(budget, 0, 40);
        this.source = source;
    }

    @Override public String name() { return source == Source.LEAVES ? "compost" : "gather_seeds"; }

    private Outcome route(HerBody body, boolean back) {
        // A plant hides the upper face of the dirt underneath it. Stand in
        // the grass for harvest. Only fertilization needs a clear top face.
        var goal = back ? home : source == Source.GRASS ? turf.up() : turf;
        boolean fertilize = !back && source != Source.GRASS;
        return garden.walk(body, goal, fertilize ? 2.9 : 0, fertilize);
    }

    @Override public Outcome start(HerBody body) {
        garden = new GardenRoute(home, body.getHealth(), false);
        seeds = body.hands.count(Items.WHEAT_SEEDS);
        initialLeaves = body.hands.count(Items.LEAF_LITTER);
        if (seeds > 0 || !garden.safe(body) || !garden.inside(body)
                || !turf.isWithinDistance(home, 19) || Math.abs(turf.getY() - home.getY()) > 3)
            return Outcome.fail("target", "no_safe_garden");
        if (source == Source.GRASS) {
            if (Math.abs(turf.up().getY() - home.getY()) > 2
                || !Forage.seedPatch(body.getWorld(), turf.up(), PlanService.gatheringArea(body)))
                return Outcome.fail("target", "no_seed_plants");
        } else if (source == Source.BONE_MEAL) {
            if (body.hands.count(Items.BONE_MEAL) == 0 || !new GrowGrass(turf).clear(body))
                return Outcome.fail("target", "no_safe_garden");
            phase = Phase.FERTILIZE;
        } else if (!new GrowGrass(turf).clear(body)
                || (budget < 7 || initialLeaves < 7 || body.hands.count(Items.COMPOSTER) == 0) && !Compost.canRefill(body, turf))
            return Outcome.fail("target", "no_safe_garden");
        facts.add("turf", Things.pos(turf));
        var walk = route(body, false);
        return walk.failed() ? walk : Outcome.RUNNING;
    }

    private Outcome back(HerBody body, String reason) {
        if (work != null) work.stop(body);
        work = null;
        phase = Phase.BACK;
        if (reason != null) facts.addProperty("stoppedAt", reason);
        facts.addProperty("seedsPicked", Math.max(0, body.hands.count(Items.WHEAT_SEEDS) - seeds));
        var walk = route(body, true);
        return walk.failed() ? returned(body) : Outcome.RUNNING;
    }

    private Outcome returned(HerBody body) {
        if (!garden.inside(body)) return Outcome.fail("target", "garden_return", facts);
        facts.addProperty("returned", true);
        return Outcome.ok(facts.has("leafLitter") || facts.get("seedsPicked").getAsInt() > 0, facts);
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 1800 || !garden.safe(body)) {
            stop(body);
            return Outcome.fail("interrupted", "garden_unsafe", facts);
        }
        if (phase == Phase.BACK || phase == Phase.OUT || phase == Phase.FERTILIZE) {
            if (body.navigator.active()) {
                var walk = body.navigator.tick();
                if (walk.running()) return walk;
                if (walk.failed()) return phase == Phase.BACK ? returned(body) : back(body, walk.reason());
            }
            if (phase == Phase.BACK) return returned(body);
            if (source == Source.GRASS) {
                if (!Things.threats(body, 12).isEmpty()
                    || !Forage.seedPatch(body.getWorld(), turf.up(), PlanService.gatheringArea(body))) return back(body, "patch_changed");
                work = Mine.garden(false, garden);
                phase = Phase.GATHER;
            } else if (phase == Phase.OUT) {
                // Twenty-four pieces were insufficient on a real mesa. Look
                // once within this same small patch before installing the bin.
                if (initialLeaves < 36 && !facts.has("leavesPicked") && Things.threats(body, 14).isEmpty()) {
                    phase = Phase.LEAVES;
                    work = Mine.garden(true, garden);
                    var gather = work.start(body);
                    if (gather.running()) return gather;
                    facts.addProperty("leavesPicked", 0);
                }
                int extra = Math.max(0, body.hands.count(Items.LEAF_LITTER) - initialLeaves);
                work = Compost.fallenLeaves(turf, Math.min(40, budget + extra), garden);
                phase = Phase.COMPOST;
            } else {
                var grow = new GrowGrass(turf).fertilize(body);
                if (grow.failed()) return back(body, grow.reason());
                facts.addProperty("boneMealUsed", 1);
                if (!grow.progress()) return back(body, "no_seed_plants");
                work = Mine.garden(false, garden);
                phase = Phase.GATHER;
            }
            var begun = work.start(body);
            if (begun.running()) return begun;
            return back(body, begun.reason());
        }
        if (!Things.threats(body, 12).isEmpty()) return back(body, "garden_guarded");
        var step = work.tick(body);
        if (step.running()) return step;
        if (phase == Phase.LEAVES) {
            facts.addProperty("leavesPicked", Math.max(0, body.hands.count(Items.LEAF_LITTER) - initialLeaves));
            phase = Phase.OUT;
            work = null;
            var there = route(body, false);
            return there.failed() ? back(body, there.reason()) : Outcome.RUNNING;
        }
        if (step.failed() || phase == Phase.GATHER) return back(body, step.reason());
        facts.add("at", step.facts().get("at"));
        if (step.facts().has("reused")) facts.addProperty("reused", true);
        facts.add("leafLitter", step.facts().get("leafLitter"));
        facts.add("boneMeal", step.facts().get("boneMeal"));
        if (step.facts().get("boneMeal").getAsInt() != 1 || body.hands.count(Items.BONE_MEAL) < 1)
            return back(body, "compost_incomplete");
        work = null;
        phase = Phase.FERTILIZE;
        var walk = route(body, false);
        return walk.failed() ? back(body, walk.reason()) : Outcome.RUNNING;
    }

    @Override public void stop(HerBody body) {
        if (work != null) work.stop(body);
        Skill.super.stop(body);
    }
}
