package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.recipe.RecipeType;
import net.minecraft.recipe.input.CraftingRecipeInput;

/** Pair almost spent, unmodified stone or wooden picks in her 2x2 grid. No custom names,
 * enchantments, special components, or other types of tools may be consumed. */
public final class RepairPicks implements Skill {
    @Override public String name() { return "repair_picks"; }

    private static boolean eligible(ItemStack stack) {
        if ((!stack.isOf(Items.STONE_PICKAXE) && !stack.isOf(Items.WOODEN_PICKAXE))
            || stack.getCount() != 1 || !stack.isDamaged()
            || stack.getMaxDamage() - stack.getDamage() > (stack.isOf(Items.WOODEN_PICKAXE) ? 20 : 24)) return false;
        ItemStack plain = stack.getItem().getDefaultStack();
        plain.setDamage(stack.getDamage());
        return ItemStack.areItemsAndComponentsEqual(plain, stack);
    }

    private static List<Integer> worn(PlayerInventory inventory) {
        var stone = new ArrayList<Integer>();
        var wood = new ArrayList<Integer>();
        for (int i = 0; i < PlayerInventory.MAIN_SIZE; i++) {
            var stack = inventory.getStack(i);
            if (eligible(stack)) (stack.isOf(Items.STONE_PICKAXE) ? stone : wood).add(i);
        }
        var candidates = stone.size() >= 2 || wood.isEmpty() ? stone : wood;
        candidates.sort(Comparator.comparingInt((Integer i) -> inventory.getStack(i).getDamage()).reversed());
        return candidates;
    }

    public static int available(HerBody body) { return worn(body.getInventory()).size(); }

    @Override public Outcome start(HerBody body) {
        if (!body.isAlive() || body.currentScreenHandler != body.playerScreenHandler || body.isUsingItem())
            return Outcome.fail("start", "busy");
        var world = body.getWorld();
        var inventory = body.getInventory();
        int merged = 0, before = StoneQuarry.stoneUses(body);
        while (merged < PlayerInventory.MAIN_SIZE - 1) {
            var slots = worn(inventory);
            if (slots.size() < 2) break;
            int a = slots.get(0), b = slots.get(1);
            var first = inventory.getStack(a);
            var second = inventory.getStack(b);
            var grid = CraftingRecipeInput.create(2, 2, List.of(first.copy(), second.copy(), ItemStack.EMPTY, ItemStack.EMPTY));
            var recipe = world.getServer().getRecipeManager().getFirstMatch(RecipeType.CRAFTING, grid, world);
            if (recipe.isEmpty()) break;
            var result = recipe.get().value().craft(grid, world.getRegistryManager());
            if (!result.isOf(first.getItem()) || result.getCount() != 1
                || result.getDamage() >= Math.min(first.getDamage(), second.getDamage())) break;
            inventory.removeStack(b, 1);
            inventory.setStack(a, result);
            inventory.markDirty();
            merged++;
        }
        var facts = new JsonObject();
        facts.addProperty("freed", merged);
        facts.addProperty("usesBefore", before);
        facts.addProperty("usesAfter", StoneQuarry.stoneUses(body));
        return Outcome.ok(merged > 0, facts);
    }

    @Override public Outcome tick(HerBody body) { return Outcome.fail("start", "busy"); }
}
