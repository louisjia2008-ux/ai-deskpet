package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.HerPresence;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.skills.Explore;
import dev.deskpet.minecraft.life.skills.GoTo;
import dev.deskpet.minecraft.life.skills.Hunt;
import dev.deskpet.minecraft.life.skills.Lure;
import dev.deskpet.minecraft.life.skills.Pen;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.ai.goal.TemptGoal;
import net.minecraft.entity.passive.AnimalEntity;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;
import static dev.deskpet.minecraft.gametest.PenTests.ARENA;

public final class LureTests {
    private static final String DAY = "deskpet-gametest:herding";

    @GameTest(structure = "deskpet-gametest:pen_terrain", maxTicks = 2400, skyAccess = true, environment = "deskpet-gametest:pen_terrain")
    public void returnsWithAChickenSeenFromTheFarMeadow(TestContext c) {
        var her = PenTests.supplied(c);
        var pasture = new BlockPos(85, 10, 60);
        var open = setup(() -> {
            for (int x = 3; x <= 94; x++) for (int z = 1; z <= 72; z++)
                c.setBlockState(new BlockPos(x, 9, z), Blocks.GRASS_BLOCK);
        });
        AnimalEntity[] bird = new AnimalEntity[1];
        var prepare = setup(() -> {
            bird[0] = c.spawnEntity(EntityType.CHICKEN, pasture);
            her.give(new ItemStack(Items.WHEAT_SEEDS));
        });
        her.run(TestBody.inOrder(PenTests.build(her), open, new GoTo(her.abs(52, 10, 36), 0), prepare,
            new Lure("minecraft:chicken", c.getAbsolutePos(pasture))), t -> {
            var pen = Pen.of(t.body);
            t.expect(pen != null && !pen.gate().isWithinDistance(c.getAbsolutePos(pasture), 80), "short pasture");
            t.expect(bird[0] != null && t.outcome.progress() && pen.contains(bird[0]) && !pen.open(c.getWorld())
                && t.count(Items.WHEAT_SEEDS) == 1, "lost bird, seed or gate");
        });
    }

    static Skill setup(Runnable action) {
        return new Skill() {
            @Override public String name() { return "fixture"; }
            @Override public Outcome start(HerBody body) { action.run(); return Outcome.ok(true); }
            @Override public Outcome tick(HerBody body) { throw new AssertionError(); }
        };
    }

    @GameTest(structure = ARENA, maxTicks = 80, skyAccess = true, environment = DAY)
    public void vanillaWheatRange(TestContext c) {
        var her = PenTests.yard(c).give(new ItemStack(Items.WHEAT));
        var near = c.spawnMob(EntityType.SHEEP, new BlockPos(12, 10, 13));
        var far = c.spawnMob(EntityType.SHEEP, new BlockPos(12, 10, 15));
        her.expect(her.body.hands.hold(Items.WHEAT), "could not hold wheat");
        her.expect(new TemptGoal(near, 1.1, near::isBreedingItem, false).canStart(), "not tempted at nine");
        her.expect(!new TemptGoal(far, 1.1, far::isBreedingItem, false).canStart(), "tempted at eleven");
        HerPresence.leave(her.body);
        c.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 800, skyAccess = true, environment = DAY)
    public void sheepThroughGate(TestContext c) { lead(c, EntityType.SHEEP, Items.WHEAT, false); }

    @GameTest(structure = ARENA, maxTicks = 800, skyAccess = true, environment = DAY)
    public void cowThroughGate(TestContext c) { lead(c, EntityType.COW, Items.WHEAT, false); }

    @GameTest(structure = ARENA, maxTicks = 800, skyAccess = true, environment = DAY)
    public void pigThroughGate(TestContext c) { lead(c, EntityType.PIG, Items.CARROT, false); }

    @GameTest(structure = ARENA, maxTicks = 800, skyAccess = true, environment = DAY)
    public void chickenThroughGate(TestContext c) { lead(c, EntityType.CHICKEN, Items.WHEAT_SEEDS, false); }

