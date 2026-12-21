package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import net.minecraft.block.Blocks;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.inventory.SimpleInventory;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.recipe.CraftingRecipe;
import net.minecraft.recipe.Ingredient;
import net.minecraft.recipe.RecipeEntry;
import net.minecraft.recipe.RecipeType;
import net.minecraft.recipe.ShapedRecipe;
import net.minecraft.recipe.display.SlotDisplay;
import net.minecraft.recipe.input.CraftingRecipeInput;
import net.minecraft.registry.Registries;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.Identifier;
import net.minecraft.util.math.BlockPos;

/**
 * Craft with vanilla recipes. Small recipes use her own 2x2 grid; bigger ones need a crafting table she
 * walks to. Ingredients come out of her inventory and the result goes in, exactly as the grid would.
 */
public final class Craft implements Skill {
    private final Item item;
    private final int wanted;
    private final boolean stationary;
    private BlockPos table;
    private int made;
    private boolean inventoryFull;

    public Craft(String itemId, int count) {
        this(itemId, count, false);
    }

    public Craft(String itemId, int count, boolean stationary) {
        this.stationary = stationary;
        this.item = Registries.ITEM.get(Identifier.of(itemId));
        this.wanted = Math.max(1, Math.min(64, count));
    }

    @Override public String name() { return "craft"; }

    private record Plan(RecipeEntry<CraftingRecipe> recipe, int width, int height, List<Optional<Ingredient>> slots) {
        boolean small() { return width <= 2 && height <= 2; }
    }

    private List<Plan> recipes(HerBody body) {
        List<Plan> plans = new ArrayList<>();
        for (RecipeEntry<?> entry : body.getWorld().getServer().getRecipeManager().values()) {
            if (!(entry.value() instanceof CraftingRecipe recipe) || recipe.getType() != RecipeType.CRAFTING) continue;
            if (!producesItem(recipe)) continue;
            @SuppressWarnings("unchecked") RecipeEntry<CraftingRecipe> typed = (RecipeEntry<CraftingRecipe>) entry;
            if (recipe instanceof ShapedRecipe shaped) plans.add(new Plan(typed, shaped.getWidth(), shaped.getHeight(), shaped.getIngredients()));
            else {
                List<Optional<Ingredient>> slots = new ArrayList<>();
                for (Ingredient ingredient : recipe.getIngredientPlacement().getIngredients()) slots.add(Optional.of(ingredient));
                if (slots.isEmpty() || slots.size() > 9) continue;
                int width = slots.size() <= 4 ? 2 : 3;
                plans.add(new Plan(typed, width, (slots.size() + width - 1) / width, slots));
            }
        }
        return plans;
    }

    private boolean producesItem(CraftingRecipe recipe) {
        for (var display : recipe.getDisplays()) {
            SlotDisplay result = display.result();
            if (result instanceof SlotDisplay.StackSlotDisplay stack && stack.stack().isOf(item)) return true;
            if (result instanceof SlotDisplay.ItemSlotDisplay single && single.item().value() == item) return true;
        }
        return false;
    }

    @Override
    public Outcome start(HerBody body) {
        if (item == Registries.ITEM.get(Registries.ITEM.getDefaultId())) return Outcome.fail("target", "unknown_item");
        List<Plan> plans = recipes(body);
        if (plans.isEmpty()) return Outcome.fail("target", "no_recipe");
        return craftLoop(body, plans);
    }

    private Outcome craftLoop(HerBody body, List<Plan> plans) {
        Plan missing = null;
        while (made < wanted) {
            boolean progressed = false;
            for (Plan plan : plans) {
                Map<Integer, Integer> picks = pick(body, plan);
                if (picks == null) { if (missing == null) missing = plan; continue; }
                if (!plan.small() && !nearTable(body)) {
                    BlockPos found = findTable(body);
                    if (found == null) {
                        var facts = new JsonObject();
                        facts.addProperty("need", "minecraft:crafting_table");
                        facts.addProperty("unreachable", unreachableTables.size());
                        return made > 0 ? finish() : Outcome.fail("material", "needs_crafting_table", facts);
                    }
                    table = found;
                    // Waiting out danger inside a hut must never start a walk to another table.
                    if (stationary) {
                        if (!nearTable(body)) return Outcome.fail("target", "table_out_of_reach");
                    } else {
                        Outcome walk = body.navigator.start(found, 3.5);
                        if (walk.failed()) { unreachableTables.add(found); return craftLoop(body, plans); }
                        if (walk.running()) return Outcome.RUNNING;
                    }
                }
                if (!craftOnce(body, plan, picks)) continue;
                progressed = true;
                break;
            }
            if (!progressed) break;
        }
        if (made > 0) return finish();
        if (inventoryFull) return Outcome.fail("target", "inventory_full");
        return missingMaterial(body, missing);
    }

    @Override
    public Outcome tick(HerBody body) {
        Outcome step = body.navigator.tick();
        if (step.running()) return step;
        if (step.failed()) {
            if (table != null) unreachableTables.add(table);
            if (unreachableTables.size() >= 3) return made > 0 ? finish() : Outcome.fail("target", "crafting_table_unreachable");
            return craftLoop(body, recipes(body));
        }
        return craftLoop(body, recipes(body));
    }

    private boolean nearTable(HerBody body) {
        return table != null && body.getWorld().getBlockState(table).isOf(Blocks.CRAFTING_TABLE) && body.hands.withinReach(table);
    }

    private final java.util.Set<BlockPos> unreachableTables = new java.util.HashSet<>();

