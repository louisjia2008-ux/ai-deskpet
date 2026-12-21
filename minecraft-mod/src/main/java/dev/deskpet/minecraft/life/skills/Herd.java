package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import net.minecraft.entity.passive.AnimalEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.util.math.Box;

/** Both the household recipe and the actual adult must accept what is in her hand. */
final class Herd {
    static final int RETURN_RANGE = 96;
    private Herd() {}

    static boolean matches(AnimalEntity animal, String type) {
        return Pen.KINDS.contains(animal.getType()) && Registries.ENTITY_TYPE.getId(animal.getType()).toString().equals(type);
    }

    static boolean spotted(HerBody body, String type) {
        var pen = Pen.of(body);
        return pen != null && !body.getWorld().getEntitiesByClass(AnimalEntity.class, body.getBoundingBox().expand(30),
            animal -> matches(animal, type) && !pen.contains(animal) && pen.gate().isWithinDistance(animal.getBlockPos(), RETURN_RANGE)
                && Hunt.wild(animal) && Hunt.grazing(body, animal)).isEmpty();
    }

    static boolean food(String type, ItemStack stack) {
        return switch (type) {
            case "minecraft:sheep", "minecraft:cow" -> stack.isOf(Items.WHEAT);
            case "minecraft:pig" -> stack.isOf(Items.CARROT) || stack.isOf(Items.POTATO) || stack.isOf(Items.BEETROOT);
            case "minecraft:chicken" -> stack.isOf(Items.WHEAT_SEEDS) || stack.isOf(Items.BEETROOT_SEEDS)
                || stack.isOf(Items.PUMPKIN_SEEDS) || stack.isOf(Items.MELON_SEEDS);
            default -> false;
        };
    }

    static boolean hold(HerBody body, String type, AnimalEntity animal) {
        return body.hands.hold(stack -> food(type, stack) && animal.isBreedingItem(stack));
    }

    static Outcome enter(HerBody body, Pen pen) {
        if (pen == null || !pen.intact(body.getWorld()) || pen.open(body.getWorld()))
            return Outcome.fail("target", "pen_not_closed");
        putAway(body);
        var walk = body.navigator.startPasture(pen.at(0, 2), 0, body.navigator.feet());
        return walk.failed() ? walk : Outcome.RUNNING;
    }

    static final class Entry {
        private int waiting;
        int travel;

        Outcome arrive(HerBody body, Pen pen) {
            if (body.navigator.active()) {
                var world = body.getWorld();
                var feet = body.navigator.feet();
                // A hen can be pressed up against the inner face. Let her move before opening the gate.
                if (!pen.covers(feet) && pen.gate().isWithinDistance(feet, 2.25) && !pen.open(world)) {
                    var threshold = new Box(pen.gate()).stretch(0, 1, 0);
                    if (pen.animals(world).stream().anyMatch(a -> a.getBoundingBox().intersects(threshold))) {
                        body.stopMovement();
                        return ++waiting > 40 ? Outcome.fail("target", "entrance_busy") : Outcome.RUNNING;
                    }
                }
                travel++;
                var step = body.navigator.tick();
                if (step.running() || step.failed()) return step;
            }
            if (!pen.setOpen(body, false)) return Outcome.fail("target", "gate_not_shut");
            return Outcome.ok(false);
        }
    }

    // Leave through the gate without leading the existing herd back out.
    static void putAway(HerBody body) {
        if (body.hands.hold(stack -> Pen.KINDS.stream().noneMatch(kind ->
            food(Registries.ENTITY_TYPE.getId(kind).toString(), stack)))) return;
        var bag = body.getInventory();
        for (int slot = 0; slot < 9; slot++)
            if (bag.getStack(slot).isEmpty()) { bag.setSelectedSlot(slot); return; }
    }
}
