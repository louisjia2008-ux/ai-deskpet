package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.FurnaceWork;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import net.minecraft.block.Blocks;
import net.minecraft.block.ChestBlock;
import net.minecraft.block.HopperBlock;
import net.minecraft.block.LeverBlock;
import net.minecraft.block.enums.ChestType;
import net.minecraft.inventory.Inventory;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.screen.GenericContainerScreenHandler;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.World;

/** Operate a finished build via ordinary hopper and chest screens. A receipt covers
 * only our own input. Never unload stock that was in the line before this run. */
public final class RunStation implements Skill {
    private final BlockPos chest;
    private final boolean smelter;
    private final boolean resume;
    private boolean arrived;
    private int waited, cooling;
    private FurnaceWork.Batch batch;

    public RunStation(BlockPos chest, boolean smelter, boolean resume) {
        this.chest = chest.toImmutable();
        this.smelter = smelter;
        this.resume = resume;
    }

    @Override public String name() { return "station_run"; }

    private String kind() { return smelter ? "smelter" : "collector"; }
    private BlockPos input() { return chest.up(smelter ? 3 : 1); }
    private BlockPos fuel() { return chest.east().up(2); }

    private static boolean hopper(ServerWorld world, BlockPos at, Direction direction) {
        var state = world.getBlockState(at);
        return !OwnerBlocks.isKept(at) && state.isOf(Blocks.HOPPER) && state.get(HopperBlock.FACING) == direction
            && state.get(HopperBlock.ENABLED);
    }

    private boolean matches(ServerWorld world) {
        var out = world.getBlockState(chest);
        if (OwnerBlocks.isKept(chest) || !out.isOf(Blocks.CHEST) || out.get(ChestBlock.CHEST_TYPE) != ChestType.SINGLE
            || !hopper(world, chest.up(), Direction.DOWN)) return false;
        if (!smelter) {
            var lever = world.getBlockState(chest.east().up());
            return lever.isOf(Blocks.LEVER) && !lever.get(LeverBlock.POWERED)
                && world.getBlockState(chest.east()).isOf(Blocks.COBBLESTONE);
        }
        return !OwnerBlocks.isKept(chest.up(2)) && world.getBlockState(chest.up(2)).isOf(Blocks.FURNACE)
            && hopper(world, input(), Direction.DOWN) && hopper(world, fuel(), Direction.WEST);
    }

    private static boolean empty(ServerWorld world, BlockPos at) {
        return world.getBlockEntity(at) instanceof Inventory inventory && inventory.isEmpty();
    }

    private static Item fuelFor(HerBody body, int count) {
        Item selected = null;
        int best = Integer.MAX_VALUE;
        for (int i = 0; i < net.minecraft.entity.player.PlayerInventory.MAIN_SIZE; i++) {
            ItemStack stack = body.getInventory().getStack(i);
            if (stack.isEmpty() || !(stack.isOf(Items.COAL) || stack.isOf(Items.CHARCOAL)
                || stack.isIn(ItemTags.PLANKS) || stack.isIn(ItemTags.LOGS_THAT_BURN))) continue;
            int ticks = body.getWorld().getFuelRegistry().getFuelTicks(stack);
            if (ticks >= 200 * count && ticks < best) { selected = stack.getItem(); best = ticks; }
        }
        return selected;
    }

