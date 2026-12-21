package dev.deskpet.minecraft.god;

import net.minecraft.Bootstrap;
import net.minecraft.SharedConstants;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.storage.NbtWriteView;
import net.minecraft.util.ErrorReporter;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class PlayerIdentityTest {
    @BeforeAll static void bootstrap() { SharedConstants.createGameVersion(); Bootstrap.initialize(); }
    @Test void allEquipmentSurvivesOneArchiveAlongsideTheOffhand() {
        var view = NbtWriteView.create(ErrorReporter.EMPTY);
        PlayerIdentity.writeEquipment(view, slot -> switch (slot) {
            case HEAD -> new ItemStack(Items.DIAMOND_HELMET);
            case CHEST -> new ItemStack(Items.DIAMOND_CHESTPLATE);
            case LEGS -> new ItemStack(Items.DIAMOND_LEGGINGS);
            case FEET -> new ItemStack(Items.DIAMOND_BOOTS);
            case OFFHAND -> new ItemStack(Items.SHIELD);
            default -> ItemStack.EMPTY;
        });
        var equipment = view.getNbt().getCompoundOrEmpty("equipment");
        for (var slot : new EquipmentSlot[]{EquipmentSlot.HEAD, EquipmentSlot.CHEST, EquipmentSlot.LEGS, EquipmentSlot.FEET, EquipmentSlot.OFFHAND})
            assertTrue(equipment.contains(slot.asString()), "Lost equipment slot " + slot);
        assertEquals("minecraft:diamond_helmet", equipment.getCompoundOrEmpty("head").getString("id", ""));
        assertEquals("minecraft:shield", equipment.getCompoundOrEmpty("offhand").getString("id", ""));
    }
}
