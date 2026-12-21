package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.FurnaceWork;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.function.Predicate;
import net.minecraft.block.AbstractFurnaceBlock;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.screen.AbstractFurnaceScreenHandler;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.util.math.BlockPos;

/**
 * Cook or smelt at a furnace: load the input and enough fuel, wait nearby while it burns, then take
 * the results out. Fuel is coal or charcoal first, then planks, then logs.
 */
public final class Smelt implements Skill {
    private enum Phase { WALK, LOAD, COOL, WAIT, UNLOAD }
    private static final int TICKS_PER_ITEM = 200;
    private final BlockPos furnace;
    private final Predicate<ItemStack> input;
    private final String label;
    private final int wanted;
    private Phase phase = Phase.WALK;
    private int loaded;
    private int waited;
    private int cooling;
    private int taken;
    private boolean loadedOnce;
    private boolean collecting;

    public Smelt(BlockPos furnace) {
        this(furnace, stack -> false, "", 1);
        collecting = true;
    }

    public Smelt(BlockPos furnace, Predicate<ItemStack> input, String label, int count) {
        this.furnace = furnace.toImmutable();
        this.input = input;
        this.label = label;
        this.wanted = Math.max(1, Math.min(64, count));
    }

    @Override public String name() { return collecting ? "smelt_collect" : "smelt"; }

    @Override
    public Outcome start(HerBody body) {
        var work = FurnaceWork.pending(body);
        if (!body.getWorld().getChunkManager().isChunkLoaded(furnace.getX() >> 4, furnace.getZ() >> 4))
            return Outcome.fail("environment", "target_unloaded");
        if (!(body.getWorld().getBlockState(furnace).getBlock() instanceof AbstractFurnaceBlock)) {
            FurnaceWork.release(body.getWorld(), furnace);
            return Outcome.fail("target", "no_furnace");
        }
        if (collecting) {
            if (work == null || work.atStation() || !work.at().equals(furnace)) return Outcome.fail("target", "furnace_changed");
            loaded = work.left();
            loadedOnce = true;
        } else {
            if (work != null) return Outcome.fail("target", "furnace_busy");
            if (body.hands.count(input) == 0) return Outcome.material(label, wanted, 0);
        }
        Outcome walk = body.navigator.start(furnace, 3.4);
        if (walk.failed()) return walk;
        return walk.running() ? walk : open(body);
    }

    private static boolean fuel(ItemStack stack, boolean preferCoal) {
        return preferCoal ? stack.isOf(Items.COAL) || stack.isOf(Items.CHARCOAL) : stack.isIn(ItemTags.PLANKS) || stack.isIn(ItemTags.LOGS_THAT_BURN);
    }

    private Outcome open(HerBody body) {
        if (!(body.currentScreenHandler instanceof AbstractFurnaceScreenHandler) && !body.hands.use(furnace)) return Outcome.fail("target", "furnace_not_openable");
        if (!(body.currentScreenHandler instanceof AbstractFurnaceScreenHandler handler)) return Outcome.fail("target", "furnace_blocked");
        if (!loadedOnce) return load(body, handler);
        return unload(body, handler);
    }

    private Outcome load(HerBody body, AbstractFurnaceScreenHandler handler) {
        var inventory = body.getInventory();
        var inputSlot = handler.getSlot(0);
        var fuelSlot = handler.getSlot(1);
        // Never claim an existing stack as ours. A recently used but empty furnace
        // can still be hot: wait outside and check all three slots again before loading.
        if (!inputSlot.getStack().isEmpty() || !handler.getOutputSlot().getStack().isEmpty() || !fuelSlot.getStack().isEmpty()) {
            body.hands.closeScreen();
            return Outcome.fail("target", "furnace_busy");
        }
        if (handler.isBurning()) {
            body.hands.closeScreen();
            if (cooling >= 1600) return Outcome.fail("target", "furnace_busy");
            phase = Phase.COOL;
            return Outcome.RUNNING;
        }

        // One fuel slot takes one material at a time. Split the batch before moving
        // any ore, including when she only has a few planks of different species.
        ItemStack chosen = ItemStack.EMPTY;
        int capacity = 0, ticks = 0;
        for (boolean coal : new boolean[]{true, false}) {
            for (int slot = 0; slot < PlayerInventory.MAIN_SIZE && capacity < wanted; slot++) {
                ItemStack stack = inventory.getStack(slot);
                if (stack.isEmpty() || !fuel(stack, coal) || input.test(stack)) continue;
                int burn = body.getWorld().getFuelRegistry().getFuelTicks(stack);
                int amount = burn * stack.getCount() / TICKS_PER_ITEM;
                if (amount > capacity) { chosen = stack; capacity = amount; ticks = burn; }
            }
        }
        if (capacity == 0) {
            body.hands.closeScreen();
            return Outcome.material("#minecraft:coals", 1, 0);
        }
        int batch = Math.min(wanted, capacity);
        for (int slot = 0; slot < PlayerInventory.MAIN_SIZE && loaded < batch; slot++) {
            ItemStack stack = inventory.getStack(slot);
            if (stack.isEmpty() || !input.test(stack)) continue;
            if (!inputSlot.getStack().isEmpty() && !ItemStack.areItemsAndComponentsEqual(inputSlot.getStack(), stack)) break;
            int before = stack.getCount();
            ItemStack rest = inputSlot.insertStack(stack.split(Math.min(stack.getCount(), batch - loaded)));
            if (!rest.isEmpty()) stack.increment(rest.getCount());
            loaded += before - stack.getCount();
        }
        if (loaded == 0) { body.hands.closeScreen(); return Outcome.fail("target", "furnace_busy"); }
        var recipeInput = new net.minecraft.recipe.input.SingleStackRecipeInput(inputSlot.getStack().copyWithCount(1));
        var world = body.getWorld();
        ItemStack product = world.getServer().getRecipeManager()
            .getFirstMatch(net.minecraft.recipe.RecipeType.SMELTING, recipeInput, world)
            .map(entry -> entry.value().craft(recipeInput, world.getRegistryManager())).orElse(ItemStack.EMPTY);
        if (product.isEmpty() || product.getCount() != 1) {
            inventory.offerOrDrop(inputSlot.takeStack(loaded));
            body.hands.closeScreen();
            return Outcome.fail("target", "no_recipe");
        }
        int take = (loaded * TICKS_PER_ITEM + ticks - 1) / ticks;
        ItemStack rest = fuelSlot.insertStack(chosen.split(take));
        if (!rest.isEmpty()) {
            chosen.increment(rest.getCount());
            // Both slots were empty when she opened this furnace.
            inventory.offerOrDrop(inputSlot.takeStack(loaded));
            if (!fuelSlot.getStack().isEmpty()) inventory.offerOrDrop(fuelSlot.takeStack(take));
            body.hands.closeScreen();
            return Outcome.fail("target", "fuel_refused");
        }
        FurnaceWork.record(body, new FurnaceWork.Batch(furnace, Things.id(inputSlot.getStack().getItem()),
            Things.id(product.getItem()), loaded));
        body.hands.closeScreen();
        phase = Phase.WAIT;
        loadedOnce = true;
        return Outcome.RUNNING;
    }

