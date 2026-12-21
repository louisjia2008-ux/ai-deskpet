package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.function.Predicate;
import net.minecraft.block.ChestBlock;
import net.minecraft.block.Blocks;
import net.minecraft.block.entity.BarrelBlockEntity;
import net.minecraft.block.entity.ChestBlockEntity;
import net.minecraft.block.enums.ChestType;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.screen.GenericContainerScreenHandler;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;

/** Put things into, or take them out of, a chest she walks up to and opens. */
public final class ChestSkill implements Skill {
    private final BlockPos chest;
    private final boolean take;
    private final Predicate<ItemStack> items;
    private final int limit;
    private final boolean stationary;
    private enum Grain { NONE, BARREL, CHEST }
    private final Grain grain;
    private int waited;

    public ChestSkill(BlockPos chest, boolean take, Predicate<ItemStack> items, int limit) {
        this(chest, take, items, limit, false);
    }

    public static ChestSkill grain(BlockPos chest, boolean take, Predicate<ItemStack> items, int limit) {
        return new ChestSkill(chest, take, items, Math.min(limit, 64), false, Grain.BARREL);
    }

    public static ChestSkill grainChest(BlockPos chest, boolean take, Predicate<ItemStack> items, int limit) {
        return new ChestSkill(chest, take, items, Math.min(limit, 64), true, Grain.CHEST);
    }

    public ChestSkill(BlockPos chest, boolean take, Predicate<ItemStack> items, int limit, boolean stationary) {
        this(chest, take, items, limit, stationary, Grain.NONE);
    }

    private ChestSkill(BlockPos chest, boolean take, Predicate<ItemStack> items, int limit, boolean stationary, Grain grain) {
        this.grain = grain;
        this.stationary = stationary;
        this.chest = chest.toImmutable();
        this.take = take;
        this.items = grain == Grain.NONE ? items : items.and(s -> (s.isOf(Items.WHEAT) || s.isOf(Items.WHEAT_SEEDS))
            && ItemStack.areItemsAndComponentsEqual(s, new ItemStack(s.getItem())));
        this.limit = Math.max(1, Math.min(64 * 36, limit));
    }

    @Override public String name() { return take ? "chest_take" : "chest_store"; }

    @Override
    public Outcome start(HerBody body) {
        if (grain != Grain.NONE) {
            if (!householdStorage(body) || body.hands.chestOpen()) return Outcome.fail("target", "no_granary");
            if (body.hands.withinReach(chest) && body.hands.visible(chest, null) != null) return open(body);
            if (stationary) return Outcome.fail("target", "chest_out_of_reach");
            // A short workshop can be within arm's reach through the hut wall.
            var spot = Navigator.nearestLand(body.getWorld(), body.navigator.feet(), 900, false,
                feet -> feet.getSquaredDistance(chest) <= 12
                    && body.hands.visibleFrom(Vec3d.ofBottomCenter(feet).add(0, body.getStandingEyeHeight(), 0), chest, null) != null);
            if (spot == null) return Outcome.fail("target", "granary_unreachable");
            Outcome walk = body.navigator.start(spot, 0);
            return walk.running() || walk.failed() ? walk : open(body);
        }
        if (stationary && !body.hands.withinReach(chest)) return Outcome.fail("target", "chest_out_of_reach");
        if (!(body.getWorld().getBlockState(chest).getBlock() instanceof ChestBlock)) return Outcome.fail("target", "no_chest");
        if (stationary) return open(body);
        Outcome walk = body.navigator.start(chest, 3.4);
        if (walk.failed()) return walk;
        return walk.running() ? walk : open(body);
    }

    private boolean householdStorage(HerBody body) {
        var world = body.getWorld();
        if (!world.getRegistryKey().equals(net.minecraft.world.World.OVERWORLD)
            || !world.getChunkManager().isChunkLoaded(chest.getX() >> 4, chest.getZ() >> 4)
            || !OwnerBlocks.coversHome(chest, chest.up()) || OwnerBlocks.isOwners(chest) || OwnerBlocks.isOwners(chest.up())
            || !PlanService.gatheringArea(body).test(chest) || !world.canEntityModifyAt(body, chest)) return false;
        var state = world.getBlockState(chest);
        if (grain == Grain.CHEST) return state.isOf(Blocks.CHEST) && state.get(ChestBlock.CHEST_TYPE) == ChestType.SINGLE;
        return HomeDesign.Material.BARREL.matches.test(state)
            && HomeDesign.Material.WINDOW.matches.test(world.getBlockState(chest.up()));
    }

    @Override
    public Outcome tick(HerBody body) {
        if (!stationary && body.navigator.active()) {
            Outcome step = body.navigator.tick();
            if (step.running() || step.failed()) return step;
        }
        return open(body);
    }

    private Outcome open(HerBody body) {
        if (grain != Grain.NONE && (!householdStorage(body) || body.hands.chestOpen())) return Outcome.fail("target", "no_granary");
        if (!body.hands.chestOpen() && !body.hands.use(chest)) {
            if (++waited > 3) return Outcome.fail("target", "chest_not_openable");
            return Outcome.RUNNING;
        }
        if (!body.hands.chestOpen()) return Outcome.fail("target", "chest_blocked");
        var facts = new JsonObject();
        try {
            var screen = (GenericContainerScreenHandler) body.currentScreenHandler;
            var inventory = screen.getInventory();
            if (grain != Grain.NONE && (inventory != body.getWorld().getBlockEntity(chest)
                    || (grain == Grain.CHEST ? !(inventory instanceof ChestBlockEntity) : !(inventory instanceof BarrelBlockEntity))))
                return Outcome.fail("target", "wrong_granary");
            int allowed = limit;
            if (grain == Grain.CHEST && !take) {
                int empty = 0;
                for (int i = 0; i < inventory.size(); i++) if (inventory.getStack(i).isEmpty()) empty++;
                if (empty < 2) allowed = 0;
                else if (items.test(new ItemStack(Items.WHEAT)) != items.test(new ItemStack(Items.WHEAT_SEEDS))) {
                    boolean wheat = items.test(new ItemStack(Items.WHEAT));
                    allowed = Math.min(limit, wheat ? 128 - inventory.count(Items.WHEAT) : 64 - inventory.count(Items.WHEAT_SEEDS));
                } else allowed = 0;
            }
            int moved = allowed > 0 ? body.hands.moveChestExact(items, take, allowed) : 0;
            facts.addProperty("moved", moved);
            facts.add("chest", Things.pos(chest));
            if (grain != Grain.NONE) {
                facts.addProperty("wheat", inventory.count(Items.WHEAT));
                facts.addProperty("seeds", inventory.count(Items.WHEAT_SEEDS));
            }
            return Outcome.ok(moved > 0, facts);
        } finally {
            body.hands.closeScreen();
        }
    }
}