    @Override public Outcome start(HerBody body) {
        var world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD || !chest.isWithinDistance(body.getBlockPos(), 32))
            return Outcome.fail("target", "station_out_of_range");
        batch = FurnaceWork.pending(body);
        if (resume ? batch == null || !batch.kind().equals(kind()) || !batch.at().equals(chest) : batch != null)
            return Outcome.fail("target", "station_busy");
        if (!matches(world)) return changed(body);
        return Outcome.RUNNING;
    }

    private Outcome changed(HerBody body) {
        if (batch != null && batch.equals(FurnaceWork.pending(body))) FurnaceWork.release(body.getWorld(), chest);
        return Outcome.fail("target", "station_changed");
    }

    private Outcome walk(HerBody body, BlockPos stand) {
        if (arrived) return null;
        var result = body.navigator.active() ? body.navigator.tick() : body.navigator.start(stand, 0);
        if (result.failed() || result.running()) return result;
        arrived = true;
        return null;
    }

    private int insert(HerBody body, BlockPos hopper, Item item, int count) {
        body.hands.closeScreen();
        if (!body.hands.use(hopper)) return 0;
        try { return body.hands.feedHopper(stack -> stack.isOf(item), count); }
        finally { body.hands.closeScreen(); }
    }

    @Override public Outcome tick(HerBody body) {
        var world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD || !chest.isWithinDistance(body.getBlockPos(), 36))
            return Outcome.fail("target", "station_out_of_range");
        if (!matches(world) || !java.util.Objects.equals(batch, FurnaceWork.pending(body))) return changed(body);
        if (batch == null) {
            var route = walk(body, smelter ? chest.south().up(2) : chest.south());
            if (route != null) return route;
            if (!empty(world, chest) || !empty(world, chest.up()) || smelter && (!empty(world, input())
                || !empty(world, fuel()) || !empty(world, chest.up(2)))) return Outcome.fail("target", "station_busy");
            if (smelter && world.getBlockState(chest.up(2)).get(net.minecraft.block.FurnaceBlock.LIT)) {
                if (++cooling > 1600) return Outcome.fail("target", "station_busy");
                return Outcome.RUNNING;
            }
            boolean iron = smelter && body.hands.count(Items.RAW_IRON) > 0;
            Item material = iron ? Items.RAW_IRON : Items.COBBLESTONE;
            int count = iron ? Math.min(8, body.hands.count(material)) : 1;
            if (body.hands.count(material) < count) return Outcome.material(Things.id(material), count, 0);
            if (smelter) {
                while (count > 1 && fuelFor(body, count) == null) count--;
                if (fuelFor(body, count) == null) return Outcome.material("#minecraft:coals", 1, 0);
            }
            int sent = insert(body, input(), material, count);
            if (sent == 0) return Outcome.fail("target", "station_input");
            var product = iron ? Items.IRON_INGOT : smelter ? Items.STONE : Items.COBBLESTONE;
            batch = new FurnaceWork.Batch(chest, Things.id(material), Things.id(product), sent, kind(), smelter);
            FurnaceWork.record(body, batch);
            arrived = false;
            return Outcome.RUNNING;
        }
        if (batch.needsFuel()) {
            var route = walk(body, chest.east(2));
            if (route != null) return route;
            if (!empty(world, chest) || !empty(world, fuel()) || !(world.getBlockEntity(chest.up(2)) instanceof Inventory oven)
                || !oven.getStack(1).isEmpty() || !oven.getStack(2).isEmpty()
                || !(world.getBlockEntity(input()) instanceof Inventory feed)) return changed(body);
            int raw = amount(oven.getStack(0), batch.input());
            for (int i = 0; i < feed.size(); i++) raw += amount(feed.getStack(i), batch.input());
            if (raw != batch.left()) return changed(body);
            Item item = fuelFor(body, batch.left());
            if (item == null) return Outcome.material("#minecraft:coals", 1, 0);
            if (insert(body, fuel(), item, 1) != 1) return Outcome.fail("target", "station_input");
            batch = new FurnaceWork.Batch(chest, batch.input(), batch.output(), batch.left(), kind(), false);
            FurnaceWork.record(body, batch);
            arrived = false;
            return Outcome.RUNNING;
        }
        var route = walk(body, chest.west());
        if (route != null) return route;
        if (++waited > 200 * batch.left() + 180) return Outcome.fail("target", "station_timeout");
        if (waited % 10 != 1) return Outcome.RUNNING;
        if (!(world.getBlockEntity(chest) instanceof Inventory out)) return changed(body);
        int total = 0;
        for (int i = 0; i < out.size(); i++) total += amount(out.getStack(i), batch.output());
        if (total < 0 || total > batch.left()) return changed(body);
        if (total != batch.left()) return Outcome.RUNNING;
        if (!empty(world, chest.up()) || smelter && (!empty(world, input()) || !empty(world, fuel()) || !empty(world, chest.up(2))))
            return changed(body);
        body.hands.closeScreen();
        if (!body.hands.use(chest) || !(body.currentScreenHandler instanceof GenericContainerScreenHandler screen)
            || screen.getInventory().size() != 27) {
            body.hands.closeScreen();
            return Outcome.fail("target", "station_output");
        }
        int taken = body.hands.moveChestExact(stack -> amount(stack, batch.output()) > 0, true, total);
        body.hands.closeScreen();
        if (taken == 0) return Outcome.fail("target", "station_output");
        FurnaceWork.took(body, batch, taken);
        var facts = new JsonObject();
        facts.add("chest", Things.pos(chest));
        facts.addProperty("kind", kind());
        facts.addProperty("product", batch.output());
        facts.addProperty("collected", taken);
        return Outcome.ok(true, facts);
    }

    private static int amount(ItemStack stack, String expected) {
        if (stack.isEmpty()) return 0;
        return expected.equals(Things.id(stack.getItem())) && ItemStack.areItemsAndComponentsEqual(stack, stack.getItem().getDefaultStack())
            ? stack.getCount() : -10000;
    }
}
