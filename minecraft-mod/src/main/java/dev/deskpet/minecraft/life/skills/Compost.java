package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.Comparator;
import net.minecraft.block.Blocks;
import net.minecraft.block.ComposterBlock;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.Item;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;

/** Use real seed rolls and wait for the server to eject bone meal. Only the bin she placed is a candidate. */
public final class Compost implements Skill {
    private static final int KEEP_SEEDS = 16;
    private final BlockPos field;
    private BlockPos bin;
    private final boolean litter;
    private boolean reused, trimmings;
    private final int limit;
    private int used, before, ticks, ejected, approaches;
    private Collect collect;
    private ItemEntity drop;
    private BlockPos aiming;

    public Compost(BlockPos field, BlockPos bin, int budget) {
        this(field, bin, budget, false);
    }

    private Compost(BlockPos field, BlockPos bin, int budget, boolean litter) {
        this.field = field;
        this.bin = bin;
        this.litter = litter;
        limit = Math.clamp(budget, 0, 40);
    }

    private GardenRoute garden;

    public Compost trimmings(boolean enabled) {
        trimmings = enabled && !litter;
        return this;
    }

    static Compost fallenLeaves(BlockPos turf, int budget, GardenRoute route) {
        var visit = new Compost(turf, null, budget, true);
        visit.garden = route;
        return visit;
    }

    static BlockPos reusable(HerBody body, BlockPos turf) {
        var visit = new Compost(turf, null, 0, true);
        for (var pos : OwnerBlocks.gardenBins()) {
            if (visit.safe(body, pos) && body.getWorld().getBlockState(pos).isOf(Blocks.COMPOSTER)) return pos;
        }
        return null;
    }

    static boolean canRefill(HerBody body, BlockPos turf) {
        var bin = reusable(body, turf);
        if (bin == null) return false;
        var world = body.getWorld();
        if (body.hands.count(Items.LEAF_LITTER) > 0 || world.getBlockState(bin).get(ComposterBlock.LEVEL) >= 7) return true;
        var outside = PlanService.gatheringArea(body);
        for (var pos : BlockPos.iterate(turf.add(-4, 0, -4), turf.add(4, 2, 4))) {
            if (pos.getSquaredDistance(turf.up()) <= 16 && world.isChunkLoaded(pos)
                && world.getBlockState(pos).isOf(Blocks.LEAF_LITTER)
                && !OwnerBlocks.isKept(pos) && !OwnerBlocks.isKept(pos.down())
                && !OwnerBlocks.nearPlacement(pos) && !OwnerBlocks.nearPlacement(pos.down())
                && world.isSkyVisible(pos.up()) && !Things.nearFluid(world, pos.down())
                && outside.test(pos) && outside.test(pos.down())) return true;
        }
        return false;
    }

    @Override public String name() { return "compost"; }

    private boolean safe(HerBody body, BlockPos pos) {
        var world = body.getWorld();
        return pos.getSquaredDistance(field) <= 49 && world.isChunkLoaded(pos)
            && PlanService.gatheringArea(body).test(pos) && !OwnerBlocks.nearHome(pos, 4)
            && !OwnerBlocks.isKept(pos) && !OwnerBlocks.nearPlacement(pos) && world.isAir(pos.up());
    }

    private boolean canInstall(HerBody body, BlockPos pos) {
        var world = body.getWorld();
        if (!world.isChunkLoaded(pos) || !world.isAir(pos) || !safe(body, pos)
            || !body.hands.withinReach(pos) || body.getBlockPos().getSquaredDistance(pos) < 3) return false;
        var ground = world.getBlockState(pos.down());
        if (!(ground.isIn(BlockTags.DIRT) || ground.isIn(BlockTags.TERRACOTTA) || ground.isOf(Blocks.STONE))
            || !ground.isFullCube(world, pos.down()) || !world.isSkyVisible(pos)) return false;
        for (Direction side : Direction.Type.HORIZONTAL) {
            var adj = pos.offset(side);
            if (!world.isChunkLoaded(adj) || world.getBlockState(adj.down()).isOf(Blocks.FARMLAND)
                || world.getBlockState(adj).isIn(BlockTags.CROPS)) return false;
        }
        return body.hands.visible(pos.down(), Direction.UP) != null;
    }

