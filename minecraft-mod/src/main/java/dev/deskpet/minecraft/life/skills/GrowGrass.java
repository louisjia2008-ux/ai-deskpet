package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import net.minecraft.block.Blocks;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.GameMode;
import net.minecraft.world.World;

/** Seed drop rolls can exhaust all the wild grass. Spend a single bone meal
 * on an open grassy patch. Pulling the plants and collecting seeds are separate. */
public final class GrowGrass implements Skill {
    private final BlockPos turf;
    public GrowGrass(BlockPos turf) { this.turf = turf.toImmutable(); }

    @Override public String name() { return "grow_grass"; }

    static boolean patch(ServerWorld world, BlockPos pos) {
        if (!world.isRegionLoaded(pos.add(-2, 0, -2), pos.add(2, 2, 2)) || OwnerBlocks.nearHome(pos, 8)
            || !world.getBlockState(pos).isOf(Blocks.GRASS_BLOCK) || !world.getBlockState(pos.up()).isAir()
            || !world.isSkyVisible(pos.up())) return false;
        int room = 0;
        for (var at : BlockPos.iterate(pos.add(-2, 0, -2), pos.add(2, 0, 2))) {
            if (world.getBlockState(at).isOf(Blocks.GRASS_BLOCK) && world.getBlockState(at.up()).isAir() && ++room >= 6)
                return true;
        }
        return false;
    }

    private boolean safe(HerBody body) {
        var world = body.getWorld();
        return body.isAlive() && !body.isTouchingWater() && !body.isSleeping() && body.getHealth() >= 14
            && body.interactionManager.getGameMode() == GameMode.SURVIVAL
            && world.getRegistryKey().equals(World.OVERWORLD) && world.isDay() && !world.isThundering() && !world.isRaining()
            && turf.isWithinDistance(body.getBlockPos(), 18) && Math.abs(body.getBlockY() - turf.getY()) <= 4
            && Things.threats(body, 14).isEmpty();
    }

    /** Vanilla spreads vegetation around the clicked block. Check the whole
     * footprint, including owner placements away from the immediate target. */
    boolean clear(HerBody body) {
        var world = body.getWorld();
        var min = turf.add(-8, -8, -8);
        var max = turf.add(8, 8, 8);
        if (!world.isRegionLoaded(min, max) || !world.getWorldBorder().contains(min) || !world.getWorldBorder().contains(max)
            || !patch(world, turf) || !world.canEntityModifyAt(body, turf)) return false;
        var outside = PlanService.gatheringArea(body);
        for (var at : BlockPos.iterate(min, max)) {
            if (OwnerBlocks.isOwners(at) || !outside.test(at)) return false;
            var state = world.getBlockState(at);
            if (state.isOf(Blocks.FARMLAND) || state.isIn(BlockTags.CROPS) || state.hasBlockEntity()) return false;
        }
        return true;
    }

    @Override public Outcome start(HerBody body) {
        if (!safe(body) || !clear(body)) return Outcome.fail("target", "no_wild_turf");
        if (body.hands.count(Items.BONE_MEAL) == 0) return Outcome.material("minecraft:bone_meal", 1, 0);
        var walk = body.navigator.startSurface(turf, 3.1, body.navigator.feet(), 18);
        return walk.running() || walk.failed() ? walk : apply(body);
    }

    @Override public Outcome tick(HerBody body) {
        if (!safe(body)) return Outcome.fail("interrupted", "danger");
        var walk = body.navigator.tick();
        return walk.running() || walk.failed() ? walk : apply(body);
    }

    private Outcome apply(HerBody body) {
        if (!safe(body)) return Outcome.fail("target", "no_wild_turf");
        return fertilize(body);
    }

    /** For a trip that has already reached the turf. Never starts a walk. */
    Outcome fertilize(HerBody body) {
        if (!body.hands.withinReach(turf) || !clear(body) || !Things.threats(body, 14).isEmpty())
            return Outcome.fail("target", "no_wild_turf");
        int before = body.hands.count(Items.BONE_MEAL);
        if (before == 0 || !body.hands.useItemOn(turf, Direction.UP, s -> s.isOf(Items.BONE_MEAL))
            || body.hands.count(Items.BONE_MEAL) != before - 1) return Outcome.fail("target", "grass_not_fertilized");
        var facts = new JsonObject();
        facts.add("turf", Things.pos(turf));
        facts.addProperty("boneMealUsed", 1);
        boolean plants = Forage.observe(body).get("seeds").getAsBoolean();
        facts.addProperty("seedPlants", plants);
        return Outcome.ok(plants, facts);
    }
}
