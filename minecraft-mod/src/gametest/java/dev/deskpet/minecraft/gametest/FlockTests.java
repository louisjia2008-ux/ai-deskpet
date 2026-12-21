package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.skills.Breed;
import dev.deskpet.minecraft.life.skills.Lure;
import dev.deskpet.minecraft.life.skills.Pen;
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

public final class FlockTests {
    private static final String DAY = "deskpet-gametest:flock";

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void leadsTwoCowsThroughTheGateAndRaisesACalf(TestContext c) { family(c, EntityType.COW, Items.WHEAT, 3, 1, false); }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void turnsOnTheOtherSideOfAnObstacle(TestContext c) { family(c, EntityType.COW, Items.WHEAT, 3, 1, true); }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void pairAtTheEdgeOfTemptationRange(TestContext c) { family(c, EntityType.COW, Items.WHEAT, 2, 1, false); }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void pairFourBlocksApart(TestContext c) { family(c, EntityType.COW, Items.WHEAT, 3, 2, false); }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void sideBySideSheep(TestContext c) { family(c, EntityType.SHEEP, Items.WHEAT, 3, 1, false); }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void pigsFollowingACarrot(TestContext c) { family(c, EntityType.PIG, Items.CARROT, 3, 1, false); }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void chickensFollowingSeeds(TestContext c) { family(c, EntityType.CHICKEN, Items.WHEAT_SEEDS, 3, 1, false); }

    private void family(TestContext c, EntityType<? extends AnimalEntity> kind, Item food, int z0, int width, boolean mirror) {
        var id = Registries.ENTITY_TYPE.getId(kind).toString();
        var her = PenTests.supplied(c);
        var pasture = new BlockPos(12, 10, z0);
        var stock = new java.util.ArrayList<AnimalEntity>();
        var graze = LureTests.setup(() -> {
            for (int x = 8; x <= 16; x++) for (int z = 1; z <= 10; z++)
                c.setBlockState(new BlockPos(x, 9, z), Blocks.GRASS_BLOCK);
            if (mirror) c.setBlockState(new BlockPos(9, 10, 8), Blocks.STONE);
            stock.add(c.spawnEntity(kind, pasture.east(width)));
            stock.add(c.spawnEntity(kind, pasture.west(width)));
            her.give(new ItemStack(food, 2));
        });
        var checkGate = LureTests.setup(() -> {
            var pen = Pen.of(her.body);
            var doorway = new net.minecraft.util.math.Box(pen.gate()).stretch(0, 1, 0);
            her.expect(!pen.open(c.getWorld()) && stock.stream().allMatch(a -> pen.contains(a)
                && !doorway.intersects(a.getBoundingBox())), "closed on the second follower");
        });
        her.run(TestBody.inOrder(PenTests.build(her), graze, new Lure(id, c.getAbsolutePos(pasture)), checkGate,
            new Breed(id)), t -> {
            var pen = Pen.of(t.body);
            var herd = pen.animals(c.getWorld());
            t.expect(t.outcome.progress() && !pen.open(c.getWorld()) && herd.size() == 3 && t.count(food) == 0
                && herd.stream().filter(AnimalEntity::isBaby).count() == 1, "incomplete family " + herd.size());
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = DAY)
    public void staggeredSheepClearTheGate(TestContext c) { family(c, EntityType.SHEEP, Items.WHEAT, 2, 2, false); }
}