    private Outcome install(HerBody body) {
        if (body.hands.count(Items.COMPOSTER) == 0) return Outcome.fail("material", "no_composter");
        var target = BlockPos.stream(field.add(-5, 0, -5), field.add(5, 2, 5))
            .filter(p -> p.getSquaredDistance(field) >= 10 && canInstall(body, p))
            .map(BlockPos::toImmutable).min(Comparator.comparingDouble(p -> p.getSquaredDistance(body.getBlockPos()))).orElse(null);
        if (target == null) return Outcome.fail("target", "no_compost_space");
        int stock = body.hands.count(Items.COMPOSTER);
        if (!body.hands.placeInto(target, stack -> stack.isOf(Items.COMPOSTER), true).isAccepted()
            || !body.getWorld().getBlockState(target).isOf(Blocks.COMPOSTER) || body.hands.count(Items.COMPOSTER) != stock - 1)
            return Outcome.fail("target", "composter_not_placed");
        if (litter) {
            bin = target;
            OwnerBlocks.installedGardenBin(target);
            return Outcome.RUNNING;
        }
        var facts = new JsonObject();
        facts.add("at", Things.pos(target));
        facts.addProperty("installed", true);
        return Outcome.ok(true, facts);
    }

    @Override public Outcome start(HerBody body) {
        var world = body.getWorld();
        if (litter) {
            if (bin != null || body.hands.count(Items.WHEAT_SEEDS) > 0 || !field.isWithinDistance(body.getBlockPos(), 5)
                || !new GrowGrass(field).clear(body) || !Things.threats(body, 14).isEmpty())
                return Outcome.fail("target", "not_wild_turf");
            bin = reusable(body, field);
            if (bin != null) {
                if ((limit < 1 || body.hands.count(Items.LEAF_LITTER) < 1)
                    && world.getBlockState(bin).get(ComposterBlock.LEVEL) < 7)
                    return Outcome.fail("target", "no_fallen_leaves");
                reused = true;
                return approach(body);
            }
            if (limit < 7 || body.hands.count(Items.LEAF_LITTER) < 7) return Outcome.fail("target", "no_fallen_leaves");
            // Never infer ownership from proximity.
            for (var at : BlockPos.iterate(field.add(-6, -2, -6), field.add(6, 3, 6)))
                if (world.getBlockState(at).isOf(Blocks.COMPOSTER)) return Outcome.fail("target", "bin_nearby");
            return install(body);
        }
        if (!world.isChunkLoaded(field) || body.getBlockPos().getSquaredDistance(field) > 100
            || !PlanService.gatheringArea(body).test(field) || OwnerBlocks.nearPlacement(field)
            || !world.getBlockState(field).isOf(Blocks.FARMLAND) || !world.getBlockState(field.up()).isOf(Blocks.WHEAT))
            return Outcome.fail("target", "not_her_field");
        if (!Things.threats(body, 12).isEmpty()) return Outcome.fail("interrupted", "danger");
        if (bin == null) return install(body);
        if (!safe(body, bin) || !world.getBlockState(bin).isOf(Blocks.COMPOSTER))
            return Outcome.fail("target", "composter_missing");
        return approach(body);
    }

    private Outcome approach(HerBody body) {
        if (body.hands.withinReach(bin) && body.hands.visible(bin, null) != null) return Outcome.RUNNING;
        var walk = garden != null ? garden.walk(body, bin, 2.4, false)
            : body.navigator.startSurface(bin, 2.4, body.navigator.feet(), 12);
        walking = walk.running();
        return walk.failed() ? walk : Outcome.RUNNING;
    }

    private boolean walking;