    private Outcome unload(HerBody body, AbstractFurnaceScreenHandler handler) {
        var output = handler.getOutputSlot();
        var batch = FurnaceWork.pending(body);
        var raw = handler.getSlot(0).getStack();
        var product = output.getStack();
        if (batch == null || !batch.at().equals(furnace)
            || raw.getCount() + product.getCount() != batch.left()
            || !raw.isEmpty() && !Things.id(raw.getItem()).equals(batch.input())
            || !product.isEmpty() && (!Things.id(product.getItem()).equals(batch.output())
                || !ItemStack.areItemsAndComponentsEqual(product, product.getItem().getDefaultStack()))) {
            if (batch != null && batch.at().equals(furnace)) FurnaceWork.release(body.getWorld(), furnace);
            body.hands.closeScreen();
            return Outcome.fail("target", "furnace_changed");
        }
        if (!product.isEmpty()) {
            int before = output.getStack().getCount();
            String name = output.getStack().getName().getString();
            handler.onSlotClick(output.id, 0, SlotActionType.QUICK_MOVE, body);
            int moved = before - output.getStack().getCount();
            taken += moved;
            if (moved > 0) FurnaceWork.took(body, batch, moved);
            if (moved > 0) dev.deskpet.minecraft.god.GodWorldService.record(body, "smelt", "her", "从炉子里取出了" + moved + "个" + name, false, null);
        }
        boolean stillCooking = !raw.isEmpty() && (handler.isBurning() || !handler.getSlot(1).getStack().isEmpty());
        body.hands.closeScreen();
        if (stillCooking && waited < loaded * TICKS_PER_ITEM + 400) { phase = Phase.WAIT; return Outcome.RUNNING; }
        if (!raw.isEmpty() && !stillCooking) {
            FurnaceWork.release(body.getWorld(), furnace);
            return Outcome.fail("target", "furnace_changed");
        }
        var facts = new JsonObject();
        facts.addProperty("smelted", taken);
        facts.add("furnace", Things.pos(furnace));
        return Outcome.ok(taken > 0, facts);
    }

    @Override
    public Outcome tick(HerBody body) {
        switch (phase) {
            case WALK -> {
                Outcome step = body.navigator.tick();
                if (step.running() || step.failed()) return step;
                phase = loadedOnce ? Phase.UNLOAD : Phase.LOAD;
                return open(body);
            }
            case COOL -> {
                if (++cooling % 20 != 0) return Outcome.RUNNING;
                if (!body.hands.withinReach(furnace)) return Outcome.fail("start", "moved_away");
                return open(body);
            }
            case WAIT -> {
                waited++;
                if (waited % 100 == 0) body.hands.aimAt(furnace.toCenterPos());
                if (waited == loaded * TICKS_PER_ITEM + 20 || waited % (TICKS_PER_ITEM * 8) == 0 || waited > loaded * TICKS_PER_ITEM + 20 && waited % 200 == 0) {
                    phase = Phase.UNLOAD;
                    if (!body.hands.withinReach(furnace)) {
                        Outcome walk = body.navigator.start(furnace, 3.4);
                        if (walk.failed()) return walk;
                        if (walk.running()) { phase = Phase.WALK; return walk; }
                    }
                    return open(body);
                }
                return Outcome.RUNNING;
            }
            default -> { return open(body); }
        }
    }
}
