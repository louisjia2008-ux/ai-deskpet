package dev.deskpet.minecraft.life;

import net.minecraft.component.DataComponentTypes;
import net.minecraft.component.type.AttributeModifiersComponent;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.entity.attribute.EntityAttribute;
import net.minecraft.entity.attribute.EntityAttributes;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.entry.RegistryEntry;

/**
 * What a player does without thinking: put on the best armour in her pockets, hold the best weapon.
 * Values come from the items' own attribute modifiers, so new materials rank themselves.
 */
public final class Wardrobe {
    private static final EquipmentSlot[] ARMOUR = { EquipmentSlot.HEAD, EquipmentSlot.CHEST, EquipmentSlot.LEGS, EquipmentSlot.FEET };

    /** Skills that move stacks around her pockets themselves. */
    static final java.util.Set<String> BUSY = java.util.Set.of("chest_store", "chest_take", "give", "craft", "station_run");

    private Wardrobe() {}

    /** Sum of one attribute's additive modifiers that this stack gives when worn or held in that slot. */
    public static double value(ItemStack stack, EquipmentSlot slot, RegistryEntry<EntityAttribute> attribute) {
        if (stack.isEmpty()) return 0;
        double[] total = { 0 };
        stack.getOrDefault(DataComponentTypes.ATTRIBUTE_MODIFIERS, AttributeModifiersComponent.DEFAULT)
            .applyModifiers(slot, (entry, modifier) -> { if (entry.equals(attribute)) total[0] += modifier.value(); });
        return total[0];
    }

    /** Armour points plus half the toughness: how much a piece is worth in that slot. */
    public static double protection(ItemStack stack, EquipmentSlot slot) {
        var equippable = stack.get(DataComponentTypes.EQUIPPABLE);
        if (equippable == null || equippable.slot() != slot) return 0;
        return value(stack, slot, EntityAttributes.ARMOR) + 0.5 * value(stack, slot, EntityAttributes.ARMOR_TOUGHNESS);
    }

    /** Swap in any better piece from her pockets. Returns how many slots changed. */
    public static int wearBest(HerBody body) {
        if (body.isUsingItem() || body.hands.digging()) return 0;
        PlayerInventory inventory = body.getInventory();
        int changed = 0;
        for (EquipmentSlot slot : ARMOUR) {
            ItemStack worn = body.getEquippedStack(slot);
            if (!worn.isEmpty() && net.minecraft.enchantment.EnchantmentHelper.hasAnyEnchantmentsWith(worn,
                    net.minecraft.component.EnchantmentEffectComponentTypes.PREVENT_ARMOR_CHANGE)) continue;
            double best = protection(worn, slot);
            int from = -1;
            for (int i = 0; i < PlayerInventory.MAIN_SIZE; i++) {
                double value = protection(inventory.getStack(i), slot);
                if (value > best + 1e-6) { best = value; from = i; }
            }
            if (from < 0) continue;
            ItemStack piece = inventory.getStack(from);
            inventory.setStack(from, worn.copy());
            body.equipStack(slot, piece.copy());
            changed++;
        }
        // A shield goes in the free off hand; she never displaces something else held there.
        if (body.getOffHandStack().isEmpty()) {
            for (int i = 0; i < PlayerInventory.MAIN_SIZE; i++) {
                ItemStack stack = inventory.getStack(i);
                if (!stack.isOf(net.minecraft.item.Items.SHIELD)) continue;
                body.equipStack(EquipmentSlot.OFFHAND, stack.copy());
                inventory.setStack(i, ItemStack.EMPTY);
                changed++;
                break;
            }
        }
        return changed;
    }

    /** The main-inventory slot of her hardest-hitting sword, else axe, or -1. */
    public static int bestWeapon(PlayerInventory inventory) {
        int best = -1;
        double damage = 0;
        boolean sword = false;
        for (int i = 0; i < PlayerInventory.MAIN_SIZE; i++) {
            ItemStack stack = inventory.getStack(i);
            boolean isSword = stack.isIn(net.minecraft.registry.tag.ItemTags.SWORDS);
            if (!isSword && !stack.isIn(net.minecraft.registry.tag.ItemTags.AXES)) continue;
            double hit = value(stack, EquipmentSlot.MAINHAND, EntityAttributes.ATTACK_DAMAGE);
            // A sword is the weapon she trusts; an axe only when she has no sword at all.
            if (best < 0 || isSword && !sword || isSword == sword && hit > damage) { best = i; damage = hit; sword = isSword; }
        }
        return best;
    }
}