    @GameTest(structure = ARENA, maxTicks = 650, skyAccess = true, environment = DAY)
    public void stopsForALostSheep(TestContext c) { lead(c, EntityType.SHEEP, Items.WHEAT, true); }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true, environment = DAY)
    public void roundsTheFenceForASecondSheep(TestContext c) {
        var her = PenTests.supplied(c);
        var pasture = new BlockPos(3, 10, 16);
        AnimalEntity[] sheep = new AnimalEntity[2];
        var prepare = setup(() -> {
            for (int x = 1; x <= 21; x++) for (int z = 1; z <= 21; z++)
                c.setBlockState(new BlockPos(x, 9, z), Blocks.GRASS_BLOCK);
            sheep[0] = c.spawnEntity(EntityType.SHEEP, new BlockPos(13, 10, 16));
            sheep[1] = c.spawnEntity(EntityType.SHEEP, pasture);
            her.give(new ItemStack(Items.WHEAT));
        });
        her.run(TestBody.inOrder(PenTests.build(her), prepare,
            new Lure("minecraft:sheep", c.getAbsolutePos(pasture))), t -> {
            var pen = Pen.of(t.body);
            t.expect(t.outcome.progress() && !pen.open(c.getWorld()) && pen.contains(sheep[0]) && pen.contains(sheep[1]),
                "lost a sheep " + t.body.getPos() + " " + sheep[0].getPos() + " " + sheep[1].getPos() + " " + pen.gate());
        });
    }

    private void lead(TestContext c, EntityType<? extends AnimalEntity> kind, Item food, boolean lost) {
        var her = PenTests.supplied(c);
        var spawn = new BlockPos(12, 10, 2);
        AnimalEntity[] animal = { null };
        var prepare = setup(() -> {
            for (int x = 8; x <= 16; x++) for (int z = 1; z <= 10; z++)
                c.setBlockState(new BlockPos(x, 9, z), Blocks.GRASS_BLOCK);
            // TestContext.spawnMob clears the vanilla goals, including temptation.
            animal[0] = c.spawnEntity(kind, spawn);
            animal[0].setAiDisabled(lost);
            her.give(new ItemStack(food));
            her.expect(!Pen.of(her.body).contains(animal[0]) && !animal[0].isBaby(), "bad setup");
        });
        var lure = new Lure(Registries.ENTITY_TYPE.getId(kind).toString(), c.getAbsolutePos(spawn));
        her.run(TestBody.inOrder(PenTests.build(her), prepare, lure), t -> {
            var pen = Pen.of(t.body);
            t.expect(animal[0] != null && pen != null && !pen.open(c.getWorld()) && t.count(food) == 1,
                "gate open, food spent or missing herd");
            String positions = "her " + t.body.getPos() + ", animal " + animal[0].getPos() + ", gate " + pen.gate();
            if (lost) t.expect(t.outcome.failed() && t.outcome.reason().equals("herd_lost") && !pen.contains(animal[0]), positions);
            else t.expect(t.outcome.progress() && pen.contains(animal[0])
                && t.outcome.facts().get("arrived").getAsInt() == 1, positions);
            if (!lost) PenTests.timed(t);
        });
    }

    @GameTest(structure = ARENA, maxTicks = 850, skyAccess = true, environment = "deskpet-gametest:yard_gathering")
    public void keepsTheLastPathDuringBriefCover(TestContext c) { cover(c, true); }

    @GameTest(structure = ARENA, maxTicks = 600, skyAccess = true, environment = "deskpet-gametest:yard_gathering")
    public void givesUpWhenTheAnimalStaysHidden(TestContext c) { cover(c, false); }

    private void cover(TestContext c, boolean brief) {
        var her = PenTests.supplied(c);
        var spawn = new BlockPos(12, 10, 2);
        AnimalEntity[] cow = new AnimalEntity[1];
        var prepare = setup(() -> {
            for (int x = 8; x <= 16; x++) for (int z = 1; z <= 10; z++)
                c.setBlockState(new BlockPos(x, 9, z), Blocks.GRASS_BLOCK);
            cow[0] = c.spawnEntity(EntityType.COW, spawn);
            cow[0].setAiDisabled(true);
            her.give(new ItemStack(Items.WHEAT));
        });
        var lure = new Lure("minecraft:cow", c.getAbsolutePos(spawn));
        var walk = new Skill() {
            int ticks;
            public String name() { return lure.name(); }
            public Outcome start(HerBody body) { return lure.start(body); }
            public void stop(HerBody body) { lure.stop(body); }
            public Outcome tick(HerBody body) {
                ticks++;
                if (ticks == 2 || brief && ticks == 10) {
                    var block = ticks == 2 ? Blocks.STONE : Blocks.AIR;
                    c.setBlockState(spawn.up(3), block);
                    for (int x = -2; x <= 2; x++) for (int y = 0; y <= 2; y++)
                        c.setBlockState(spawn.add(x, y, 1), block);
                    if (ticks == 2) her.expect(!Hunt.grazing(body, cow[0]), "cow still in view");
                    else cow[0].setAiDisabled(false);
                }
                return lure.tick(body);
            }
        };
        her.run(TestBody.inOrder(PenTests.build(her), new GoTo(her.abs(12, 10, 9), 0), prepare, walk), t -> {
            var pen = Pen.of(t.body);
            t.expect(!pen.open(c.getWorld()) && t.count(Items.WHEAT) == 1, "opened gate or lost bait");
            if (brief) t.expect(t.outcome.progress() && pen.contains(cow[0]), "lost a cow behind a momentary screen");
            else t.expect(t.outcome.failed() && "adult_unreachable".equals(t.outcome.reason())
                && walk.ticks <= 45 && !t.body.navigator.active(), "followed an unseen cow");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = "deskpet-gametest:pen_terrain")
    public void walksUpFromALowerHomeToAnAnimal(TestContext c) { hillside(c, true); }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true, environment = "deskpet-gametest:pen_terrain")
    public void leadsFromALowerMeadowToTheGate(TestContext c) { hillside(c, false); }

    private void hillside(TestContext c, boolean startLow) {
        var field = new BlockPos(4, 4, 3);
        var her = PenTests.supplied(c);
        var spawn = startLow ? new BlockPos(12, 10, 9) : field;
        AnimalEntity[] cow = new AnimalEntity[1];
        var slope = setup(() -> {
            for (int z = 1; z <= 8; z++) c.setBlockState(new BlockPos(12, 9, z), Blocks.AIR);
            // A full bank keeps a grazing cow on the test slope before she comes into temptation range.
            for (int x = 0; x <= 21; x++) for (int z = 0; z <= 10; z++) {
                var ground = new BlockPos(x, Math.clamp(z, 3, 9), z);
                c.setBlockState(ground, Blocks.GRASS_BLOCK);
                if (x == 0 || x == 21 || z == 0) c.setBlockState(ground.up(), Blocks.OAK_FENCE);
            }
            if (startLow) c.setBlockState(field.up(3), Blocks.OAK_PLANKS);
            her.give(new ItemStack(Items.WHEAT));
        });
        var walk = new GoTo(c.getAbsolutePos(startLow ? field : new BlockPos(12, 10, 10)), 0);
        var prepare = setup(() -> cow[0] = c.spawnEntity(EntityType.COW, spawn));
        her.run(TestBody.inOrder(PenTests.build(her), slope, walk, prepare,
            new Lure("minecraft:cow", c.getAbsolutePos(spawn))), t -> {
            var pen = Pen.of(t.body);
            t.expect(cow[0] != null && t.outcome.progress() && pen.contains(cow[0]) && !pen.open(c.getWorld()),
                "uphill path, her " + t.body.getPos().subtract(her.abs(4, 4, 3).toCenterPos())
                    + " cow " + (cow[0] == null ? "none" : cow[0].getPos().subtract(her.abs(4, 4, 3).toCenterPos())));
        });
    }

    @GameTest(structure = "deskpet-gametest:pen_terrain", maxTicks = 650, skyAccess = true, environment = "deskpet-gametest:pen_terrain")
    public void scoutKeepsAPathOnLand(TestContext c) {
        // Two dry meadows. The nearer heading needs a river crossing before she can see any cow.
        var start = new BlockPos(48, 13, 48);
        for (int x = -3; x <= 3; x++) for (int z = -36; z <= 36; z++) {
            var floor = start.add(x, -1, z);
            if (z < 6 || z > 10) c.setBlockState(floor, Blocks.GRASS_BLOCK);
            else if (Math.abs(x) == 3) {
                for (int y = 0; y <= 3; y++) c.setBlockState(floor.up(y), Blocks.STONE);
            } else {
                c.setBlockState(floor.down(), Blocks.STONE);
                c.setBlockState(floor, Blocks.WATER);
            }
        }
        var her = TestBody.spawn(c, start);
        boolean[] wet = {false};
        c.runAtEveryTick(() -> wet[0] |= her.body.isTouchingWater());
        her.run(new Explore(0, 32, false, true).lookingForHerd("minecraft:cow"), t -> {
            t.expect(!wet[0], "swam across a river for a herd survey");
            t.expect(t.outcome.progress() && t.body.getBlockZ() < c.getAbsolutePos(start).getZ() - 24,
                "did not take the dry route");
        });
    }

    // The actual warning range extends into neighbouring 24-block arenas.
    @GameTest(structure = ARENA, maxTicks = 450, skyAccess = true, environment = "deskpet-gametest:herding_patrol")
    public void breakOffWhenThePatrolAppears(TestContext c) {
        var her = PenTests.supplied(c);
        var spawn = new BlockPos(12, 10, 3);
        var patrol = c.spawnMob(EntityType.PILLAGER, spawn.south(2));
        her.run(TestBody.inOrder(PenTests.build(her), setup(() -> {
            c.spawnMob(EntityType.COW, spawn);
            her.expect(her.body.canSee(patrol), "missing patrol in the pasture");
            her.give(new ItemStack(Items.WHEAT));
        }), new Lure("minecraft:cow", c.getAbsolutePos(spawn))), t -> {
            patrol.discard();
            t.expect(t.outcome.failed() && "pasture_patrol".equals(t.outcome.reason()) && t.outcome.facts().has("patrol"),
                "missed the patrol " + t.outcome);
            t.expect(!Pen.of(t.body).open(c.getWorld()) && !t.body.navigator.active(), "left the gate or a route open");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 450, skyAccess = true, environment = DAY)
    public void leavesLambsAndClaimedStockAlone(TestContext c) {
        var her = PenTests.supplied(c);
        var spawn = new BlockPos(12, 10, 3);
        her.run(TestBody.inOrder(PenTests.build(her), setup(() -> {
            var lamb = c.spawnMob(EntityType.SHEEP, spawn);
            lamb.setBaby(true);
            var pet = c.spawnMob(EntityType.SHEEP, spawn.south());
            pet.setCustomName(net.minecraft.text.Text.literal("小白"));
            her.give(new ItemStack(Items.WHEAT));
        }), new Lure("minecraft:sheep", c.getAbsolutePos(spawn))), t ->
            t.expect(t.outcome.failed() && t.outcome.reason().equals("no_adult_nearby"), "approached a pet or baby"));
    }
}
