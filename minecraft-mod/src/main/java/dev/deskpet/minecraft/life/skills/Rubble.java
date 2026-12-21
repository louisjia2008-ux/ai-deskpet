package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import java.util.List;
import java.util.function.Predicate;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;

/**
 * Stone she has no use for stays in the gallery. Carried home it fills the one chest within a few weeks,
 * and then her bag has too few free slots to start the next shift.
 */
final class Rubble {
    private record Keep(Predicate<ItemStack> match, int count) {}

    // A stack of masonry covers tools, a furnace and a night shelter; the farm tills with a little dirt.
    private static final List<Keep> KEEP = List.of(
        new Keep(s -> s.isOf(Items.COBBLESTONE) || s.isOf(Items.COBBLED_DEEPSLATE), 64),
        new Keep(s -> s.isOf(Items.DIRT), 16),
        new Keep(s -> s.isOf(Items.ANDESITE) || s.isOf(Items.DIORITE) || s.isOf(Items.GRANITE) || s.isOf(Items.TUFF)
            || s.isOf(Items.GRAVEL) || s.isOf(Items.CALCITE), 0));

    private Rubble() {}

    /** Leave everything past each allowance. Returns the number of items left behind. */
    static int leave(HerBody body) {
        var inventory = body.getInventory();
        int left = 0;
        for (Keep keep : KEEP) {
            int kept = 0;
            for (int slot = 0; slot < inventory.size(); slot++) {
                ItemStack stack = inventory.getStack(slot);
                if (stack.isEmpty() || !keep.match().test(stack)) continue;
                int stay = Math.min(stack.getCount(), keep.count() - kept);
                kept += stay;
                left += stack.getCount() - stay;
                if (stay == 0) inventory.setStack(slot, ItemStack.EMPTY);
                else stack.setCount(stay);
            }
        }
        if (left > 0) inventory.markDirty();
        return left;
    }
}