    private BlockPos findTable(HerBody body) {
        var tables = Things.find(body.getWorld(), body.getBlockPos(), 24, 8, 8, state -> state.isOf(Blocks.CRAFTING_TABLE), pos -> !unreachableTables.contains(pos), 1);
        return tables.isEmpty() ? null : tables.get(0);
    }

    /** Inventory slot for each grid slot, or null when she lacks something. */
    private Map<Integer, Integer> pick(HerBody body, Plan plan) {
        var inventory = body.getInventory();
        int[] left = new int[PlayerInventory.MAIN_SIZE];
        for (int slot = 0; slot < left.length; slot++) left[slot] = inventory.getStack(slot).getCount();
        Map<Integer, Integer> picks = new HashMap<>();
        for (int index = 0; index < plan.slots().size(); index++) {
            Optional<Ingredient> wantedHere = plan.slots().get(index);
            if (wantedHere.isEmpty()) continue;
            int chosen = -1;
            for (int slot = 0; slot < left.length; slot++) {
                if (left[slot] > 0 && wantedHere.get().test(inventory.getStack(slot))) { chosen = slot; break; }
            }
            if (chosen < 0) return null;
            left[chosen]--;
            picks.put(index, chosen);
        }
        return picks;
    }

    private boolean craftOnce(HerBody body, Plan plan, Map<Integer, Integer> picks) {
        var inventory = body.getInventory();
        List<ItemStack> grid = new ArrayList<>();
        for (int index = 0; index < plan.width() * plan.height(); index++) {
            Integer slot = picks.get(index);
            grid.add(slot == null ? ItemStack.EMPTY : inventory.getStack(slot).copyWithCount(1));
        }
        CraftingRecipeInput input = CraftingRecipeInput.create(plan.width(), plan.height(), grid);
        var world = body.getWorld();
        if (!plan.recipe().value().matches(input, world)) return false;
        ItemStack result = plan.recipe().value().craft(input, world.getRegistryManager());
        if (result.isEmpty() || !result.isOf(item)) return false;
        var remainders = plan.recipe().value().getRecipeRemainders(input);
        // Model this single recipe after ingredient removal. A full pack can
        // still fit a recipe that empties a slot or completes an existing stack.
        // Never consume supplies when offerOrDrop would spill the output.
        var preview = new SimpleInventory(PlayerInventory.MAIN_SIZE);
        for (int slot = 0; slot < PlayerInventory.MAIN_SIZE; slot++) {
            var stack = inventory.getStack(slot);
            if (!stack.isEmpty()) preview.setStack(slot, stack.copy());
        }
        for (int slot : picks.values()) preview.removeStack(slot, 1);
        if (!preview.addStack(result.copy()).isEmpty()) {
            inventoryFull = true;
            return false;
        }
        for (ItemStack remainder : remainders) {
            if (!remainder.isEmpty() && !preview.addStack(remainder.copy()).isEmpty()) {
                inventoryFull = true;
                return false;
            }
        }
        for (int slot : picks.values()) inventory.removeStack(slot, 1);
        made += result.getCount();
        result.onCraftByPlayer(body, result.getCount());
        inventory.offerOrDrop(result);
        for (ItemStack remainder : remainders) if (!remainder.isEmpty()) inventory.offerOrDrop(remainder);
        body.getRecipeBook().unlockRecipes(List.of(plan.recipe()), body);
        return true;
    }

    private Outcome missingMaterial(HerBody body, Plan plan) {
        var facts = new JsonObject();
        facts.addProperty("item", Things.id(item));
        if (plan != null) {
            // Name the first ingredient she lacks, as a tag when the recipe accepts a whole family.
            var inventory = body.getInventory();
            Map<Ingredient, Integer> needed = new HashMap<>();
            for (Optional<Ingredient> slot : plan.slots()) slot.ifPresent(ingredient -> needed.merge(ingredient, 1, Integer::sum));
            for (var entry : needed.entrySet()) {
                int have = 0;
                for (int slot = 0; slot < PlayerInventory.MAIN_SIZE; slot++) if (entry.getKey().test(inventory.getStack(slot))) have += inventory.getStack(slot).getCount();
                if (have >= entry.getValue()) continue;
                facts.addProperty("need", describe(entry.getKey()));
                facts.addProperty("count", entry.getValue());
                facts.addProperty("carried", have);
                break;
            }
        }
        return Outcome.fail("material", "missing_ingredients", facts);
    }

    private static String describe(Ingredient ingredient) {
        var items = ingredient.getMatchingItems().toList();
        if (items.size() > 1) {
            if (items.stream().allMatch(entry -> entry.isIn(ItemTags.PLANKS))) return "#minecraft:planks";
            if (items.stream().allMatch(entry -> entry.isIn(ItemTags.LOGS))) return "#minecraft:logs";
            if (items.stream().allMatch(entry -> entry.isIn(ItemTags.WOOL))) return "#minecraft:wool";
            if (items.stream().allMatch(entry -> entry.isIn(ItemTags.STONE_CRAFTING_MATERIALS))) return "#minecraft:stone_crafting_materials";
            if (items.stream().allMatch(entry -> entry.isIn(ItemTags.COALS))) return "#minecraft:coals";
        }
        return items.isEmpty() ? "unknown" : Things.id(items.get(0).value());
    }

    private Outcome finish() {
        var facts = new JsonObject();
        facts.addProperty("item", Things.id(item));
        facts.addProperty("made", made);
        return Outcome.ok(true, facts);
    }
}
