package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.skills.Breed;
import dev.deskpet.minecraft.life.skills.GoTo;
import dev.deskpet.minecraft.life.skills.Hunt;
import dev.deskpet.minecraft.life.skills.Lure;
import dev.deskpet.minecraft.life.skills.Pen;
import dev.deskpet.minecraft.life.skills.Shear;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.passive.AnimalEntity;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;
import static dev.deskpet.minecraft.gametest.PenTests.ARENA;

public final class BreedTests {
    private static final String DAY = "deskpet-gametest:breeding";

    @GameTest(structure = ARENA, maxTicks = 850, skyAccess = true, environment = "deskpet-gametest:pen_terrain")
    public void proceedsAfterTheDoorwayClearsAndFeedsTwoParents(TestContext c) {
        var her = PenTests.supplied(c);
        int[] held = {0};
        var pair = LureTests.setup(() -> {
            var pen = Pen.of(her.body);
            var chicken = c.spawnMob(EntityType.CHICKEN, new BlockPos(12, 10, 13));
            var step = net.minecraft.util.math.Vec3d.of(pen.inward().getVector()).multiply(0.36);
            chicken.setPosition(pen.gate().toBottomCenterPos().add(step));
            c.spawnEntity(EntityType.CHICKEN, new BlockPos(13, 10, 16));
            her.give(new ItemStack(Items.WHEAT_SEEDS, 2));
            c.runAtEveryTick(() -> {
                if (held[0] >= 10 || !pen.gate().isWithinDistance(her.body.getBlockPos(), 2.25)) return;
                her.expect(!pen.open(c.getWorld()) && her.count(Items.WHEAT_SEEDS) == 2, "did not yield to parent");
                if (++held[0] == 10) {
                    chicken.setPosition(pen.at(-1, 2).toBottomCenterPos());
                    chicken.setAiDisabled(false);
                }
            });
        });
        her.run(TestBody.inOrder(PenTests.build(her), new GoTo(her.abs(12, 10, 6), 0), pair,
            new Breed("minecraft:chicken")), t -> {
            var pen = Pen.of(t.body);
            t.expect(held[0] == 10 && t.outcome.progress() && !pen.open(c.getWorld()) && t.count(Items.WHEAT_SEEDS) == 0
                && pen.animals(c.getWorld()).stream().filter(AnimalEntity::isBaby).count() == 1, "missing birth");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 700, skyAccess = true, environment = DAY)
    public void keepsTheGateShutWhileAParentStandsInTheDoorway(TestContext c) {
        var her = PenTests.supplied(c);
        boolean[] opened = {false};
        var pair = LureTests.setup(() -> {
            var pen = Pen.of(her.body);
            var chicken = c.spawnMob(EntityType.CHICKEN, new BlockPos(12, 10, 13));
            var step = net.minecraft.util.math.Vec3d.of(pen.inward().getVector()).multiply(0.36);
            chicken.setPosition(pen.gate().toBottomCenterPos().add(step));
            her.expect(pen.contains(chicken) && c.getWorld().isSpaceEmpty(chicken, chicken.getBoundingBox()),
                "parent must be touching the inside of the gate");
            c.spawnMob(EntityType.CHICKEN, new BlockPos(13, 10, 16));
            c.runAtEveryTick(() -> opened[0] |= pen.open(c.getWorld()));
            her.give(new ItemStack(Items.WHEAT_SEEDS, 2));
        });
        her.run(TestBody.inOrder(PenTests.build(her), new GoTo(her.abs(12, 10, 6), 0), pair,
            new Breed("minecraft:chicken")), t -> {
            var pen = Pen.of(t.body);
            t.expect(!opened[0] && !pen.open(c.getWorld()) && pen.animals(c.getWorld()).size() == 2,
                "opened onto a stationary parent");
            t.expect(t.outcome.failed() && "entrance_busy".equals(t.outcome.reason()) && t.count(Items.WHEAT_SEEDS) == 2,
                "failed to yield the doorway or spent feed");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void bringsAnotherCowBackWithoutLosingTheFirst(TestContext c) {
        var her = PenTests.supplied(c);
        var pasture = new BlockPos(12, 10, 3);
        var stock = new java.util.ArrayList<AnimalEntity>();
        var graze = LureTests.setup(() -> {
            for (int x = 8; x <= 16; x++) for (int z = 1; z <= 10; z++)
                c.setBlockState(new BlockPos(x, 9, z), Blocks.GRASS_BLOCK);
            stock.add(c.spawnEntity(EntityType.COW, pasture.east(2)));
            her.give(new ItemStack(Items.WHEAT, 2));
        });
        var second = LureTests.setup(() -> {
            var pen = Pen.of(her.body);
            her.expect(!pen.open(c.getWorld()) && pen.animals(c.getWorld()).size() == 1, "first cow not secured");
            stock.add(c.spawnEntity(EntityType.COW, pasture.west(2)));
        });
        var at = c.getAbsolutePos(pasture);
        her.run(TestBody.inOrder(PenTests.build(her), graze, new Lure("minecraft:cow", at),
            second, new Lure("minecraft:cow", at), new Breed("minecraft:cow")), t -> {
            var pen = Pen.of(t.body);
            var herd = pen.animals(c.getWorld());
            t.expect(t.outcome.progress() && !pen.open(c.getWorld()) && herd.size() == 3 && t.count(Items.WHEAT) == 0
                && herd.containsAll(stock) && herd.stream().filter(AnimalEntity::isBaby).count() == 1, "incomplete family " + herd.size());
        });
    }

    @GameTest(structure = ARENA, maxTicks = 700, skyAccess = true, environment = DAY)
    public void lambAndCooldown(TestContext c) { breed(c, EntityType.SHEEP, Items.WHEAT); }

    @GameTest(structure = ARENA, maxTicks = 700, skyAccess = true, environment = DAY)
    public void calfAndCooldown(TestContext c) { breed(c, EntityType.COW, Items.WHEAT); }

    @GameTest(structure = ARENA, maxTicks = 700, skyAccess = true, environment = DAY)
    public void pigletAndCooldown(TestContext c) { breed(c, EntityType.PIG, Items.POTATO); }

    @GameTest(structure = ARENA, maxTicks = 700, skyAccess = true, environment = DAY)
    public void chickAndCooldown(TestContext c) { breed(c, EntityType.CHICKEN, Items.WHEAT_SEEDS); }

    private void breed(TestContext c, EntityType<? extends AnimalEntity> kind, Item food) {
        var her = PenTests.supplied(c);
        var id = Registries.ENTITY_TYPE.getId(kind).toString();
        var pair = LureTests.setup(() -> {
            c.spawnEntity(kind, new BlockPos(11, 10, 13));
            c.spawnEntity(kind, new BlockPos(13, 10, 16));
            her.give(new ItemStack(food, 4));
        });
        her.run(TestBody.inOrder(PenTests.build(her), new GoTo(her.abs(12, 10, 6), 0), pair, new Breed(id)), t -> {
            var pen = Pen.of(t.body);
            var herd = pen.animals(c.getWorld());
            t.expect(t.outcome.progress() && !pen.open(c.getWorld()) && t.count(food) == 2, "did not breed");
            PenTests.timed(t);
            t.expect(herd.size() == 3 && herd.stream().filter(AnimalEntity::isBaby).count() == 1
                && herd.stream().filter(a -> a.getBreedingAge() > 0).count() == 2, "missing infant or cooldown");
            var again = new Breed(id).start(t.body);
            t.expect(again.failed() && again.reason().equals("no_ready_pair") && t.count(food) == 2, "fed twice");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1000, skyAccess = true, environment = "deskpet-gametest:yard_gathering")
    public void takesOnlyOneSurplusAdult(TestContext c) {
        var her = PenTests.supplied(c).give(new ItemStack(Items.IRON_SWORD)).give(new ItemStack(Items.IRON_AXE));
        var stock = LureTests.setup(() -> {
            for (int x = 11; x <= 13; x++) c.spawnMob(EntityType.COW, new BlockPos(x, 10, 15));
            c.spawnMob(EntityType.COW, new BlockPos(12, 10, 16)).setBaby(true);
        });
        var hunt = new Hunt(type -> type == EntityType.COW, 3, 24).inPen(true);
        her.run(TestBody.inOrder(PenTests.build(her), new GoTo(her.abs(12, 10, 6), 0), stock, hunt), t -> {
            var pen = Pen.of(t.body);
            var herd = pen.animals(c.getWorld());
            t.expect(t.outcome.progress() && t.count(Items.BEEF) > 0 && herd.size() == 3
                && herd.stream().filter(AnimalEntity::isBaby).count() == 1, "wrong harvest");
            t.expect(herd.stream().allMatch(a -> a.getHealth() == a.getMaxHealth()) && !pen.open(c.getWorld()),
                "struck a bystander or left the gate open");
            t.expect(!new Hunt(type -> type == EntityType.COW, 1, 8).start(t.body).running(), "hunted residents");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true, environment = "deskpet-gametest:yard_gathering")
    public void takesFleeceOnlyFromTheOneUnshornSheep(TestContext c) {
        var her = PenTests.supplied(c).give(new ItemStack(Items.IRON_AXE));
        var stock = LureTests.setup(() -> {
            for (int x : new int[] {11, 13}) c.spawnMob(EntityType.SHEEP, new BlockPos(x, 10, 14)).setSheared(true);
            c.spawnMob(EntityType.SHEEP, new BlockPos(12, 10, 16));
        });
        var hunt = new Hunt(type -> type == EntityType.SHEEP, 1, 24).inPen(true, true);
        her.run(TestBody.inOrder(PenTests.build(her), stock, hunt), t -> {
            var pen = Pen.of(t.body);
            var left = pen.animals(c.getWorld());
            t.expect(t.outcome.progress() && left.size() == 2 && left.stream().allMatch(a ->
                a instanceof net.minecraft.entity.passive.SheepEntity sheep && sheep.isSheared()
                    && sheep.getHealth() == sheep.getMaxHealth()), "chose a shorn sheep for a bed");
            t.expect(t.body.hands.count(s -> s.isIn(net.minecraft.registry.tag.ItemTags.WOOL)) == 1
                && !pen.open(c.getWorld()), "lost the fleece or the gate");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true, environment = "deskpet-gametest:yard_gathering")
    public void shearsAtHomeWithoutTakingAParent(TestContext c) {
        var her = PenTests.supplied(c).give(new ItemStack(Items.SHEARS));
        var stock = LureTests.setup(() -> c.spawnMob(EntityType.SHEEP, new BlockPos(13, 10, 15)));
        her.run(TestBody.inOrder(PenTests.build(her), new GoTo(her.abs(12, 10, 6), 0), stock,
            new Shear().inPen(true)), t -> {
            var pen = Pen.of(t.body);
            t.expect(t.outcome.progress() && t.outcome.facts().get("wool").getAsInt() > 0
                && pen.animals(c.getWorld()).size() == 1 && !pen.open(c.getWorld()), "no safe fleece " + looseWool(t, pen));
        });
    }

    private String looseWool(TestBody t, Pen pen) {
        var centre = pen.gate().toBottomCenterPos();
        var items = t.body.getWorld().getEntitiesByClass(net.minecraft.entity.ItemEntity.class,
            new net.minecraft.util.math.Box(pen.gate()).expand(9), i -> i.isAlive());
        return "her " + t.body.getPos().subtract(centre) + " drops "
            + items.stream().map(i -> i.getPos().subtract(centre)).toList();
    }

    @GameTest(structure = ARENA, maxTicks = 540, skyAccess = true, environment = DAY)
    public void countsAChickAgainstTheInsideOfTheGateOnly(TestContext c) {
        var her = PenTests.supplied(c);
        her.run(PenTests.build(her), t -> {
            var pen = Pen.of(t.body);
            var centre = pen.gate().toBottomCenterPos();
            var step = net.minecraft.util.math.Vec3d.of(pen.inward().getVector()).multiply(0.24);
            var chick = c.spawnMob(EntityType.CHICKEN, new BlockPos(11, 10, 14));
            chick.setBaby(true);
            chick.setPosition(centre.subtract(step));
            t.expect(c.getWorld().isSpaceEmpty(chick, chick.getBoundingBox()) && pen.animals(c.getWorld()).isEmpty(),
                "counted a chick on the outside");
            chick.setPosition(centre.add(step));
            t.expect(c.getWorld().isSpaceEmpty(chick, chick.getBoundingBox()), "fixture overlaps the closed gate");
            t.expect(pen.animals(c.getWorld()).contains(chick), "lost a chick against the inner gate");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 540, skyAccess = true, environment = DAY)
    public void savesTheLastPortionAndRejectsMixedAndYoungPairs(TestContext c) {
        var her = PenTests.supplied(c);
        her.run(PenTests.build(her), t -> {
            var sheep = c.spawnEntity(EntityType.SHEEP, new BlockPos(11, 10, 13));
            var other = c.spawnEntity(EntityType.SHEEP, new BlockPos(13, 10, 16));
            c.spawnEntity(EntityType.COW, new BlockPos(11, 10, 15));
            t.give(new ItemStack(Items.WHEAT));
            var shortOne = new Breed("minecraft:sheep").start(t.body);
            t.expect(shortOne.failed() && shortOne.kind().equals("material"), "committed the only wheat");
            t.give(new ItemStack(Items.WHEAT));
            other.setBaby(true);
            t.expect(new Breed("minecraft:sheep").start(t.body).failed(), "fed a baby or a mixed pair");
            other.setBreedingAge(30);
            t.expect(new Breed("minecraft:sheep").start(t.body).failed(), "ignored one parent's cooldown");
            t.expect(!sheep.isInLove() && t.count(Items.WHEAT) == 2, "wasted wheat");
        });
    }
}