    private Item compostable(HerBody body) {
        if (litter) return Items.LEAF_LITTER;
        if (!trimmings) return Items.WHEAT_SEEDS;
        if (body.hands.count(Items.LEAF_LITTER) > 0) return Items.LEAF_LITTER;
        var inventory = body.getInventory();
        for (int i = 0; i < inventory.size(); i++) {
            var stack = inventory.getStack(i);
            // Four of the same kind can replant even a large tree.
            if (stack.isIn(ItemTags.SAPLINGS) && Registries.ITEM.getId(stack.getItem()).getPath().endsWith("_sapling")
                && body.hands.count(stack.getItem()) > 4) return stack.getItem();
        }
        return null;
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 400) return Outcome.fail("target", "compost_timeout");
        if (!Things.threats(body, 12).isEmpty()) return Outcome.fail("interrupted", "danger");
        if (walking) {
            var walk = body.navigator.tick();
            if (walk.running() || walk.failed()) return walk;
            walking = false;
        }
        if (drop != null) return pickup(body);
        var world = body.getWorld();
        if (litter && !OwnerBlocks.gardenBins().contains(bin)) return Outcome.fail("target", "composter_missing");
        if (!safe(body, bin) || !world.getBlockState(bin).isOf(Blocks.COMPOSTER))
            return Outcome.fail("target", "composter_missing");
        int level = world.getBlockState(bin).get(ComposterBlock.LEVEL);
        if (level == 7) return Outcome.RUNNING;
        if (level == 8) {
            var outlet = new Box(bin.up()).expand(0.5);
            var prior = world.getEntitiesByClass(ItemEntity.class, outlet, ItemEntity::isAlive);
            before = body.hands.count(Items.BONE_MEAL);
            if (!body.hands.use(bin) || world.getBlockState(bin).get(ComposterBlock.LEVEL) != 0)
                return Outcome.fail("target", "compost_unreachable");
            drop = world.getEntitiesByClass(ItemEntity.class, outlet, item -> item.isAlive()
                && item.getStack().isOf(Items.BONE_MEAL) && item.getOwner() == null && !prior.contains(item))
                .stream().findFirst().orElse(null);
            if (drop == null) return Outcome.fail("target", "compost_drop_missing");
            ejected = ticks;
            return Outcome.RUNNING;
        }
        var input = compostable(body);
        if (input == null || used >= limit) return finish(false);
        int stock = body.hands.count(input);
        if (stock <= (input == Items.WHEAT_SEEDS ? KEEP_SEEDS : 0)) return finish(false);
        // Sneak-use would bypass the composter and try to plant instead.
        if (!body.hands.hold(input) || !body.hands.use(bin)
            || body.hands.count(input) != stock - 1) return Outcome.fail("target", "compost_unreachable");
        used++;
        return Outcome.RUNNING;
    }

    private Outcome pickup(HerBody body) {
        int now = body.hands.count(Items.BONE_MEAL);
        // Only receipt of this ejection counts. Another pickup while it is still
        // on the ground becomes part of the baseline, never a success by itself.
        if (!drop.isAlive()) return now > before ? finish(true) : missedDrop(body);
        before = now;
        if (ticks - ejected < 12 || !drop.isOnGround() && ticks - ejected < 32) return Outcome.RUNNING;
        var at = drop.getBlockPos();
        if (at.getSquaredDistance(bin) > 25 || !safe(body, bin) || OwnerBlocks.nearPlacement(at)
            || !PlanService.gatheringArea(body).test(at)) return Outcome.fail("target", "compost_drop_outside");
        if (collect != null && !at.equals(aiming)) {
            collect.stop(body);
            collect = null;
        }
        if (collect == null) {
            if (++approaches > 4) return missedDrop(body);
            aiming = at;
            collect = Collect.single(drop, bin, 5);
            if (collect.start(body).running()) return Outcome.RUNNING;
        } else if (collect.tick(body).running()) return Outcome.RUNNING;
        collect.stop(body);
        collect = null;
        return Outcome.RUNNING;
    }

    private Outcome missedDrop(HerBody body) {
        var facts = new JsonObject();
        facts.add("at", Things.pos(bin));
        facts.add("landing", Things.pos(drop.getBlockPos()));
        facts.add("feet", Things.pos(body.navigator.feet()));
        facts.addProperty("distance", body.distanceTo(drop));
        facts.addProperty("delay", ticks - ejected);
        facts.addProperty("present", drop.isAlive());
        facts.addProperty("used", used);
        return Outcome.fail("target", "bone_meal_not_picked_up", facts);
    }

    private Outcome finish(boolean collected) {
        var facts = new JsonObject();
        facts.add("at", Things.pos(bin));
        if (litter) facts.addProperty("leafLitter", used);
        if (reused) facts.addProperty("reused", true);
        facts.addProperty("used", used);
        facts.addProperty("boneMeal", collected ? 1 : 0);
        return Outcome.ok(collected || used > 0, facts);
    }
}
