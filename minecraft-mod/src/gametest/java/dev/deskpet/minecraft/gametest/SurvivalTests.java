package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.HerPresence;
import dev.deskpet.minecraft.life.LifeChannel;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.life.skills.Eat;
import dev.deskpet.minecraft.life.skills.Fight;
import dev.deskpet.minecraft.life.skills.Flee;
import dev.deskpet.minecraft.life.skills.Sleep;
import dev.deskpet.minecraft.life.skills.Hunt;
import dev.deskpet.minecraft.life.skills.Shear;
import dev.deskpet.minecraft.life.skills.Craft;
import dev.deskpet.minecraft.life.skills.Mine;
import dev.deskpet.minecraft.life.skills.Forage;
import dev.deskpet.minecraft.life.skills.GrowGrass;
import dev.deskpet.minecraft.life.skills.DigIn;
import dev.deskpet.minecraft.life.skills.DigOut;
import dev.deskpet.minecraft.life.skills.GoTo;
import dev.deskpet.minecraft.life.skills.Smelt;
import dev.deskpet.minecraft.life.OwnerBlocks;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.BedBlock;
import net.minecraft.block.Blocks;
import net.minecraft.block.enums.BedPart;
import net.minecraft.entity.EntityType;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.test.TestContext;
import net.minecraft.text.Text;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

public final class SurvivalTests {
    private static final String ARENA = "deskpet-gametest:arena";
    private static final String YARD = "deskpet-gametest:yard";

    @GameTest(structure = YARD, maxTicks = 200)
    public void eatsWhenHungry(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.BREAD, 4)).give(new ItemStack(Items.ROTTEN_FLESH, 4));
        her.body.getHungerManager().setFoodLevel(8);
        her.run(new Eat(), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not eat");
            test.expect(test.body.getHungerManager().getFoodLevel() >= 17, "food " + test.body.getHungerManager().getFoodLevel());
            var facts = test.outcome.facts();
            test.expect(facts.get("foodBefore").getAsInt() == 8 && facts.get("eaten").getAsInt() == 2, "wrong meal size");
            test.expect(facts.getAsJsonObject("consumed").get("minecraft:bread").getAsInt() == 4 - test.count(Items.BREAD), "bread count did not match");
            test.expect(test.count(Items.ROTTEN_FLESH) == 4, "ate rotten flesh");
        });
    }

    @GameTest(structure = YARD, maxTicks = 40)
    public void interruptedUseIsNotAMeal(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.BREAD, 1));
        her.body.getHungerManager().setFoodLevel(8);
        her.run(new Eat(), test -> {
            test.expect(test.outcome.failed() && "could_not_eat".equals(test.outcome.reason()), "interrupted use counted as a meal");
            test.expect(test.count(Items.BREAD) == 1 && test.outcome.facts().get("eaten").getAsInt() == 0, "invented food");
        });
        her.expect(her.body.isUsingItem(), "test must interrupt a real use");
        her.body.stopUsingItem();
    }

    @GameTest(structure = YARD, maxTicks = 200)
    public void countsLastPortionsOfDifferentFoods(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.BREAD)).give(new ItemStack(Items.APPLE));
        her.body.getHungerManager().setFoodLevel(8);
        her.run(new Eat(), test -> {
            test.expect(test.outcome.progress() && test.outcome.facts().get("eaten").getAsInt() == 2, "missed a portion");
            var foods = test.outcome.facts().getAsJsonObject("consumed");
            test.expect(foods.get("minecraft:bread").getAsInt() == 1 && foods.get("minecraft:apple").getAsInt() == 1, "wrong foods");
            test.expect(test.count(Items.APPLE) + test.count(Items.BREAD) == 0, "food remained");
        });
    }

    @GameTest(structure = YARD, maxTicks = 40)
    public void saysWhenThereIsNoFood(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.ROTTEN_FLESH, 4));
        her.body.getHungerManager().setFoodLevel(8);
        her.run(new Eat(), test -> test.expect(test.outcome.failed() && "material".equals(test.outcome.kind()), "should need food"));
    }

    /** A bed in a room open only on the far side: close to the bed from outside is not close enough. */
    private static void bedRoom(TestContext context) {
        var foot = new BlockPos(14, 2, 12);
        var bed = Blocks.RED_BED.getDefaultState().with(BedBlock.FACING, Direction.EAST);
        context.setBlockState(foot, bed.with(BedBlock.PART, BedPart.FOOT));
        context.setBlockState(foot.east(), bed.with(BedBlock.PART, BedPart.HEAD));
        for (int y = 2; y <= 3; y++) {
            for (int z = 10; z <= 14; z++) context.setBlockState(new BlockPos(13, y, z), Blocks.OAK_PLANKS);
            for (int x = 13; x <= 17; x++) { context.setBlockState(new BlockPos(x, y, 10), Blocks.OAK_PLANKS); context.setBlockState(new BlockPos(x, y, 14), Blocks.OAK_PLANKS); }
        }
    }

    // Time of day comes from the test environment (its own batch), never set by the test: tests run side by side,
    // and a night set by one made the others' dig_in wait for morning.
    @GameTest(structure = ARENA, maxTicks = 100, skyAccess = true, environment = "deskpet-gametest:day")
    public void waitsForNightBeforeSleeping(TestContext context) {
        bedRoom(context);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5));
        Outcome day = new Sleep(her.abs(15, 2, 12)).start(her.body);
        if (day.status() != Outcome.Status.WAIT) throw context.createError("did not wait for night: " + day.toJson());
        context.addInstantFinalTask(() -> dev.deskpet.minecraft.life.HerPresence.leave(her.body));
    }

    @GameTest(structure = ARENA, maxTicks = 400, skyAccess = true, environment = "deskpet-gametest:night")
    public void sleepsInHerBedAtNight(TestContext context) {
        bedRoom(context);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5));
        var sleep = new Sleep(her.abs(15, 2, 12));
        Outcome first = sleep.start(her.body);
        context.addInstantFinalTask(() -> {
            if (first.failed()) throw context.createError("could not start: " + first.toJson());
            Outcome now = sleep.tick(her.body);
            if (!her.body.isSleeping()) throw context.createError("not asleep yet: " + now.toJson());
            sleep.stop(her.body);
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            // Alone in its batch, so safe here: morning again for the batches after it (the environment does not restore it).
            context.setTime(1000);
        });
    }

    @GameTest(structure = ARENA, maxTicks = 700)
    public void fightsOffAZombie(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.IRON_SWORD));
        var zombie = context.spawnMob(EntityType.ZOMBIE, new BlockPos(14, 2, 14));
        zombie.setPersistent();
        her.run(new Fight(16, 4), test -> {
            test.expect(!zombie.isAlive(), "zombie still alive");
            test.expect(test.body.isAlive(), "she died");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 140)
    public void staysOnTheRimWhenSheSeesAcrossARavine(TestContext context) {
        // Equal Y and line of sight tell her nothing about the floor between two ledges.
        for (int x : new int[]{8, 9, 14, 15}) for (int z = 11; z <= 13; z++)
            for (int y = 2; y <= 6; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(9, 7, 12));
        var zombie = context.spawnMob(EntityType.ZOMBIE, new BlockPos(14, 7, 12));
        zombie.setAiDisabled(true);
        context.waitAndRun(40, zombie::discard);
        context.waitAndRun(3, () -> {
            her.expect(her.body.canSee(zombie), "fixture needs a visible mob");
            her.expect(her.body.isOnGround() && context.getBlockState(new BlockPos(11, 6, 12)).isAir(),
                "fixture needs an open drop below her feet");
            her.run(new Fight(6, 4), test -> {
                test.expect(test.body.getBlockY() == test.abs(9, 7, 12).getY() && test.body.getHealth() == 20
                    && test.body.getBlockX() < test.abs(10, 7, 12).getX(),
                    "ran off a cliff " + test.body.getPos());
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 60)
    public void neverSwingsAtACreeper(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.IRON_SWORD));
        var creeper = context.spawnMob(EntityType.CREEPER, new BlockPos(9, 2, 6));
        creeper.setAiDisabled(true);
        // Radius 5: the creeper is 3 away, and a neighbouring test's zombie can come within 12.
        her.run(new Fight(5, 4), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && !test.outcome.progress(), "fought something");
            test.expect(creeper.getHealth() == creeper.getMaxHealth(), "hit the creeper");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 60)
    public void neverStandsToFightACreaking(TestContext context) {
        // Seed 33, r22: a creaking takes no harm from a sword; standing to fight one is standing to die.
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.IRON_SWORD));
        var creaking = context.spawnMob(EntityType.CREAKING, new BlockPos(9, 2, 6));
        creaking.setAiDisabled(true);
        her.run(new Fight(5, 4), test ->
            test.expect(test.outcome.status() == Outcome.Status.OK && !test.outcome.progress(), "fought the creaking: " + test.outcome));
    }

    @GameTest(structure = ARENA, maxTicks = 300, skyAccess = true)
    public void runsAwayFromAZombie(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 11));
        var zombie = context.spawnMob(EntityType.ZOMBIE, new BlockPos(4, 2, 11));
        zombie.setAiDisabled(true);
        her.run(new Flee(null), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not get away");
            test.expect(zombie.squaredDistanceTo(test.body) > 9 * 9, "only " + Math.sqrt(zombie.squaredDistanceTo(test.body)) + " away");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 300, skyAccess = true)
    public void stopsRunningFromSomethingThatKeepsUpAndHitsHer(TestContext context) {
        // Acceptance 4, 20261209-1: a drowned kept pace and hit her eight times while she ran. The zombie here stands
        // still; every 15 ticks it is put beside her again and strikes, as one that keeps up would.
        var her = TestBody.spawn(context, new BlockPos(6, 2, 11));
        var zombie = context.spawnMob(EntityType.ZOMBIE, new BlockPos(4, 2, 11));
        zombie.setAiDisabled(true);
        for (int tick = 10; tick <= 120; tick += 15) context.waitAndRun(tick, () -> {
            if (her.body.isRemoved() || her.body.isDead()) return;
            zombie.refreshPositionAndAngles(her.body.getX() + 1, her.body.getY(), her.body.getZ(), 0, 0);
            her.body.damage(context.getWorld(), context.getWorld().getDamageSources().mobAttack(zombie), 2);
        });
        her.run(new Flee(null), test -> {
            test.expect(test.outcome.status() == Outcome.Status.FAIL && "caught".equals(test.outcome.reason()),
                "kept running: " + test.outcome.status() + " " + test.outcome.reason());
            test.expect(test.body.getHealth() >= 12, "took too many hits first: health " + test.body.getHealth());
        });
    }

    @GameTest(structure = ARENA, maxTicks = 600)
    public void runsIntoHerHutWhenSheHasOne(TestContext context) {
        checkRefuge(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 600)
    public void crossesTheDoorwayBeforeStoppingAtHerRefuge(TestContext context) {
        checkRefuge(context, true);
    }

    @GameTest(structure = ARENA, maxTicks = 80)
    public void closesAnAlreadyOpenHutDoorWhenResting(TestContext context) {
        var at = new BlockPos(9, 2, 12);
        var door = Blocks.OAK_DOOR.getDefaultState().with(net.minecraft.block.DoorBlock.FACING, Direction.SOUTH);
        context.setBlockState(at, door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.LOWER));
        context.setBlockState(at.up(), door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        var her = TestBody.spawn(context, new BlockPos(9, 2, 10));
        var entrance = context.getAbsolutePos(at);
        dev.deskpet.minecraft.life.OwnerBlocks.builtHome(her.abs(7, 1, 8), her.abs(11, 5, 12));
        her.expect(her.body.hands.use(entrance) && context.getBlockState(at).get(net.minecraft.block.DoorBlock.OPEN), "test door is not open");
        her.run(new dev.deskpet.minecraft.life.skills.Rest(24, entrance), test ->
            test.expect(!context.getBlockState(at).get(net.minecraft.block.DoorBlock.OPEN), "resting with the front door open"));
    }

    // Use the two remaining home slots in this group. The home_guard
    // tests already occupy seven of the server's eight protected sites.
    @GameTest(structure = ARENA, maxTicks = 80, environment = "deskpet-gametest:adobe")
    public void shutsTheEntranceAndDoesNotChaseOutsideAtNight(TestContext context) {
        // 1904769886, t785327. A husk at the entrance drew her out.
        var at = new BlockPos(9, 2, 12);
        var door = Blocks.OAK_DOOR.getDefaultState().with(net.minecraft.block.DoorBlock.FACING, Direction.SOUTH)
            .with(net.minecraft.block.DoorBlock.OPEN, true);
        context.setBlockState(at, door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.LOWER));
        context.setBlockState(at.up(), door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        var her = TestBody.spawn(context, new BlockPos(9, 2, 10));
        OwnerBlocks.builtHome(her.abs(7, 1, 8), her.abs(11, 5, 12));
        var entrance = context.getAbsolutePos(at);
        var outside = context.spawnMob(EntityType.HUSK, new BlockPos(9, 2, 13));
        outside.setAiDisabled(true);
        java.util.function.Supplier<com.google.gson.JsonObject> reading = () ->
            LifeChannel.observe(context.getWorld().getServer(), her.body).getAsJsonArray("hutDoors").get(0).getAsJsonObject();
        her.expect(reading.get().get("open").getAsBoolean(), "missing live open door");
        her.run(new Fight(10, 6).holdInside(entrance), test -> {
            test.expect(!reading.get().get("open").getAsBoolean() && !reading.get().get("powered").getAsBoolean(),
                "front door left open");
            test.expect(test.body.getBlockPos().equals(her.abs(9, 2, 10)) && !test.body.navigator.active(), "left home after closing");
            test.expect(outside.isAlive() && test.outcome.facts().get("hits").getAsInt() == 0, "contact through closed door");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 80, environment = "deskpet-gametest:adobe")
    public void neverFollowsAnEnemyThroughAnOwnersDoor(TestContext context) {
        var at = new BlockPos(9, 2, 12);
        var door = Blocks.OAK_DOOR.getDefaultState().with(net.minecraft.block.DoorBlock.FACING, Direction.SOUTH)
            .with(net.minecraft.block.DoorBlock.OPEN, true);
        context.setBlockState(at, door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.LOWER));
        context.setBlockState(at.up(), door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        var her = TestBody.spawn(context, new BlockPos(9, 2, 10));
        OwnerBlocks.builtHome(her.abs(7, 1, 8), her.abs(11, 5, 12));
        var entrance = context.getAbsolutePos(at);
        OwnerBlocks.placed(entrance);
        var outside = context.spawnMob(EntityType.HUSK, new BlockPos(9, 2, 15));
        outside.setAiDisabled(true);
        her.run(new Fight(10, 6).holdInside(entrance), test -> {
            try {
                test.expect(context.getBlockState(at).get(net.minecraft.block.DoorBlock.OPEN), "changed an owner's door");
                test.expect(test.body.getBlockPos().equals(her.abs(9, 2, 10)) && !test.body.navigator.active(), "chased outside");
            } finally { OwnerBlocks.removed(entrance); }
        });
    }

    @GameTest(structure = ARENA, maxTicks = 400, environment = "deskpet-gametest:occupied")
    public void escapesAwayFromAnInvadedHut(TestContext context) {
        checkInvader(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 400, environment = "deskpet-gametest:occupied")
    public void dropsTheRefugeIfACreeperArrivesDuringFlight(TestContext context) {
        checkInvader(context, true);
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void doesNotRunHomePastACreeper(TestContext context) {
        refugeWalls(context);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 18));
        // Beside the way to the door, not straight ahead of her.
        var creeper = context.spawnMob(EntityType.CREEPER, new BlockPos(12, 2, 15));
        creeper.setAiDisabled(true);
        var spot = creeper.getBlockPos();
        double[] closest = {Double.POSITIVE_INFINITY};
        context.runAtEveryTick(() -> { if (!her.body.isRemoved()) closest[0] = Math.min(closest[0], her.body.getBlockPos().getSquaredDistance(spot)); });
        her.run(new Flee(her.abs(8, 2, 8)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not get away: " + test.outcome);
            test.expect(closest[0] >= 16, "ran past the creeper within " + Math.sqrt(closest[0]) + " blocks");
        });
    }

    private void checkInvader(TestContext context, boolean late) {
        refugeWalls(context);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 16));
        var target = her.abs(9, 2, 10);
        var spot = her.abs(9, 2, 9); // just beyond the destination, behind the closed door
        OwnerBlocks.builtHome(her.abs(6, 1, 6), her.abs(12, 5, 12));
        if (late) {
            var pursuer = context.spawnMob(EntityType.ZOMBIE, new BlockPos(4, 2, 19));
            pursuer.setAiDisabled(true);
            context.waitAndRun(3, () -> {
                pursuer.discard();
                context.spawnMob(EntityType.CREEPER, new BlockPos(9, 2, 9)).setAiDisabled(true);
            });
        } else context.spawnMob(EntityType.CREEPER, new BlockPos(9, 2, 9)).setAiDisabled(true);
        double[] closest = {Double.POSITIVE_INFINITY};
        context.runAtEveryTick(() -> closest[0] = Math.min(closest[0], her.body.getBlockPos().getSquaredDistance(spot)));
        her.run(new Flee(target, true), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "retreat failed " + test.outcome);
            test.expect(closest[0] >= 25, "went through the occupied room before fleeing: " + closest[0]);
            test.expect(test.body.getBlockPos().getSquaredDistance(spot) >= 100, "ran toward the occupied hut " + test.body.getBlockPos());
            test.expect(!context.getBlockState(new BlockPos(9, 2, 12)).get(net.minecraft.block.DoorBlock.OPEN), "opened the occupied hut");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120, environment = "deskpet-gametest:occupied")
    public void checksForIntrudersBeforeWalkingToBed(TestContext context) {
        refugeWalls(context);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 18));
        OwnerBlocks.builtHome(her.abs(6, 1, 6), her.abs(12, 5, 12));
        context.spawnMob(EntityType.CREEPER, new BlockPos(9, 2, 9)).setAiDisabled(true);
        her.expect("refuge_occupied".equals(new Sleep(her.abs(8, 2, 8)).start(her.body).reason()), "went to bed with a creeper");
        HerPresence.leave(her.body);
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120, environment = "deskpet-gametest:occupied")
    public void checksTheRoomAgainWhileReturningHome(TestContext context) {
        refugeWalls(context);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 18));
        OwnerBlocks.builtHome(her.abs(6, 1, 6), her.abs(12, 5, 12));
        context.waitAndRun(3, () -> context.spawnMob(EntityType.CREEPER, new BlockPos(9, 2, 9)).setAiDisabled(true));
        her.run(new GoTo(her.abs(9, 2, 10), 0), test -> {
            test.expect("interrupted".equals(test.outcome.kind()) && "refuge_occupied".equals(test.outcome.reason()), "walked into a creeper");
            test.expect(test.body.getBlockZ() > her.abs(9, 2, 12).getZ(), "crossed the threshold");
        });
    }

    private void refugeWalls(TestContext context) {
        // Her hut with the bed on the floor inside. Reach is measured from her eyes, so the old 1.5 to the bed was
        // never met: she stood planning while a skeleton shot her (seed 33, r15).
        for (int x = 6; x <= 12; x++) for (int z = 6; z <= 12; z++) for (int y = 2; y <= 4; y++) {
            boolean wall = x == 6 || x == 12 || z == 6 || z == 12;
            context.setBlockState(new BlockPos(x, y, z), wall ? Blocks.OAK_PLANKS.getDefaultState() : Blocks.AIR.getDefaultState());
        }
        for (int x = 6; x <= 12; x++) for (int z = 6; z <= 12; z++) context.setBlockState(new BlockPos(x, 5, z), Blocks.OAK_PLANKS);
        var door = Blocks.OAK_DOOR.getDefaultState().with(net.minecraft.block.DoorBlock.FACING, Direction.SOUTH);
        context.setBlockState(new BlockPos(9, 2, 12), door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.LOWER));
        context.setBlockState(new BlockPos(9, 3, 12), door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        var bed = Blocks.RED_BED.getDefaultState().with(BedBlock.FACING, Direction.EAST);
        context.setBlockState(new BlockPos(7, 2, 8), bed.with(BedBlock.PART, BedPart.FOOT));
        context.setBlockState(new BlockPos(8, 2, 8), bed.with(BedBlock.PART, BedPart.HEAD));
    }

    private void checkRefuge(TestContext context, boolean interior) {
        refugeWalls(context);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 16));
        var zombie = context.spawnMob(EntityType.ZOMBIE, new BlockPos(4, 2, 19));
        zombie.setAiDisabled(true);
        her.run(interior ? new Flee(her.abs(9, 2, 10), true) : new Flee(her.abs(8, 2, 8)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not get away: " + test.outcome);
            BlockPos at = test.body.getBlockPos();
            if (interior) {
                test.expect(at.equals(her.abs(9, 2, 10)), "stopped in the doorway: " + at);
                test.expect(!context.getBlockState(new BlockPos(9, 2, 12)).get(net.minecraft.block.DoorBlock.OPEN), "door left open");
            }
            BlockPos inside = her.abs(7, 2, 7);
            test.expect(at.getX() >= inside.getX() && at.getX() <= inside.getX() + 4 && at.getZ() >= inside.getZ() && at.getZ() <= inside.getZ() + 4,
                "not in her hut: " + at);
        });
    }

    @GameTest(structure = YARD, maxTicks = 40)
    public void staysHerselfAfterRespawning(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6));
        her.body.setHealth(0);
        her.body.onDeath(context.getWorld().getDamageSources().generic());
        var server = context.getWorld().getServer();
        HerPresence.respawn(her.body);
        var reborn = server.getPlayerManager().getPlayer(her.body.getUuid());
        if (!(reborn instanceof HerBody body) || body == her.body || !body.isAlive()) throw context.createError("no living replacement");
        if (body.networkHandler.player != body) throw context.createError("disconnect would save the dead body");
        body.getInventory().insertStack(new ItemStack(Items.APPLE, 7));
        HerPresence.leave(body);
        var rejoined = HerPresence.join(server, body.getGameProfile());
        if (rejoined == null) throw context.createError("could not rejoin");
        try {
            if (!rejoined.isAlive() || rejoined.hands.count(Items.APPLE) != 7)
                throw context.createError("lost health or inventory earned after respawn");
        } finally { HerPresence.leave(rejoined); }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 900)
    public void huntsAWildCowForFood(TestContext context) {
        // Looks no further than this arena (centre, eleven out): a cow in the next test is nearer from a corner.
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_SWORD));
        var cow = context.spawnMob(EntityType.COW, new BlockPos(18, 2, 18));
        her.run(new Hunt(type -> type == EntityType.COW, 1, 11), test -> {
            test.expect(!cow.isAlive(), "cow still alive");
            test.expect(test.count(Items.BEEF) >= 1, "no beef picked up");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true, environment = "deskpet-gametest:day")
    public void huntsASpiderByDayForString(TestContext context) {
        // Seed 20261209: two sheep in the whole land round about. Four string make a wool; spiders leave her be by day.
        // A spider drops none to two string, so only the kill is certain.
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_SWORD));
        var spider = context.spawnMob(EntityType.SPIDER, new BlockPos(17, 2, 17));
        her.run(new Hunt(type -> type == EntityType.SPIDER, 1, 11), test -> {
            test.expect(!spider.isAlive(), "spider still alive");
            test.expect(test.outcome.status() == Outcome.Status.OK, "hunt failed: " + test.outcome.toJson());
            test.expect(test.body.isAlive(), "killed by the spider");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void picksUpStringLeftFromASpiderSheFought(TestContext context) {
        // A spider that turned on her is fought, not hunted, and the fight leaves its string where it fell: the next
        // hunt, finding nothing to hunt, picks that up rather than walking off without it.
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_SWORD));
        var string = new net.minecraft.entity.ItemEntity(context.getWorld(), her.abs(15, 2, 14).getX() + 0.5, her.abs(15, 2, 14).getY(),
            her.abs(15, 2, 14).getZ() + 0.5, new ItemStack(Items.STRING, 2));
        context.getWorld().spawnEntity(string);
        her.run(new Hunt(type -> type == EntityType.SPIDER, 1, 11), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not pick it up: " + test.outcome.toJson());
            test.expect(test.count(Items.STRING) == 2, "string " + test.count(Items.STRING));
        });
    }

    @GameTest(structure = ARENA, maxTicks = 80, skyAccess = true, environment = "deskpet-gametest:day")
    public void leavesStringAloneWhenAnotherMonsterIsBesideIt(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12));
        var spider = context.spawnMob(EntityType.SPIDER, new BlockPos(18, 2, 12));
        context.spawnMob(EntityType.SKELETON, new BlockPos(21, 2, 12));
        var step = new Hunt(type -> type == EntityType.SPIDER, 1, 16);
        try {
            her.expect(!Hunt.fibres(her.body).get("spider").getAsBoolean(), "unsafe string was advertised");
            her.expect(step.start(her.body).failed(), "set off towards a group");
            her.expect(spider.isAlive(), "disturbed a neutral spider");
        } finally { HerPresence.leave(her.body); }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 80, skyAccess = true, environment = "deskpet-gametest:day")
    public void breaksOffTheSearchForStringWhenSightIsLost(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(7, 2, 12));
        var spider = context.spawnMob(EntityType.SPIDER, new BlockPos(18, 2, 12));
        var step = new Hunt(type -> type == EntityType.SPIDER, 1, 13);
        try {
            her.expect(step.start(her.body).running(), "did not notice the lone spider");
            for (int z = 8; z <= 16; z++) for (int y = 2; y <= 5; y++)
                context.setBlockState(new BlockPos(13, y, z), Blocks.STONE);
            her.expect(!spider.canSee(her.body), "test wall did not screen the spider");
            her.expect(step.tick(her.body).failed(), "kept following a spider out of sight");
            her.expect(!her.body.navigator.active(), "left a walk running after losing sight");
        } finally { HerPresence.leave(her.body); }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 80, skyAccess = true, environment = "deskpet-gametest:day")
    public void doesNotGoUnderAnOverhangForString(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(9, 2, 12));
        var spider = context.spawnMob(EntityType.SPIDER, new BlockPos(17, 2, 12));
        for (int x = 15; x <= 20; x++) for (int z = 9; z <= 15; z++)
            context.setBlockState(new BlockPos(x, 5, z), Blocks.STONE);
        try {
            her.expect(spider.canSee(her.body), "fixture hid the cave entrance");
            her.expect(new Hunt(type -> type == EntityType.SPIDER, 1, 10).start(her.body).failed(),
                "went after a spider under a stone ceiling");
        } finally { HerPresence.leave(her.body); }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 40, environment = "deskpet-gametest:day")
    public void noticesWildSheepThirtyBlocksAway(TestContext context) {
        // Offsets (20, 4, 22) give exactly 30 blocks inside this 24-by-24 arena.
        var her = TestBody.spawn(context, new BlockPos(1, 2, 1));
        var grazing = new BlockPos(21, 6, 23);
        context.setBlockState(grazing.down(), Blocks.GRASS_BLOCK);
        var sheep = context.spawnMob(EntityType.SHEEP, grazing);
        var named = context.spawnMob(EntityType.SHEEP, grazing);
        named.setCustomName(Text.literal("Dolly"));
        try {
            var observed = LifeChannel.observe(context.getWorld().getServer(), her.body);
            var at = Things.pos(sheep.getBlockPos());
            her.expect(observed.getAsJsonObject("fibres").get("sheep").getAsBoolean(), "in-range sheep missing from fibre survey");
            var group = observed.getAsJsonArray("sightings").asList().stream()
                .map(entry -> entry.getAsJsonObject())
                .filter(entry -> entry.get("type").getAsString().equals("minecraft:sheep") && at.equals(entry.get("at")))
                .findFirst().orElseThrow(() -> context.createError("missed the wild sheep at " + at));
            // A sheep from a neighbouring arena may share the 16x16 area: count only what is really wild there.
            var area = sheep.getChunkPos();
            long wild = context.getWorld().getEntitiesByClass(net.minecraft.entity.passive.SheepEntity.class,
                her.body.getBoundingBox().expand(64), other -> other.getChunkPos().equals(area)
                    && other.squaredDistanceTo(her.body) <= 64 * 64 && other != named && dev.deskpet.minecraft.life.skills.Hunt.wild(other)).size();
            if (group.get("count").getAsInt() != wild) throw context.createError("counted the named sheep: " + group + " vs " + wild + " wild");
        } finally {
            sheep.discard();
            named.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 40, skyAccess = true, environment = "deskpet-gametest:day")
    public void ignoresAnimalsUnderStoneButNotForestGrazing(TestContext context) {
        // The only sighting at a hungry mesa hut was a chicken 44 blocks below it.
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12));
        var cave = new BlockPos(15, 2, 10);
        var forest = new BlockPos(8, 2, 18);
        for (int x = -2; x <= 2; x++) for (int y = 0; y <= 3; y++) for (int z = -2; z <= 2; z++) {
            if (y == 3 || Math.abs(x) == 2 || Math.abs(z) == 2) context.setBlockState(cave.add(x, y, z), Blocks.STONE);
        }
        context.setBlockState(forest.up(3), Blocks.OAK_LEAVES);
        var chicken = context.spawnMob(EntityType.CHICKEN, cave);
        var cow = context.spawnMob(EntityType.COW, forest);
        try {
            var observed = LifeChannel.observe(context.getWorld().getServer(), her.body);
            var seen = observed.getAsJsonArray("sightings").asList().stream()
                .map(e -> e.getAsJsonObject().get("at")).toList();
            her.expect(!seen.contains(Things.pos(chicken.getBlockPos())), "a buried chicken invited a cave trip");
            her.expect(seen.contains(Things.pos(cow.getBlockPos())), "lost food under leaves");
            var stale = new dev.deskpet.minecraft.life.skills.GoTo(chicken.getBlockPos(), 8, true).start(her.body);
            her.expect(stale.failed() && "not_a_pasture".equals(stale.reason()), "followed an old cave sighting");
        } finally {
            chicken.discard();
            cow.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    // The 40-block nearby query must not see flocks from neighbouring fixtures.
    @GameTest(structure = "deskpet-gametest:long_grass", maxTicks = 60, skyAccess = true, environment = "deskpet-gametest:pasture")
    public void seesAPatrolBetweenPastureObservationsAndStopsBeforeWalkingIntoIt(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3, 2, 6));
        var patrol = context.spawnMob(EntityType.PILLAGER, new BlockPos(36, 2, 6));
        var walk = new dev.deskpet.minecraft.life.skills.Explore(270, 64, false, true);
        try {
            for (int z = 1; z <= 10; z++) for (int y = 2; y < 7; y++)
                context.setBlockState(new BlockPos(21, y, z), Blocks.STONE);
            her.expect(!her.body.canSee(patrol), "patrol visible through stone");
            var first = walk.start(her.body);
            her.expect(first.running(), "mistook hidden patrol for visible danger " + first);
            for (int z = 1; z <= 10; z++) for (int y = 2; y < 7; y++)
                context.setBlockState(new BlockPos(21, y, z), Blocks.AIR);
            her.expect(her.body.canSee(patrol), "blocked view");
            for (int i = 0; i < 5 && first.running(); i++) first = walk.tick(her.body);
            her.expect(first.failed() && "pasture_patrol".equals(first.reason()) && !her.body.navigator.active(),
                "kept walking towards a patrol " + first);
            her.expect(Things.pos(patrol.getBlockPos()).equals(first.facts().get("patrol")), "missing warning position");
            var again = new dev.deskpet.minecraft.life.skills.Explore(270, 64, false, true).start(her.body);
            her.expect(again.failed() && "pasture_patrol".equals(again.reason()), "ignored visible patrol at departure");
        } finally {
            patrol.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = "deskpet-gametest:long_grass", maxTicks = 60, skyAccess = true, environment = "deskpet-gametest:pasture")
    public void remembersOnlyVisibleDistantSheepAndStillNeedsToWalkThere(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3, 2, 6));
        var sheep = context.spawnMob(EntityType.SHEEP, new BlockPos(81, 2, 6));
        var far = context.spawnMob(EntityType.SHEEP, new BlockPos(100, 2, 6));
        var server = context.getWorld().getServer();
        java.util.function.Predicate<BlockPos> seen = pos -> LifeChannel.observe(server, her.body).getAsJsonArray("sightings")
            .asList().stream().anyMatch(entry -> Things.pos(pos).equals(entry.getAsJsonObject().get("at")));
        try {
            her.expect(her.body.canSee(sheep), "the test pasture is not open");
            her.expect(seen.test(sheep.getBlockPos()), "ignored a flock in daylight less than one leg away");
            her.expect(!seen.test(far.getBlockPos()), "counted a flock beyond the limit");
            her.expect(!Hunt.sheepNearby(her.body, 40), "a distant sighting was treated as nearby wool");
            for (int z = 1; z <= 10; z++) for (int y = 2; y < 7; y++)
                context.setBlockState(new BlockPos(37, y, z), Blocks.STONE);
            her.expect(!seen.test(sheep.getBlockPos()), "saw a distant flock behind a wall");
        } finally {
            far.discard();
            sheep.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void foodTripStopsOnNewDangerBetweenObservations(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12));
        her.body.setHealth(1);
        context.waitAndRun(3, () -> {
            var mob = context.spawnMob(EntityType.SKELETON, new BlockPos(17, 2, 13));
            mob.setAiDisabled(true);
        });
        her.run(new dev.deskpet.minecraft.life.skills.GoTo(her.abs(20, 2, 12), 2, true), test -> {
            test.expect("interrupted".equals(test.outcome.kind()) && "danger".equals(test.outcome.reason()),
                "kept following a food lead at low health");
            test.expect(!test.body.navigator.active(), "still walking after seeing danger");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void scoutingStopsBeforeAnExposedCreeperSelectsATarget(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 12));
        var mob = context.spawnMob(EntityType.CREEPER, new BlockPos(15, 2, 12));
        mob.setAiDisabled(true);
        her.run(new dev.deskpet.minecraft.life.skills.Explore(-90, 64, false, true), test -> {
            test.expect("interrupted".equals(test.outcome.kind()) && "danger".equals(test.outcome.reason()),
                "the scout walked toward a visible creeper");
            test.expect(!test.body.navigator.active(), "the unsafe walk was not stopped");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 320, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void quarryScoutHeadsForExposedRockWithoutAwardingIt(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 12));
        var ridge = new BlockPos(21, 1, 12);
        for (int x = 0; x < 25; x++) for (int z = 0; z < 25; z++) {
            var at = new BlockPos(x, 1, z);
            boolean outcrop = x >= 19 && x <= 23 && z >= 10 && z <= 14;
            context.setBlockState(at, outcrop ? Blocks.STONE : Blocks.RED_TERRACOTTA);
        }
        her.run(new dev.deskpet.minecraft.life.skills.Explore(90, 32, false, true, false, true), test -> {
            test.expect(test.body.getBlockPos().isWithinDistance(context.getAbsolutePos(ridge), 6),
                "missed the visible outcrop " + test.outcome);
            test.expect(context.getBlockState(ridge).isOf(Blocks.STONE) && test.count(Items.COBBLESTONE) == 0,
                "scouting must not break a block or award materials");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 80, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void stopsAFieldTripAsSoonAsThunderStarts(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(0, 2, 23));
        var scout = new dev.deskpet.minecraft.life.skills.Explore(225, 32, false, true);
        var world = context.getWorld();
        float rain = world.getRainGradient(1), thunder = world.getThunderGradient(1);
        try {
            her.expect(scout.start(her.body).running(), "no outward walk to interrupt");
            // Change and restore the gradients inside one synchronous test step.
            world.setRainGradient(1);
            world.setThunderGradient(1);
            her.expect(world.isThundering(), "fixture did not start a thunderstorm");
            var step = Outcome.RUNNING;
            for (int i = 0; i < 5 && step.running(); i++) step = scout.tick(her.body);
            her.expect(step.failed() && "interrupted".equals(step.kind()), "scouted through a thunderstorm");
        } finally {
            world.setThunderGradient(thunder);
            world.setRainGradient(rain);
            scout.stop(her.body);
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 720, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void stepsOutOfShallowWaterToShelterInsteadOfCrossingTheValley(TestContext context) {
        for (int x = 2; x <= 22; x++) for (int z = 2; z <= 22; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            boolean pool = Math.max(Math.abs(x - 12), Math.abs(z - 12)) <= 3;
            context.setBlockState(new BlockPos(x, 4, z), pool ? Blocks.WATER : Blocks.GRASS_BLOCK);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 4, 12));
        var shelter = new DigIn(60);
        boolean[] covered = {false};
        context.runAtEveryTick(() -> {
            if (shelter.covered(her.body)) covered[0] = true;
        });
        context.waitAndRun(6, () -> {
            her.run(shelter, test -> {
                test.expect(!test.outcome.failed() && covered[0], "never reached shelter on the dry bank");
                test.expect(!her.body.isTouchingWater() && her.body.getAir() > 240, "returned to the water");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 650, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void checksAnotherOutcropWhenTheFirstIsInASinkhole(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 2));
        for (int x = 0; x < 25; x++) for (int z = 0; z < 25; z++) {
            int rim = Math.max(Math.abs(x - 20), Math.abs(z - 4));
            boolean rock = rim <= 2 || x <= 4 && z >= 21;
            context.setBlockState(new BlockPos(x, 1, z), rock ? Blocks.STONE : Blocks.TERRACOTTA);
            if (rim == 3) for (int y = 2; y <= 6; y++)
                context.setBlockState(new BlockPos(x, y, z), Blocks.TERRACOTTA);
        }
        her.run(new dev.deskpet.minecraft.life.skills.Explore(270, 24, false, false, false, true), test -> {
            test.expect(!test.outcome.failed() && her.body.getBlockPos().isWithinDistance(her.abs(2, 2, 22), 6),
                "gave up after one inaccessible quarry " + test.outcome);
            test.expect(test.count(Items.COBBLESTONE) == 0, "the walk granted stone");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 320, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void scoutFindsAWildFernOffCourseBeforeSheCanSeeItUpClose(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 12));
        var patch = new BlockPos(22, 2, 12);
        context.setBlockState(patch.down(), Blocks.GRASS_BLOCK);
        context.setBlockState(patch, Blocks.FERN);
        her.expect(!Forage.observe(her.body).get("seeds").getAsBoolean(), "patch already in range");
        her.run(new dev.deskpet.minecraft.life.skills.Explore(90, 64, false, false, true), test -> {
            test.expect(test.body.getBlockPos().isWithinDistance(context.getAbsolutePos(patch), 5)
                && Forage.observe(test.body).get("seeds").getAsBoolean(), "failed to reach the fern " + test.outcome);
            test.expect(test.count(Items.WHEAT_SEEDS) == 0 && context.getBlockState(patch).isOf(Blocks.FERN),
                "a scouting trip should not award seeds or break plants");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120, skyAccess = true)
    public void caveScreenIsReportedOnlyWhileItStillExists(TestContext context) {
        var low = new BlockPos(10, 2, 11);
        for (int x = 6; x <= 17; x++) for (int z = 7; z <= 15; z++)
            context.setBlockState(new BlockPos(x, 5, z), Blocks.STONE);
        var her = TestBody.spawn(context, low.add(4, 4, 0));
        var mob = context.spawnMob(EntityType.SKELETON, low);
        mob.setAiDisabled(true);
        java.util.function.BooleanSupplier screened = () -> LifeChannel.observe(context.getWorld().getServer(), her.body)
            .getAsJsonArray("threats").asList().stream().map(e -> e.getAsJsonObject())
            .anyMatch(t -> t.get("at").equals(Things.pos(mob.getBlockPos())) && t.has("terrainScreen"));
        try {
            her.expect(screened.getAsBoolean(), "missed the solid roof of a cave");
            for (int x = 9; x < 14; x++) context.setBlockState(new BlockPos(x, 5, 11), Blocks.AIR);
            her.expect(!screened.getAsBoolean(), "relied on a roof with an open gap");
        } finally {
            mob.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void requiresBothLayersOfNaturalRockAboveAnUndergroundPatrol(TestContext context) {
        var low = new BlockPos(12, 2, 12);
        var inside = low.up(7);
        var door = inside.north(2);
        for (var cell : BlockPos.iterate(low.add(-8, 3, -8), low.add(8, 4, 8)))
            context.setBlockState(cell.toImmutable(), Blocks.TERRACOTTA);
        for (var cell : BlockPos.iterate(inside.add(-2, -1, -2), inside.add(2, -1, 2)))
            context.setBlockState(cell.toImmutable(), Blocks.OAK_PLANKS);
        var state = Blocks.OAK_DOOR.getDefaultState().with(net.minecraft.block.DoorBlock.FACING, Direction.NORTH);
        context.setBlockState(door, state);
        context.setBlockState(door.up(), state.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        var her = TestBody.spawn(context, inside);
        var from = context.getAbsolutePos(inside);
        OwnerBlocks.builtHome(from.add(-2, -2, -2), from.add(2, 3, 2));
        var mob = context.spawnMob(EntityType.PILLAGER, low);
        mob.setAiDisabled(true);
        mob.setTarget(her.body);
        java.util.function.Supplier<com.google.gson.JsonObject> observe = () ->
            LifeChannel.observe(context.getWorld().getServer(), her.body)
                .getAsJsonArray("threats").asList().stream().map(e -> e.getAsJsonObject())
                .filter(t -> t.get("at").equals(Things.pos(mob.getBlockPos()))).findFirst().orElseThrow();
        var edge = low.add(-8, 4, 8);
        try {
            var reading = observe.get();
            her.expect(reading.has("rockLayers") && reading.has("terrainScreen") && reading.has("targeting")
                && Things.pos(context.getAbsolutePos(door)).equals(reading.get("screenedDoor")),
                "lost the patrol or missed the two natural layers below the hut " + reading);
            // The bed is one block behind the centre of the hut. A patrol
            // at the same spot must not move in front of the porch on wakeup.
            var bedside = from.south().toBottomCenterPos();
            her.body.refreshPositionAndAngles(bedside.x, bedside.y, bedside.z, 0, 0);
            her.expect(Things.pos(context.getAbsolutePos(door)).equals(observe.get().get("screenedDoor")),
                "lost the doorway after waking beside the bed");
            context.setBlockState(edge, Blocks.AIR);
            her.expect(!observe.get().has("rockLayers"), "missed the hole at the far corner");
            context.setBlockState(edge, Blocks.TERRACOTTA);
            OwnerBlocks.placed(context.getAbsolutePos(edge));
            her.expect(!observe.get().has("rockLayers"), "treated a player repair as bedrock");
            OwnerBlocks.removed(context.getAbsolutePos(edge));
            context.setBlockState(low.up(3), Blocks.WATER);
            her.expect(!observe.get().has("rockLayers"), "missed a wet lower layer");
        } finally {
            OwnerBlocks.removed(context.getAbsolutePos(edge));
            mob.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void groundHasToCoverTheStepsOutsideTheDoor(TestContext context) {
        var low = new BlockPos(6, 2, 12);
        var world = context.getWorld();
        var from = context.getAbsolutePos(low).toBottomCenterPos().add(0, 1.6, 0);
        var feet = context.getAbsolutePos(low.add(10, 7, 0));
        for (int z = -3; z <= 3; z++) for (int y = 0; y <= 8; y++)
            context.setBlockState(low.add(4, y, z), Blocks.OAK_PLANKS);
        if (Things.terrainScreen(world, from, feet)) throw context.createError("the hut itself gave clearance");
        for (int z = -3; z <= 3; z++) for (int y = 0; y <= 8; y++)
            context.setBlockState(low.add(4, y, z), Blocks.STONE);
        if (!Things.terrainScreen(world, from, feet)) throw context.createError("missed the ridge");
        for (int y = 0; y <= 8; y++) context.setBlockState(low.add(4, y, 1), Blocks.AIR);
        if (Things.terrainScreen(world, from, feet)) throw context.createError("missed an open sight line");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120, environment = "deskpet-gametest:garden_trip")
    public void recognizesContinuousMesaBelowTheProtectedFrontEdge(TestContext context) {
        var world = context.getWorld();
        var edge = new BlockPos(10, 10, 12);
        var low = context.getAbsolutePos(new BlockPos(8, 2, 12)).toBottomCenterPos().add(0, 1.74, 0);
        var feet = context.getAbsolutePos(edge.up(2));
        OwnerBlocks.builtHome(context.getAbsolutePos(new BlockPos(10, 10, 10)), context.getAbsolutePos(new BlockPos(14, 14, 14)));
        for (int x = 5; x <= 15; x++) for (int z = 7; z <= 17; z++)
            context.setBlockState(new BlockPos(x, 10, z), Blocks.ORANGE_TERRACOTTA);
        if (!Things.terrainScreen(world, low, feet)) throw context.createError("lost the terrace below her doorway");
        if (Things.terrainScreen(world, low, feet.down())) throw context.createError("counted the house floor");
        OwnerBlocks.placed(context.getAbsolutePos(edge));
        try {
            if (Things.terrainScreen(world, low, feet)) throw context.createError("counted player terraforming");
        } finally {
            OwnerBlocks.removed(context.getAbsolutePos(edge));
        }
        context.setBlockState(edge.west(), Blocks.AIR);
        if (Things.terrainScreen(world, low, feet)) throw context.createError("counted an isolated ledge");
        context.setBlockState(edge.west(), Blocks.ORANGE_TERRACOTTA);
        context.setBlockState(edge, Blocks.AIR);
        if (Things.terrainScreen(world, low, feet)) throw context.createError("missed a hole in the rock");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void distinguishesASealedRoomFromAHiddenPursuer(TestContext context) {
        // Same 7 x 5 x 4 cavity as the chamber below the mesa. A chest is not a wall.
        for (int x = 3; x <= 11; x++) for (int y = 1; y <= 6; y++) for (int z = 3; z <= 9; z++)
            if (x == 3 || x == 11 || z == 3 || z == 9 || y == 1 || y == 6)
                context.setBlockState(new BlockPos(x, y, z), y == 6 ? Blocks.TERRACOTTA : Blocks.COBBLESTONE);
        context.setBlockState(new BlockPos(7, 2, 4), Blocks.CHEST);
        var her = TestBody.spawn(context, new BlockPos(16, 5, 15));
        var captive = context.spawnMob(EntityType.ZOMBIE, new BlockPos(8, 2, 7));
        var outside = context.spawnMob(EntityType.ZOMBIE, new BlockPos(14, 5, 15));
        captive.setAiDisabled(true);
        outside.setAiDisabled(true);
        captive.setTarget(her.body);
        java.util.function.Supplier<com.google.gson.JsonObject> observe =
            () -> LifeChannel.observe(context.getWorld().getServer(), her.body);
        try {
            var state = observe.get();
            her.expect(state.getAsJsonArray("threats").size() == 1 && state.has("sealedBelow")
                && state.getAsJsonArray("sealedBelow").get(0).getAsJsonObject().get("targeting").getAsBoolean(),
                "a sealed dungeon trapped her or concealed an outside zombie");
            for (var gap : java.util.List.of(new BlockPos(7, 3, 3), new BlockPos(7, 6, 6), new BlockPos(11, 2, 7))) {
                context.setBlockState(gap, Blocks.AIR);
                her.expect(observe.get().getAsJsonArray("threats").size() == 2, "relied on stale cover at " + gap);
                context.setBlockState(gap, Blocks.COBBLESTONE);
            }
        } finally {
            captive.discard();
            outside.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void checksNaturalCoverBeyondTheActualDoor(TestContext context) {
        var feet = new BlockPos(12, 10, 12);
        var door = feet.east(2);
        var world = context.getWorld();
        var from = context.getAbsolutePos(feet.add(-2, -8, 0)).toBottomCenterPos().add(0, 1.6, 0);
        var here = context.getAbsolutePos(feet);
        var expected = context.getAbsolutePos(door);
        for (int x = -2; x <= 2; x++) for (int z = -2; z <= 2; z++)
            context.setBlockState(feet.add(x, -1, z), Blocks.OAK_PLANKS);
        var state = Blocks.OAK_DOOR.getDefaultState().with(net.minecraft.block.DoorBlock.FACING, net.minecraft.util.math.Direction.EAST);
        context.setBlockState(door, state);
        context.setBlockState(door.up(), state.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        dev.deskpet.minecraft.life.OwnerBlocks.builtHome(here.add(-2, -1, -2), here.add(2, 3, 2));
        if (Things.screenedDoor(world, from, here) != null) throw context.createError("a hut alone granted clearance");
        for (int x = -3; x <= 6; x++) for (int z = -3; z <= 3; z++)
            context.setBlockState(feet.add(x, -4, z), Blocks.TERRACOTTA);
        if (!expected.equals(Things.screenedDoor(world, from, here))) throw context.createError("lost the covered exit");
        context.setBlockState(door.up(), Blocks.AIR);
        if (Things.screenedDoor(world, from, here) != null) throw context.createError("missing door still verified");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 480, skyAccess = true, environment = "deskpet-gametest:day")
    public void renewsAGrassyPatchButNeverCreditsSeedsUntilCollected(TestContext context) {
        for (int x = 10; x <= 20; x++) for (int z = 6; z <= 16; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.GRASS_BLOCK);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 11)).give(new ItemStack(Items.BONE));
        var grass = her.abs(15, 1, 11);
        her.expect(Forage.observe(her.body).has("turf"), "missed grass block");
        var protectedCell = her.abs(21, 2, 11);
        OwnerBlocks.placed(protectedCell);
        var crafted = new Craft("minecraft:bone_meal", 3, true).start(her.body);
        var refused = new GrowGrass(grass).start(her.body);
        OwnerBlocks.removed(protectedCell);
        her.expect(crafted.progress() && refused.failed() && her.count(Items.BONE_MEAL) == 3, "disturbed a neighbour");
        var field = new BlockPos(15, 1, 16);
        context.setBlockState(field, Blocks.FARMLAND);
        her.expect(new GrowGrass(grass).start(her.body).failed(), "grew into a farm");
        context.setBlockState(field, Blocks.GRASS_BLOCK);
        her.run(new GrowGrass(grass), test -> {
            test.expect(test.outcome.progress() && test.outcome.facts().get("seedPlants").getAsBoolean(), "no grass plants");
            test.expect(test.count(Items.BONE_MEAL) == 2 && test.count(Items.WHEAT_SEEDS) == 0, "invented seeds or overspent");
            var seen = Forage.observe(test.body);
            test.expect(seen.get("seeds").getAsBoolean() && !seen.has("turf"), "did not switch to harvesting");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void aTwoCellPitIsRecheckedFromBothEnds(TestContext context) {
        var a = new BlockPos(12, 2, 12);
        var world = context.getWorld();
        var start = context.getAbsolutePos(a);
        for (int x = -1; x <= 2; x++) for (int z = -1; z <= 1; z++) {
            if (z == 0 && (x == 0 || x == 1)) continue;
            for (int y = 0; y < 3; y++) context.setBlockState(a.add(x, y, z), Blocks.STONE);
        }
        context.setBlockState(a.east(), Blocks.STONE);
        if (!Things.enclosedPit(world, start) || !Things.enclosedPit(world, start.east().up()))
            throw context.createError("the two cells are enclosed");
        context.setBlockState(a.east(2).up(2), Blocks.AIR);
        if (Things.enclosedPit(world, start)) throw context.createError("missed a walkable staircase");
        context.setBlockState(a.east(2).up(2), Blocks.OAK_SLAB);
        if (Things.enclosedPit(world, start)) throw context.createError("a slab is not proof of enclosure");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 340, skyAccess = true)
    public void picksOnlyRipeWildBerriesAndLeavesTheBushAlive(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(10, 2, 10));
        var bush = new BlockPos(15, 2, 10);
        var age = net.minecraft.block.SweetBerryBushBlock.AGE;
        var mature = Blocks.SWEET_BERRY_BUSH.getDefaultState().with(age, 3);
        for (int x : java.util.List.of(6, 9, 12, 15)) context.setBlockState(new BlockPos(x, 1, 10), Blocks.GRASS_BLOCK);
        context.setBlockState(new BlockPos(6, 2, 10), mature);
        context.setBlockState(new BlockPos(9, 2, 10), mature.with(age, 1));
        context.setBlockState(new BlockPos(12, 2, 10), Blocks.FERN);
        context.setBlockState(bush, mature);
        var protectedBush = her.abs(6, 2, 10);
        OwnerBlocks.placed(protectedBush);
        try {
            her.expect(new Forage(protectedBush).start(her.body).failed(), "picked a player's bush");
            her.expect(new Forage(her.abs(9, 2, 10)).start(her.body).failed(), "picked unripe fruit");
            var seen = Forage.observe(her.body);
            her.expect(seen.get("seeds").getAsBoolean() && Things.pos(her.abs(15, 2, 10)).equals(seen.get("berries")),
                "missed the wild berries or fern " + seen);
        } finally { OwnerBlocks.removed(protectedBush); }
        her.run(new Forage(her.abs(15, 2, 10)), test -> {
            var after = context.getBlockState(bush);
            test.expect(after.isOf(Blocks.SWEET_BERRY_BUSH) && after.get(age) < 3, "bush lost");
            test.expect(test.count(Items.SWEET_BERRIES) >= 2 && test.outcome.progress()
                && test.outcome.facts().get("berries").getAsInt() == test.count(Items.SWEET_BERRIES), "uncollected drops");
            test.expect(test.body.getHealth() == 20, "walked through thorns");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1800, skyAccess = true, environment = "deskpet-gametest:day")
    public void finishesABedFromSurfaceIronAndOneLivingSheep(TestContext context) {
        context.setBlockState(new BlockPos(10, 2, 12), Blocks.IRON_ORE);
        context.setBlockState(new BlockPos(10, 2, 13), Blocks.IRON_ORE);
        context.setBlockState(new BlockPos(8, 2, 10), Blocks.FURNACE);
        context.setBlockState(new BlockPos(9, 2, 10), Blocks.CRAFTING_TABLE);
        var sheep = context.spawnMob(EntityType.SHEEP, new BlockPos(14, 2, 11));
        sheep.setAiDisabled(true);
        sheep.setColor(net.minecraft.util.DyeColor.WHITE);
        var her = TestBody.spawn(context, new BlockPos(8, 2, 12))
            .give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.OAK_PLANKS, 8))
            .give(new ItemStack(Items.WHITE_WOOL, 2));
        her.run(TestBody.inOrder(
            new Mine(state -> state.isOf(Blocks.IRON_ORE), "iron_ore", 2, 12),
            new Smelt(her.abs(8, 2, 10), stack -> stack.isOf(Items.RAW_IRON), "minecraft:raw_iron", 2),
            new Craft("minecraft:shears", 1, true), new Shear(), new Craft("minecraft:white_bed", 1)
        ), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.WHITE_BED) == 1, "no bed");
            test.expect(sheep.isAlive() && sheep.isSheared() && test.count(Items.SHEARS) == 1, "sheep was not shorn");
            test.expect(test.count(Items.IRON_INGOT) == 0 && test.count(Items.RAW_IRON) == 0, "did not spend exactly two iron");
            sheep.discard();
        });
    }

    @GameTest(structure = ARENA, maxTicks = 700)
    public void shearsOnlyWildAdultsAndCountsPickedUpWool(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(8, 2, 8)).give(new ItemStack(Items.SHEARS));
        var named = context.spawnMob(EntityType.SHEEP, new BlockPos(10, 2, 8));
        named.setCustomName(Text.literal("Mallow"));
        var lamb = context.spawnMob(EntityType.SHEEP, new BlockPos(9, 2, 9));
        lamb.setBaby(true);
        var sheep = context.spawnMob(EntityType.SHEEP, new BlockPos(16, 2, 8));
        sheep.setAiDisabled(true);
        her.run(new Shear(), test -> {
            test.expect(test.outcome.progress() && sheep.isSheared() && sheep.isAlive(), "no living shorn sheep");
            test.expect(!named.isSheared() && !lamb.isSheared(), "touched a protected animal");
            int wool = test.body.hands.count(s -> s.isIn(net.minecraft.registry.tag.ItemTags.WOOL));
            test.expect(wool > 0 && wool == test.outcome.facts().get("wool").getAsInt(), "wool missing");
            test.expect(test.body.hands.count(s -> s.isOf(Items.SHEARS) && s.getDamage() == 1) == 1, "no vanilla wear");
            sheep.discard();
            named.discard();
            lamb.discard();
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void leavesPennedAndNamedAnimalsAlone(TestContext context) {
        // Looks no further than this arena: tests stand side by side, and a sheep in the next one is fair game.
        var her = TestBody.spawn(context, new BlockPos(8, 2, 8)).give(new ItemStack(Items.STONE_SWORD));
        var named = context.spawnMob(EntityType.SHEEP, new BlockPos(10, 2, 10));
        named.setCustomName(net.minecraft.text.Text.literal("Dolly"));
        var penned = context.spawnMob(EntityType.SHEEP, new BlockPos(16, 2, 16));
        BlockPos fence = context.getAbsolutePos(new BlockPos(17, 2, 16));
        context.setBlockState(new BlockPos(17, 2, 16), Blocks.OAK_FENCE);
        OwnerBlocks.placed(fence);
        her.run(new Hunt(type -> type == EntityType.SHEEP, 1, 12), test -> {
            OwnerBlocks.removed(fence);
            test.expect(test.outcome.failed(), "hunted something");
            test.expect(named.isAlive() && penned.isAlive(), "a protected sheep died");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900)
    public void goesInsideToUseAFurnaceBehindAWall(TestContext context) {
        // Her hut: the furnace just inside the wall she comes up to from outside. In reach through the wall is not
        // in reach: she walks round through the door to where she can see it.
        for (int x = 6; x <= 12; x++) for (int z = 6; z <= 12; z++) for (int y = 2; y <= 4; y++) {
            boolean wall = x == 6 || x == 12 || z == 6 || z == 12;
            context.setBlockState(new BlockPos(x, y, z), wall ? Blocks.OAK_PLANKS.getDefaultState() : Blocks.AIR.getDefaultState());
        }
        for (int x = 6; x <= 12; x++) for (int z = 6; z <= 12; z++) context.setBlockState(new BlockPos(x, 5, z), Blocks.OAK_PLANKS);
        var door = Blocks.OAK_DOOR.getDefaultState().with(net.minecraft.block.DoorBlock.FACING, net.minecraft.util.math.Direction.SOUTH);
        context.setBlockState(new BlockPos(9, 2, 12), door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.LOWER));
        context.setBlockState(new BlockPos(9, 3, 12), door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        context.setBlockState(new BlockPos(11, 2, 7), Blocks.FURNACE);
        var her = TestBody.spawn(context, new BlockPos(11, 2, 4)).give(new ItemStack(Items.BEEF, 2)).give(new ItemStack(Items.OAK_PLANKS, 4));
        her.run(new Smelt(her.abs(11, 2, 7), stack -> stack.isOf(Items.BEEF), "minecraft:beef", 2), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not cook");
            test.expect(test.count(Items.COOKED_BEEF) == 2, "cooked " + test.count(Items.COOKED_BEEF));
        });
    }

    @GameTest(structure = YARD, maxTicks = 840)
    public void returnsForTheFurnaceBatchSheLeftWhenFleeing(TestContext context) {
        var pos = new BlockPos(8, 2, 8);
        context.setBlockState(pos, Blocks.FURNACE);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8)).give(new ItemStack(Items.RAW_IRON, 2)).give(new ItemStack(Items.COAL));
        var at = her.abs(8, 2, 8);
        context.waitAndRun(5, () -> {
            var work = new Smelt(at, stack -> stack.isOf(Items.RAW_IRON), "minecraft:raw_iron", 2);
            her.expect(work.start(her.body).running() && her.count(Items.RAW_IRON) == 0, "not loaded");
            work.stop(her.body);
            her.expect(dev.deskpet.minecraft.life.FurnaceWork.pending(her.body).left() == 2, "missing receipt");
        });
        context.waitAndRun(240, () -> her.run(new Smelt(at), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.IRON_INGOT) == 2, "lost a batch");
            test.expect(dev.deskpet.minecraft.life.FurnaceWork.pending(test.body) == null, "claim remained");
            test.expect(new Smelt(at).start(test.body).failed(), "collected twice");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 500)
    public void mismatchedOutputIsNotClaimedByAResumedCook(TestContext context) {
        var pos = new BlockPos(8, 2, 8);
        context.setBlockState(pos, Blocks.FURNACE);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8)).give(new ItemStack(Items.RAW_IRON)).give(new ItemStack(Items.COAL));
        var at = her.abs(8, 2, 8);
        context.waitAndRun(5, () -> {
            var work = new Smelt(at, stack -> stack.isOf(Items.RAW_IRON), "minecraft:raw_iron", 1);
            her.expect(work.start(her.body).running() && her.count(Items.RAW_IRON) == 0, "not loaded");
            work.stop(her.body);
        });
        context.waitAndRun(240, () -> {
            var furnace = context.getBlockEntity(pos, net.minecraft.block.entity.FurnaceBlockEntity.class);
            furnace.setStack(2, new ItemStack(Items.COOKED_MUTTON));
            her.run(new Smelt(at), test -> {
                test.expect(test.outcome.failed() && "furnace_changed".equals(test.outcome.reason()), "claimed a changed output");
                test.expect(test.count(Items.COOKED_MUTTON) == 0 && furnace.getStack(2).isOf(Items.COOKED_MUTTON), "took food");
                test.expect(dev.deskpet.minecraft.life.FurnaceWork.pending(test.body) == null, "stale claim");
            });
        });
    }

    @GameTest(structure = YARD, maxTicks = 500)
    public void charcoalCannotDisplaceTheOwnersFood(TestContext context) {
        var pos = new BlockPos(8, 2, 8);
        context.setBlockState(pos, Blocks.FURNACE);
        var furnace = context.getBlockEntity(pos, net.minecraft.block.entity.FurnaceBlockEntity.class);
        furnace.setStack(0, new ItemStack(Items.MUTTON, 5));
        furnace.setStack(2, new ItemStack(Items.COOKED_MUTTON, 7));
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8)).give(new ItemStack(Items.OAK_LOG)).give(new ItemStack(Items.OAK_PLANKS, 4));
        her.run(new Smelt(her.abs(8, 2, 8), stack -> stack.isOf(Items.OAK_LOG), "minecraft:oak_log", 1), test -> {
            test.expect(test.outcome.failed() && "furnace_busy".equals(test.outcome.reason()), "did not refuse occupied furnace");
            test.expect(test.count(Items.OAK_LOG) == 1 && test.count(Items.OAK_PLANKS) == 4, "lost materials");
            test.expect(furnace.getStack(0).isOf(Items.MUTTON) && furnace.getStack(0).getCount() == 5
                && furnace.getStack(1).isEmpty() && furnace.getStack(2).isOf(Items.COOKED_MUTTON)
                && furnace.getStack(2).getCount() == 7, "disturbed food");
        });
    }

    @GameTest(structure = YARD, maxTicks = 800, environment = "deskpet-gametest:day")
    public void waitsForAnEmptyFurnaceToCoolBeforeTheNextBatch(TestContext context) {
        var pos = new BlockPos(8, 2, 8);
        context.setBlockState(pos, Blocks.FURNACE);
        var furnace = context.getBlockEntity(pos, net.minecraft.block.entity.FurnaceBlockEntity.class);
        furnace.setStack(0, new ItemStack(Items.OAK_LOG));
        furnace.setStack(1, new ItemStack(Items.OAK_PLANKS));
        context.waitAndRun(220, () -> {
            if (!furnace.getStack(2).isOf(Items.CHARCOAL) || !context.getBlockState(pos).get(net.minecraft.state.property.Properties.LIT))
                throw context.createError("no residual heat");
            furnace.removeStack(2);
            var her = TestBody.spawn(context, new BlockPos(6, 2, 8))
                .give(new ItemStack(Items.OAK_LOG)).give(new ItemStack(Items.OAK_PLANKS, 2));
            her.run(new Smelt(her.abs(8, 2, 8), stack -> stack.isOf(Items.OAK_LOG), "minecraft:oak_log", 1), test -> {
                test.expect(test.outcome.progress() && test.count(Items.CHARCOAL) == 1, "stalled on previous heat");
                test.expect(test.count(Items.OAK_PLANKS) == 1 && furnace.isEmpty(), "unexpected fuel usage");
            });
        });
    }

    @GameTest(structure = YARD, maxTicks = 700, environment = "deskpet-gametest:day")
    public void doesNotStrandRawIronWithMixedWoodFuel(TestContext context) {
        var pos = new BlockPos(8, 2, 8);
        context.setBlockState(pos, Blocks.FURNACE);
        var furnace = context.getBlockEntity(pos, net.minecraft.block.entity.FurnaceBlockEntity.class);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8)).give(new ItemStack(Items.RAW_IRON, 3))
            .give(new ItemStack(Items.OAK_PLANKS)).give(new ItemStack(Items.BIRCH_PLANKS));
        her.run(new Smelt(her.abs(8, 2, 8), stack -> stack.isOf(Items.RAW_IRON), "minecraft:raw_iron", 3), test -> {
            test.expect(test.count(Items.IRON_INGOT) == 1 && test.count(Items.RAW_IRON) == 2 && furnace.isEmpty(),
                "the fuel slot cannot hold two different types of wood");
        });
    }

    @GameTest(structure = YARD, maxTicks = 500)
    public void makesCharcoalUsingAPlank(TestContext context) {
        context.setBlockState(new BlockPos(8, 2, 8), Blocks.FURNACE);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8)).give(new ItemStack(Items.OAK_LOG)).give(new ItemStack(Items.OAK_PLANKS, 4));
        her.run(new Smelt(her.abs(8, 2, 8), stack -> stack.isOf(Items.OAK_LOG), "minecraft:oak_log", 1), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.CHARCOAL) == 1, "did not make charcoal");
            test.expect(test.count(Items.OAK_LOG) == 0 && test.count(Items.OAK_PLANKS) == 3, "used the wrong amount of fuel");
        });
    }

    @GameTest(structure = YARD, maxTicks = 900)
    public void cooksBeefInAFurnace(TestContext context) {
        context.setBlockState(new BlockPos(8, 2, 8), Blocks.FURNACE);
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3)).give(new ItemStack(Items.BEEF, 3)).give(new ItemStack(Items.OAK_PLANKS, 4));
        her.run(new Smelt(her.abs(8, 2, 8), stack -> stack.isOf(Items.BEEF), "minecraft:beef", 3), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not cook");
            test.expect(test.count(Items.COOKED_BEEF) == 3, "cooked " + test.count(Items.COOKED_BEEF));
            test.expect(test.count(Items.OAK_PLANKS) == 2, "used " + (4 - test.count(Items.OAK_PLANKS)) + " planks of fuel");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 600, environment = "deskpet-gametest:day")
    public void getsBelowTheLidEvenWhenStartingAcrossTwoBlocks(TestContext context) {
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++)
            for (int y = 1; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12)).give(new ItemStack(Items.DIRT, 2));
        var top = her.abs(12, 5, 12);
        her.body.refreshPositionAndAngles(top.getX() + 0.08, top.getY(), top.getZ() + 0.92, 0, 0);
        var shelter = new DigIn(60);
        context.waitAndRun(8, () -> {
            var result = new Outcome[]{shelter.start(her.body)};
            var sheltered = new int[]{0};
            context.addInstantFinalTask(() -> {
                if (result[0].running()) {
                    result[0] = shelter.tick(her.body);
                    if (shelter.covered(her.body) && her.body.getBlockPos().equals(top.down(3))) sheltered[0]++;
                    if (result[0].running()) throw context.createError("waiting, true covered ticks " + sheltered[0]);
                }
                her.expect(sheltered[0] >= 60, "waited on the rim instead of below cover " + sheltered[0] + " " + result[0]);
                her.expect(!result[0].failed() && her.body.getBlockY() >= top.getY(), "could not climb out " + result[0]);
                HerPresence.leave(her.body);
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 600, environment = "deskpet-gametest:day")
    public void stopsWaitingWhenTheShelterLosesItsLid(TestContext context) {
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++)
            for (int y = 1; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12));
        var shelter = new DigIn(60);
        context.waitAndRun(8, () -> {
            var result = new Outcome[]{shelter.start(her.body)};
            context.addInstantFinalTask(() -> {
                if (!shelter.covered(her.body)) {
                    if (result[0].running()) result[0] = shelter.tick(her.body);
                    throw context.createError("waiting for a sealed shelter " + result[0]);
                }
                context.setBlockState(new BlockPos(12, 4, 12), Blocks.AIR);
                var lost = shelter.tick(her.body);
                her.expect(lost.failed() && "lost_cover".equals(lost.reason()), "waited in the open " + lost);
                HerPresence.leave(her.body);
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 600, environment = "deskpet-gametest:day")
    public void digsInForTheNightAndClimbsOutInTheMorning(TestContext context) {
        // The arena has two layers of ground: raise a mound so there is depth to dig.
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.GRASS_BLOCK);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12));
        var skill = new DigIn(60);
        final Outcome[] now = {null};
        final boolean[] covered = {false};
        context.waitAndRun(10, () -> {
            now[0] = skill.start(her.body);
            context.addInstantFinalTask(() -> {
                if (now[0].running()) now[0] = skill.tick(her.body);
                if (!covered[0] && !context.getBlockState(new BlockPos(12, 4, 12)).isAir()
                    && her.body.getBlockY() <= context.getAbsolutePos(new BlockPos(12, 2, 12)).getY()) covered[0] = true;
                if (!covered[0] && now[0].running() && context.getBlockState(new BlockPos(12, 4, 12)).isAir()
                    && her.body.getBlockY() <= context.getAbsolutePos(new BlockPos(12, 2, 12)).getY() && her.body.isOnGround()) { /* still covering */ }
                if (now[0].running()) throw context.createError("still running, covered " + covered[0]);
                if (now[0].failed()) throw context.createError("failed: " + now[0].toJson());
                if (!covered[0]) throw context.createError("never covered the hole");
                if (her.body.getBlockY() < context.getAbsolutePos(new BlockPos(12, 5, 12)).getY()) throw context.createError("still below ground at " + her.body.getBlockPos());
                dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true)
    public void digsAStaircaseOutOfASealedCave(TestContext context) {
        // Fill the arena with stone up to y=8 and hollow out a small sealed room at the bottom.
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) for (int y = 1; y <= 8; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        for (int x = 11; x <= 13; x++) for (int z = 11; z <= 13; z++) for (int y = 2; y <= 3; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_PICKAXE));
        context.waitAndRun(5, () -> her.run(new DigOut(her.abs(12, 9, 20)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "still underground");
            test.expect(context.getWorld().isSkyVisible(test.body.getBlockPos().up()), "no sky at " + test.body.getBlockPos());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void tunnelsAwayFromWaterOverHerShaftBeforeClimbing(TestContext context) {
        shaftUnderLake(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void leavesSandSupportingLakeIntactWhenClimbing(TestContext context) {
        shaftUnderLake(context, true);
    }

    private void shaftUnderLake(TestContext context, boolean sand) {
        // Acceptance 1, seeds 101 and 7: a shaft she mined under a lake shore, water right over her head, so every stair
        // up would open into it. She tunnels along away from it first, then climbs.
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) for (int y = 1; y <= 8; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        for (int y = 2; y <= 3; y++) context.setBlockState(new BlockPos(12, y, 12), Blocks.AIR);
        int waterY = sand ? 8 : 5;
        for (int y = 5; y < waterY; y++) context.setBlockState(new BlockPos(12, y, 12), Blocks.SAND);
        context.setBlockState(new BlockPos(12, waterY, 12), Blocks.WATER);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_PICKAXE));
        context.waitAndRun(5, () -> her.run(new DigOut(null), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "still in the shaft: " + test.outcome.toJson());
            test.expect(context.getWorld().isSkyVisible(test.body.getBlockPos().up()), "no sky at " + test.body.getBlockPos());
            test.expect(context.getBlockState(new BlockPos(12, waterY, 12)).isOf(Blocks.WATER)
                && context.getBlockState(new BlockPos(12, 4, 12)).isOf(Blocks.STONE), "dug into the water");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true)
    public void digsUpThroughTheGroundUnderHerOwnHut(TestContext context) {
        // The same sealed cave, but every way up runs through the ground her hut stands on (seed 33, r15: she stayed
        // buried under her doorstep for two days because her home was off limits even to get out).
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) for (int y = 1; y <= 8; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        for (int x = 11; x <= 13; x++) for (int z = 11; z <= 13; z++) for (int y = 2; y <= 3; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_PICKAXE));
        OwnerBlocks.builtHome(her.abs(4, 5, 4), her.abs(20, 8, 20));
        context.waitAndRun(5, () -> her.run(new DigOut(her.abs(12, 9, 20)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "still underground: " + test.outcome);
            test.expect(context.getWorld().isSkyVisible(test.body.getBlockPos().up()), "no sky at " + test.body.getBlockPos());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true)
    public void climbsOutOfAFloodedHoleOnBlocks(TestContext context) {
        // A hole three deep in rock she cannot dig, water in the bottom two: no shore, nothing to dig. Seed 7, r16:
        // her mining let the sea into a hole on the beach and she stayed in it for two days. She pillars up.
        for (int x = 8; x <= 16; x++) for (int z = 8; z <= 16; z++) for (int y = 1; y <= 4; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.OBSIDIAN);
        for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(12, y, 12), Blocks.AIR);
        for (int y = 2; y <= 3; y++) context.setBlockState(new BlockPos(12, y, 12), Blocks.WATER);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.WHITE_WOOL, 3))
            .give(new ItemStack(Items.COBBLESTONE, 6)).give(new ItemStack(Items.SAND, 6));
        context.waitAndRun(10, () -> {
            if (DigOut.free(her.body)) throw context.createError("thinks she can walk out of the hole");
            her.run(new DigOut(null), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK, "still in the hole: " + test.outcome);
                // Out means one easy step from the top, as for a pit.
                test.expect(test.body.getBlockY() >= her.abs(12, 4, 12).getY() && DigOut.free(test.body), "still in the hole at " + test.body.getBlockPos());
                test.expect(test.count(Items.WHITE_WOOL) == 3, "used bed wool when she had stone");
                test.expect(test.count(Items.COBBLESTONE) < 6, "did not climb on stone");
                test.expect(test.count(Items.SAND) == 6, "climbed on sand, which falls");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true)
    public void climbsOutOfAnOpenPitSheFellInto(TestContext context) {
        // A raised field with a one-block pit three deep: open to the sky, but no way to jump out.
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.GRASS_BLOCK);
        }
        for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(12, y, 12), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        context.waitAndRun(5, () -> {
            if (DigOut.free(her.body)) throw context.createError("thinks she can walk out of the pit");
            her.run(new DigOut(null), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.progress(), "did not climb out");
                // Out means one easy step from the field: the top stair of her staircase will do.
                test.expect(test.body.getBlockY() >= her.abs(12, 4, 12).getY(), "still in the pit at " + test.body.getBlockPos());
                test.expect(DigOut.free(test.body), "out but not free");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 2000, skyAccess = true)
    public void knowsAWideJungleCanopyIsNoWayOut(TestContext context) {
        // Blind9 1191325721, day 3: up on a jungle canopy 20 blocks over the ground, wide enough to walk about on, so
        // she counted herself free; every walk failed until a phantom knocked her off at night.
        var leaves = Blocks.JUNGLE_LEAVES.getDefaultState().with(net.minecraft.block.LeavesBlock.DISTANCE, 1);
        for (int x = 6; x <= 16; x++) for (int z = 6; z <= 16; z++) context.setBlockState(new BlockPos(x, 12, z), leaves);
        for (int[] trunk : new int[][]{{8, 8}, {14, 14}, {8, 14}, {14, 8}})
            for (int y = 2; y <= 12; y++) context.setBlockState(new BlockPos(trunk[0], y, trunk[1]), Blocks.JUNGLE_LOG);
        var her = TestBody.spawn(context, new BlockPos(6, 13, 6));
        context.waitAndRun(5, () -> {
            if (DigOut.free(her.body)) throw context.createError("thinks she can walk off the canopy");
            her.run(new DigOut(null), test -> {
                test.expect(test.outcome.progress() && DigOut.free(test.body), "stuck on canopy");
                test.expect(test.body.getBlockY() <= her.abs(6, 4, 6).getY(), "still on the tree at " + test.body.getBlockPos());
                test.expect(test.body.getHealth() == 20, "fell through leaves");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1500, skyAccess = true)
    public void descendsASnowySpruceFromASingleLayerOfLeaves(TestContext context) {
        // Respawn 753289885. The only safe way down is a trunk two across and one over.
        var leaves = Blocks.SPRUCE_LEAVES.getDefaultState().with(net.minecraft.block.LeavesBlock.DISTANCE, 1);
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 13; z++) {
            context.setBlockState(new BlockPos(x, 9, z), leaves);
            context.setBlockState(new BlockPos(x, 10, z), Blocks.SNOW);
        }
        for (int y = 2; y <= 11; y++) context.setBlockState(new BlockPos(12, y, 11), Blocks.SPRUCE_LOG);
        context.setBlockState(new BlockPos(11, 10, 11), leaves);
        context.setBlockState(new BlockPos(12, 12, 11), leaves);
        var her = TestBody.spawn(context, new BlockPos(10, 10, 12));
        context.waitAndRun(5, () -> her.run(new DigOut(null), test -> {
            test.expect(test.outcome.progress() && DigOut.free(test.body), "stuck on canopy");
            test.expect(test.body.getBlockY() <= her.abs(12, 4, 12).getY(), "still on the tree");
            test.expect(test.body.getHealth() == 20, "fell through leaves");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true)
    public void returnsUpARidgeWithoutDiggingDownToTheValley(TestContext context) {
        // 1553755893: the foot of the cliff was 47 blocks lower, but the door was two blocks higher.
        for (int x = 3; x <= 21; x++) for (int z = 7; z <= 22; z++) for (int y = 2; y <= 9; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        for (int y = 2; y <= 6; y++) context.setBlockState(new BlockPos(12, y, 6), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(12, 7, 6));
        context.waitAndRun(5, () -> her.run(TestBody.inOrder(new DigOut(her.abs(12, 9, 19), true, true),
            new GoTo(her.abs(12, 10, 19), 0)), test -> {
            test.expect(context.getBlockState(new BlockPos(12, 6, 6)).isOf(Blocks.DIRT), "dug down to the valley");
            test.expect(test.outcome.status() == Outcome.Status.OK && test.body.getBlockY() >= test.abs(12, 10, 9).getY(),
                "could not climb the ridge " + test.outcome);
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true)
    public void slipsOutFromUnderAnEarthenFloorWithoutOpeningIt(TestContext context) {
        for (int x = 3; x <= 21; x++) for (int z = 3; z <= 21; z++) for (int y = 2; y <= 6; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        for (int y = 4; y <= 5; y++) context.setBlockState(new BlockPos(12, y, 12), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 4, 12));
        OwnerBlocks.builtHome(her.abs(10, 5, 10), her.abs(14, 9, 16));
        context.waitAndRun(5, () -> her.run(TestBody.inOrder(new DigOut(her.abs(12, 6, 14), true, true),
            new GoTo(her.abs(12, 7, 12), 0)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.body.getBlockY() >= test.abs(12, 7, 12).getY(),
                "still in the foundation " + test.outcome);
            for (int x = 10; x <= 14; x++) for (int z = 10; z <= 16; z++)
                test.expect(context.getBlockState(new BlockPos(x, 6, z)).isOf(Blocks.DIRT), "broke the hut floor");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true)
    public void digsDownOffASpire(TestContext context) {
        // A column of earth seven high with sheer sides, her on top with nothing to build with (seed 20261209, r23:
        // put down on a spire, she dug and pillared further up for three days). The way out is down.
        for (int x = 11; x <= 13; x++) for (int z = 11; z <= 13; z++) for (int y = 1; y <= 7; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(12, 8, 12));
        context.waitAndRun(5, () -> {
            if (DigOut.free(her.body)) throw context.createError("thinks she can walk off the spire");
            her.run(new DigOut(null), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.progress(), "did not get down");
                // The arena floor is grass at y=1: down means a safe step (two blocks) above it, where she walks off.
                test.expect(test.body.getBlockY() <= her.abs(12, 4, 12).getY(), "still up at " + test.body.getBlockPos());
                test.expect(DigOut.free(test.body), "down but not free");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120, skyAccess = true)
    public void openSearchBudgetIsNotAConfirmedWayBackHome(TestContext context) {
        var start = context.getAbsolutePos(new BlockPos(12, 2, 12));
        if (dev.deskpet.minecraft.life.Navigator.reachesKnown(context.getWorld(), start, start.east(40), 2, 20))
            throw context.createError("budget exhausted is not a route");
        if (!dev.deskpet.minecraft.life.Navigator.reachesKnown(context.getWorld(), start, start.east(3), 1, 200))
            throw context.createError("missed a real walk");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void leavesARoofedCaveOnALongJourneyHome(TestContext context) {
        // A broad floor with a patch of daylight behind her fooled free() on the way back from pasture.
        for (int x = 1; x <= 22; x++) for (int z = 10; z <= 22; z++) {
            for (int y = z < 14 ? 4 : 2; y <= 7; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_SHOVEL));
        var home = her.abs(12, 2, 12).south(220).up(40);
        context.waitAndRun(5, () -> {
            if (!DigOut.free(her.body)) throw context.createError("fixture needs a walkable cave");
            her.run(new DigOut(home, true, true), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.progress(), "stayed in the cave");
                test.expect(test.body.getWorld().isSkyVisible(test.body.getBlockPos().up()), "stopped below ground");
                test.expect(test.body.getBlockPos().getSquaredDistance(her.abs(12, 2, 12)) < 144, "tunnelled toward an unloaded home");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void tunnelsHomeOutOfADellSheCanWalkAboutIn(TestContext context) {
        // Seed 33, r26: a dell under cliffs 40 blocks from her hut, big enough to walk about in (so not "trapped"), no
        // way out on foot; three days in it, her bed out of reach. Here: rock five high all over, a dell cut out of it
        // wide enough to count as open ground, her home up on the rock.
        for (int x = 0; x <= 23; x++) for (int z = 0; z <= 23; z++) for (int y = 2; y <= 6; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        for (int x = 1; x <= 22; x++) for (int z = 1; z <= 13; z++) for (int y = 2; y <= 6; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 6)).give(new ItemStack(Items.STONE_PICKAXE));
        var home = her.abs(12, 7, 19);
        context.waitAndRun(5, () -> {
            if (!DigOut.free(her.body)) throw context.createError("the dell should count as open ground");
            if (dev.deskpet.minecraft.life.Navigator.reaches(context.getWorld(), her.body.getBlockPos(), home, 6, 4000))
                throw context.createError("thinks she can walk home from the dell");
            her.run(new DigOut(home, true), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.progress(), "did not get out");
                test.expect(dev.deskpet.minecraft.life.Navigator.reaches(context.getWorld(), test.body.getBlockPos(), home, 6, 4000),
                    "still cut off from home at " + test.body.getBlockPos());
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 700, environment = "deskpet-gametest:day")
    public void digsInBesideAStoneSheCannotDig(TestContext context) {
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.GRASS_BLOCK);
        }
        context.setBlockState(new BlockPos(12, 4, 12), Blocks.OBSIDIAN);
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12));
        context.waitAndRun(10, () -> her.run(new DigIn(40), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not dig in nearby");
            test.expect(context.getBlockState(new BlockPos(12, 4, 12)).isOf(Blocks.OBSIDIAN), "dug the obsidian");
            test.expect(test.body.getBlockY() >= her.abs(12, 5, 12).getY() - 1, "still down the hole at " + test.body.getBlockPos());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 20, environment = "deskpet-gametest:day")
    public void countsAHomeCloseByButOutOfWalkingReachAsCutOff(TestContext context) {
        // Acceptance 4, 33-1: her hut 9 blocks off and 14 up a cliff; the search ran out of cells in the valley,
        // which counted as "open country, she can walk there", so she never dug up to it and died below it at dusk.
        for (int y = 2; y <= 10; y++) context.setBlockState(new BlockPos(20, y, 20), Blocks.STONE);
        var world = context.getWorld();
        BlockPos feet = context.getAbsolutePos(new BlockPos(6, 2, 6));
        int budget = 100; // the arena floor alone is more than this
        context.waitAndRun(1, () -> {
            if (dev.deskpet.minecraft.life.Navigator.reaches(world, feet, context.getAbsolutePos(new BlockPos(20, 11, 20)), 2, budget))
                throw context.createError("counts the top of the pillar as walkable");
            if (!dev.deskpet.minecraft.life.Navigator.reaches(world, feet, context.getAbsolutePos(new BlockPos(9, 2, 9)), 2, budget))
                throw context.createError("counts open ground nearby as out of reach");
            context.complete();
        });
    }

    @GameTest(structure = ARENA, maxTicks = 700, environment = "deskpet-gametest:day")
    public void digsInWhenAskedWhileStillInTheAir(TestContext context) {
        // Seed 20261209, accept-2: asked to dig in the moment an explore was cut off at dusk, she was mid-step,
        // failed "not on ground" twice, and stood outside all night until skeletons and creepers killed her.
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.GRASS_BLOCK);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 7, 12));
        context.waitAndRun(1, () -> {
            if (her.body.isOnGround()) throw context.createError("test setup: she should still be falling");
            her.run(new DigIn(40), test -> test.expect(test.outcome.status() == Outcome.Status.OK, "did not dig in: " + test.outcome.reason()));
        });
    }

    @GameTest(structure = ARENA, maxTicks = 200, environment = "deskpet-gametest:day")
    public void neverProvokesAnEndermanByLookingAtIt(TestContext context) {
        // Seed 20261209, r25: her head turned toward an enderman as she climbed out of her hole at dawn, and it killed
        // her in three seconds. Looking straight at one for three seconds, it stays calm.
        var her = TestBody.spawn(context, new BlockPos(12, 2, 8));
        var enderman = context.spawnMob(EntityType.ENDERMAN, new BlockPos(12, 2, 13));
        for (int tick = 1; tick <= 60; tick++)
            context.waitAndRun(tick, () -> her.body.lookAt(net.minecraft.command.argument.EntityAnchorArgumentType.EntityAnchor.EYES, enderman.getEyePos()));
        context.waitAndRun(80, () -> {
            boolean calm = !enderman.isAngry() && enderman.getTarget() != her.body;
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            enderman.discard();
            if (!calm) throw context.createError("the enderman she looked at came for her");
            context.complete();
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900, environment = "deskpet-gametest:day")
    public void hidesInTheGroundByDayUntilHealed(TestContext context) {
        // Badly hurt by day (seed 33, r24: at under one heart she went back to work and a skeleton's next arrow
        // killed her, twice): wall herself in and come out once her health is back.
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.GRASS_BLOCK);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12));
        her.body.setHealth(4);
        context.waitAndRun(10, () -> her.run(new DigIn(0, 10), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not hide and come out");
            // Healing eats into her stomach: once it drops below 18 her health stops coming back and she comes out
            // (to eat). By then she is well clear of badly hurt.
            test.expect(test.body.getHealth() > 8, "came out at " + test.body.getHealth() + " health");
            test.expect(test.body.getBlockY() >= her.abs(12, 5, 12).getY() - 1, "still in the hole at " + test.body.getBlockPos());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 550, environment = "deskpet-gametest:day")
    public void waitsUnderAnIntactLidUntilTheExitIsClear(TestContext context) {
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++)
            for (int y = 1; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12));
        var mob = context.spawnMob(EntityType.ZOMBIE, new BlockPos(15, 5, 12));
        mob.setAiDisabled(true);
        context.setBlockState(new BlockPos(15, 7, 12), Blocks.STONE);
        var shelter = new DigIn();
        int[] hidden = { 0 };
        boolean[] opening = { false, false };
        context.runAtEveryTick(() -> {
            if (shelter.covered(her.body) && ++hidden[0] == 60) mob.discard();
            if (shelter.covered(her.body) && Things.enclosedPit(her.body.getWorld(), her.body.navigator.feet())) opening[0] = true;
            if (!shelter.covered(her.body) && shelter.exiting(her.body)) opening[1] = true;
        });
        context.waitAndRun(5, () -> her.run(shelter, test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && hidden[0] >= 60, "left before exit was clear");
            test.expect(!shelter.covered(test.body), "still marked as covered outside");
            test.expect(opening[0] && opening[1] && !shelter.exiting(test.body), "pit, exit and open ground were confused");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 950, skyAccess = true, environment = "deskpet-gametest:day")
    public void escapesAMangrovePocketWithoutDiggingTheFloorOutFromUnderHerself(TestContext context) {
        for (int x = 2; x <= 21; x++) for (int z = 2; z <= 21; z++)
            for (int y = 1; y <= 7; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.MUD);
        for (int x = 11; x <= 13; x++) for (int y = 4; y <= 5; y++)
            context.setBlockState(new BlockPos(x, y, 12), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 4, 12));
        var landing = her.abs(19, 8, 12);
        var escape = new DigOut(landing);
        context.waitAndRun(10, () -> her.run(new dev.deskpet.minecraft.life.Skill() {
            private boolean walking;
            public String name() { return "walk_out_on_mud"; }
            public Outcome start(HerBody body) { return escape.start(body); }
            public Outcome tick(HerBody body) {
                if (walking) return body.navigator.tick();
                Outcome step = escape.tick(body);
                if (step.running() || step.failed()) return step;
                escape.stop(body);
                walking = true;
                return body.navigator.start(landing, 0);
            }
        }, test -> {
            test.expect(!test.outcome.failed() && test.body.navigator.feet().equals(landing),
                "did not reach the open surface at " + landing + " from " + test.body.getPos());
            test.expect(context.getBlockState(new BlockPos(12, 3, 12)).isOf(Blocks.MUD), "dug her footing");
            var observed = LifeChannel.observe(test.body.getWorld().getServer(), test.body);
            test.expect(observed.getAsJsonArray("at").equals(Things.pos(landing)), "navigation disagrees with the observed floor");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 500, environment = "deskpet-gametest:day")
    public void digsInThroughADeadBushAtHerFeet(TestContext context) {
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++) for (int y = 1; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12));
        context.setBlockState(new BlockPos(12, 5, 12), Blocks.DEAD_BUSH);
        context.waitAndRun(10, () -> her.run(new DigIn(0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "could not dig in under a dead bush");
            test.expect(!context.getBlockState(new BlockPos(12, 5, 12)).isOf(Blocks.DEAD_BUSH), "the dead bush is still there");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 500, environment = "deskpet-gametest:day")
    public void digsInThroughSnowOnTheGround(TestContext context) {
        // A snowy plain: one layer of snow on the grass. The snow hides the grass from her eyes and takes a few hits,
        // so she digs it first (seed 20261209, r15: could not dig in, and spent the night outside).
        for (int x = 7; x <= 17; x++) for (int z = 7; z <= 17; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.GRASS_BLOCK.getDefaultState().with(net.minecraft.block.SnowyBlock.SNOWY, true));
            context.setBlockState(new BlockPos(x, 5, z), Blocks.SNOW);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12));
        context.waitAndRun(10, () -> her.run(new DigIn(0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "could not dig in under snow: " + test.outcome);
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void reachesAirBeneathIceWithoutBreakingIt(TestContext context) {
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) {
            boolean rim = x == 4 || x == 20 || z == 4 || z == 20;
            for (int y = 1; y <= 6; y++)
                context.setBlockState(new BlockPos(x, y, z), y == 1 || rim ? Blocks.STONE
                    : y == 6 && (x != 16 || z != 12) ? Blocks.ICE : Blocks.WATER);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 3, 12));
        context.waitAndRun(16, () -> {
            her.expect(her.body.isSubmergedInWater(), "not under the ice");
            her.run(new DigOut(null), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK, "did not find the breathing hole");
                test.expect(!test.body.isTouchingWater() && test.body.getHealth() >= 20, "still submerged or hurt");
                for (int x = 12; x <= 15; x++)
                    test.expect(context.getBlockState(new BlockPos(x, 6, 12)).isOf(Blocks.ICE), "broke the ice");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void swimsAshoreFromDeepWater(TestContext context) {
        for (int x = 3; x <= 13; x++) for (int z = 3; z <= 13; z++) {
            boolean rim = x == 3 || x == 13 || z == 3 || z == 13;
            context.setBlockState(new BlockPos(x, 1, z), Blocks.STONE);
            for (int y = 2; y <= 5; y++) context.setBlockState(new BlockPos(x, y, z), rim ? Blocks.STONE.getDefaultState() : Blocks.WATER.getDefaultState());
        }
        var her = TestBody.spawn(context, new BlockPos(8, 3, 8));
        context.waitAndRun(5, () -> her.run(new DigOut(null), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not get out of the water");
            test.expect(!test.body.isTouchingWater(), "still in the water at " + test.body.getBlockPos());
        }));
    }

    // A waterfall enters the side of a two-high tunnel. She cannot rise into the
    // offset shaft or jump to place a block below herself under the low ceiling.
    @GameTest(structure = ARENA, maxTicks = 900)
    public void stopsSideInflowBeforeLeavingFloodedTunnel(TestContext context) {
        sideInflow(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 200)
    public void leavesPlayersWaterfallAlone(TestContext context) {
        sideInflow(context, true);
    }

    private void sideInflow(TestContext context, boolean owned) {
        for (int x = 2; x <= 22; x++) for (int z = 2; z <= 22; z++) for (int y = 1; y <= 9; y++) {
            boolean shaft = x == 13 && z == 12 && y >= 4;
            boolean tunnel = x == 12 && z == 12 && y >= 2 && y <= 4;
            context.setBlockState(new BlockPos(x, y, z), shaft || tunnel ? Blocks.AIR : Blocks.STONE);
        }
        context.setBlockState(new BlockPos(13, 9, 12), Blocks.WATER);
        context.waitAndRun(55, () -> {
            var her = TestBody.spawn(context, new BlockPos(12, 3, 12)).give(new ItemStack(Items.COBBLESTONE, 8))
                .give(new ItemStack(Items.STONE_PICKAXE));
            context.waitAndRun(15, () -> {
                her.expect(DigOut.afloat(her.body), "not floating below the ceiling " + her.body.getPos());
                if (owned) OwnerBlocks.placed(her.abs(13, 3, 12));
                her.run(new DigOut(null), test -> {
                    if (owned) {
                        OwnerBlocks.removed(her.abs(13, 3, 12));
                        test.expect(test.outcome.failed() && test.count(Items.COBBLESTONE) == 8, "interfered with a player build");
                        test.expect(context.getBlockState(new BlockPos(13, 4, 12)).isOf(Blocks.WATER), "blocked player water");
                        return;
                    }
                    test.expect(test.outcome.status() == Outcome.Status.OK, "stranded at " + test.body.getPos() + " " + test.outcome);
                    test.expect(!test.body.isTouchingWater() && DigOut.free(test.body), "not out of the shaft");
                    test.expect(context.getBlockState(new BlockPos(13, 9, 12)).isOf(Blocks.WATER), "changed the source");
                    test.expect(context.getBlockState(new BlockPos(13, 4, 12)).isOf(Blocks.COBBLESTONE), "did not plug the inlet");
                });
            });
        });
    }

    // Seed 170933: a two-deep pool ringed by a shelf of sand one block under the surface.
    private TestBody steppedShore(TestContext context) {
        for (int x = 2; x <= 20; x++) for (int z = 2; z <= 20; z++) {
            int r = Math.max(Math.abs(x - 11), Math.abs(z - 11));
            context.setBlockState(new BlockPos(x, 2, z), Blocks.SAND);
            context.setBlockState(new BlockPos(x, 3, z), r >= 5 ? Blocks.SAND : Blocks.WATER);
            context.setBlockState(new BlockPos(x, 4, z), r >= 7 ? Blocks.SAND : Blocks.WATER);
        }
        return TestBody.spawn(context, new BlockPos(11, 3, 11));
    }

    @GameTest(structure = ARENA, maxTicks = 500)
    public void escapesAcrossShallowShelf(TestContext context) {
        var her = steppedShore(context);
        context.waitAndRun(20, () -> her.run(new DigOut(null), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "stranded in shoals " + test.outcome);
            test.expect(!test.body.isTouchingWater(), "not ashore " + test.body.getBlockPos());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 500)
    public void scoutStepsOntoDryLandBeforeReportingArrival(TestContext context) {
        var her = steppedShore(context);
        context.waitAndRun(20, () -> her.run(new dev.deskpet.minecraft.life.Skill() {
            public String name() { return "scout"; }
            public Outcome start(HerBody body) { return body.navigator.startExploring(her.abs(18, 5, 11), 3); }
            public Outcome tick(HerBody body) { return body.navigator.tick(); }
        }, test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "could not reach shore " + test.outcome);
            test.expect(!test.body.isTouchingWater(), "reported arrival in water " + test.body.getBlockPos());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 40)
    public void stepsOutOfSandThatLandsOnHerFeet(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 1, 6));
        context.waitAndRun(4, () -> {
            var world = her.body.getWorld();
            BlockPos feet = her.body.getBlockPos();
            for (int y = 0; y <= 1; y++) for (var side : new net.minecraft.util.math.Direction[] {net.minecraft.util.math.Direction.WEST,
                    net.minecraft.util.math.Direction.NORTH, net.minecraft.util.math.Direction.SOUTH})
                world.setBlockState(feet.offset(side).up(y), Blocks.STONE.getDefaultState());
            world.setBlockState(feet, Blocks.SAND.getDefaultState());
            context.waitAndRun(5, () -> {
                BlockPos at = her.body.getBlockPos();
                if (!world.isSpaceEmpty(her.body, her.body.getBoundingBox().contract(1.0e-4))) throw context.createError("still inside the sand at " + at);
                if (!at.equals(feet.east())) throw context.createError("did not step out to the open side: " + at + " from " + feet);
                dev.deskpet.minecraft.life.HerPresence.leave(her.body);
                context.complete();
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 40)
    public void leavesAnEndermanAloneUntilItComesForHer(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 1, 6));
        var enderman = context.spawnEntity(EntityType.ENDERMAN, new BlockPos(9, 1, 6));
        enderman.setAiDisabled(true);
        context.waitAndRun(2, () -> {
            // Only this enderman: a neighbouring test's monster can come within 16 blocks.
            if (dev.deskpet.minecraft.life.Things.threats(her.body, 16).contains(enderman)) throw context.createError("a calm enderman counted as a threat");
            enderman.setTarget(her.body);
            if (!dev.deskpet.minecraft.life.Things.threats(her.body, 16).contains(enderman)) throw context.createError("an angry enderman was ignored");
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            context.complete();
        });
    }

    @GameTest(structure = YARD, maxTicks = 40, skyAccess = true)
    public void touchingHerBedByDayMakesItWhereSheWakesUp(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6));
        BlockPos foot = new BlockPos(6, 2, 8), head = new BlockPos(6, 2, 9);
        context.setBlockState(foot, Blocks.RED_BED.getDefaultState().with(BedBlock.FACING, Direction.SOUTH).with(BedBlock.PART, BedPart.FOOT));
        context.setBlockState(head, Blocks.RED_BED.getDefaultState().with(BedBlock.FACING, Direction.SOUTH).with(BedBlock.PART, BedPart.HEAD));
        context.waitAndRun(2, () -> {
            boolean used = her.body.hands.use(context.getAbsolutePos(foot));
            var respawn = her.body.getRespawn();
            if (her.body.isSleeping()) her.body.wakeUp(true, true);
            if (respawn == null || !respawn.pos().equals(context.getAbsolutePos(head))) throw context.createError("respawn point is " + respawn + ", used " + used);
            var observed = LifeChannel.observe(context.getWorld().getServer(), her.body);
            her.expect(observed.has("bed") && observed.has("fibres"), "a camp respawn suppressed the fibre survey");
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            context.complete();
        });
    }

    @GameTest(structure = ARENA, maxTicks = 600, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void returnTripGoesAroundLastSeenPursuer(TestContext context) {
        // 346148959: each retreat succeeded, then the route home immediately
        // went through the same group again, until she was 420 blocks away.
        var her = TestBody.spawn(context, new BlockPos(2, 2, 5));
        var mob = context.spawnMob(EntityType.PILLAGER, new BlockPos(11, 2, 5));
        mob.setAiDisabled(true);
        var seen = mob.getPos();
        double[] closest = { 1000 };
        context.runAtEveryTick(() -> closest[0] = Math.min(closest[0], seen.squaredDistanceTo(her.body.getPos())));
        var goal = her.abs(21, 2, 5);
        context.waitAndRun(5, () -> {
            var retreat = new Flee(null);
            her.expect(retreat.start(her.body).running(), "no retreat from pursuer");
            retreat.stop(her.body);
            mob.discard();
            her.run(new dev.deskpet.minecraft.life.skills.GoTo(goal, 0), test -> {
                test.expect(!test.outcome.failed() && test.body.navigator.feet().equals(goal), "failed to get home");
                test.expect(closest[0] > 7 * 7, "turned straight back toward the last pursuer");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void anOldEncounterDoesNotSpoilThePathHome(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 5));
        var mob = context.spawnMob(EntityType.PILLAGER, new BlockPos(11, 2, 5));
        mob.setAiDisabled(true);
        var seen = mob.getPos();
        double[] closest = { 1000 };
        context.runAtEveryTick(() -> closest[0] = Math.min(closest[0], seen.squaredDistanceTo(her.body.getPos())));
        context.waitAndRun(5, () -> {
            var retreat = new Flee(null);
            her.expect(retreat.start(her.body).running(), "no initial retreat");
            retreat.stop(her.body);
            mob.discard();
        });
        var goal = her.abs(21, 2, 5);
        context.waitAndRun(1210, () -> her.run(new dev.deskpet.minecraft.life.skills.GoTo(goal, 0), test -> {
            test.expect(!test.outcome.failed() && test.body.navigator.feet().equals(goal), "failed to get home");
            test.expect(closest[0] < 2 * 2, "detoured after the pursuit expired");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 2250, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void remembersAPatrolWhileRecoveringAndWalkingBack(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 5));
        var first = context.spawnMob(EntityType.PILLAGER, new BlockPos(11, 2, 5));
        var second = context.spawnMob(EntityType.PILLAGER, new BlockPos(10, 2, 2));
        first.setAiDisabled(true);
        second.setAiDisabled(true);
        var seen = first.getPos();
        double[] closest = { 1000 };
        context.runAtEveryTick(() -> closest[0] = Math.min(closest[0], seen.squaredDistanceTo(her.body.getPos())));
        context.waitAndRun(5, () -> {
            var retreat = new Flee(null);
            her.expect(retreat.start(her.body).running(), "no retreat from a group");
            retreat.stop(her.body);
            first.discard();
            second.discard();
        });
        var goal = her.abs(21, 2, 5);
        context.waitAndRun(1750, () -> her.run(new dev.deskpet.minecraft.life.skills.GoTo(goal, 0), test -> {
            test.expect(!test.outcome.failed() && test.body.navigator.feet().equals(goal), "failed to get home");
            test.expect(closest[0] > 7 * 7, "routed through the patrol after a longer detour");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 300, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void seriousWoundsMakeHerLeaveEvenBeforeBeingTargeted(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(9, 2, 11));
        var mob = context.spawnMob(EntityType.PILLAGER, new BlockPos(22, 2, 11));
        mob.setAiDisabled(true);
        her.body.setHealth(1);
        her.body.getHungerManager().setFoodLevel(14);
        her.run(new Flee(null), test -> {
            test.expect(test.outcome.progress() && mob.squaredDistanceTo(her.body) > 16 * 16,
                "declared the open ground safe in sight of a pursuer");
            mob.discard();
        });
    }

    @GameTest(structure = ARENA, maxTicks = 600, skyAccess = true, environment = "deskpet-gametest:day")
    public void takesAWideDetourPastAPolarBearOnTheWayHome(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 5));
        var bear = context.spawnEntity(EntityType.POLAR_BEAR, new BlockPos(12, 2, 5));
        bear.setAiDisabled(true);
        double[] closest = { 1000 };
        context.runAtEveryTick(() -> closest[0] = Math.min(closest[0], bear.squaredDistanceTo(her.body)));
        var goal = her.abs(21, 2, 5);
        context.waitAndRun(8, () -> her.run(new dev.deskpet.minecraft.life.skills.GoTo(goal, 0), test -> {
            test.expect(!test.outcome.failed() && test.body.navigator.feet().equals(goal), "did not get around the bear");
            test.expect(closest[0] > 8 * 8, "walked within " + Math.sqrt(closest[0]) + " of a bear");
            bear.discard();
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 40)
    public void aPolarBearComingForHerIsAThreat(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 1, 6));
        var bear = context.spawnEntity(EntityType.POLAR_BEAR, new BlockPos(10, 1, 6));
        bear.setAiDisabled(true);
        context.waitAndRun(2, () -> {
            // Only this bear: tests stand side by side, and a neighbour's zombie can come within 16 blocks.
            var calm = dev.deskpet.minecraft.life.Things.threats(her.body, 16);
            if (calm.contains(bear)) throw context.createError("a calm bear counted as a threat");
            bear.setTarget(her.body);
            if (!dev.deskpet.minecraft.life.Things.threats(her.body, 16).contains(bear)) throw context.createError("a bear after her was ignored");
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            context.complete();
        });
    }

    /**
     * Seed 20261209, r17: the spot she ran for lay outside where she could go, she tried the same one six times and
     * stood "cornered" on open ground while a polar bear killed her. Here every spot 14 blocks away is off the arena.
     */
    @GameTest(structure = ARENA, maxTicks = 500, skyAccess = true)
    public void runsFromAnAngryBearAtOnce(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        var bear = context.spawnEntity(EntityType.POLAR_BEAR, new BlockPos(12, 2, 5));
        context.waitAndRun(3, () -> {
            bear.setAngryAt(her.body.getUuid());
            bear.setAngerTime(600);
            bear.setTarget(her.body);
            BlockPos from = her.body.getBlockPos();
            her.run(new Flee(null), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK, "did not get away");
                test.expect(test.body.getBlockPos().getSquaredDistance(from) > 8 * 8, "only got to " + test.body.getBlockPos() + " from " + from);
                test.expect(bear.squaredDistanceTo(test.body) > 9 * 9, "bear only " + Math.sqrt(bear.squaredDistanceTo(test.body)) + " away");
                test.expect(test.body.getHealth() == test.body.getMaxHealth(), "hurt: " + test.body.getHealth());
                bear.discard();
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void waitingUnderCoverIsNotASuccessfulEscape(TestContext context) {
        var cell = new BlockPos(6, 2, 12);
        for (var dir : net.minecraft.util.math.Direction.Type.HORIZONTAL)
            for (int y = 0; y < 3; y++) context.setBlockState(cell.offset(dir).up(y), Blocks.STONE);
        var her = TestBody.spawn(context, cell);
        var mob = context.spawnMob(EntityType.PILLAGER, cell.east(13));
        mob.setAiDisabled(true);
        mob.setTarget(her.body);
        try {
            var out = new Flee(null).start(her.body);
            her.expect(out.failed() && "cornered".equals(out.reason()), "zero steps counted as a clean escape from a pursuer");
        } finally {
            mob.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void unfinishedOriginCannotShelter(TestContext context) {
        var cell = new BlockPos(6, 2, 12);
        for (var dir : net.minecraft.util.math.Direction.Type.HORIZONTAL)
            for (int y = 0; y < 3; y++) context.setBlockState(cell.offset(dir).up(y), Blocks.STONE);
        var her = TestBody.spawn(context, cell);
        var mob = context.spawnMob(EntityType.PILLAGER, cell.east(13));
        mob.setAiDisabled(true);
        mob.setTarget(her.body);
        try {
            var out = new Flee(her.body.getBlockPos()).start(her.body);
            her.expect(out.failed() && "cornered".equals(out.reason()), "zero steps counted as a clean escape from a pursuer");
        } finally {
            mob.discard();
            HerPresence.leave(her.body);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 180)
    public void theEndOfAShortLaneIsNotAnEscape(TestContext context) {
        for (int x = 8; x <= 16; x++) for (int z = 11; z <= 13; z++) {
            if (z == 12 && x > 8 && x < 16) continue;
            for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        }
        var her = TestBody.spawn(context, new BlockPos(9, 2, 12));
        var mob = context.spawnMob(EntityType.PILLAGER, new BlockPos(6, 2, 12));
        mob.setAiDisabled(true);
        mob.setTarget(her.body);
        her.run(new Flee(null), test -> {
            double distance = Math.sqrt(mob.squaredDistanceTo(test.body));
            test.expect(distance > 8 && distance < 10, "did not reach the end of the lane: " + distance);
            test.expect(test.outcome.failed() && "cornered".equals(test.outcome.reason()),
                "claimed to be safe " + distance + " blocks from a pursuer");
            mob.discard();
        });
    }

    /** In water a bear is quicker than she is: she makes for land, not open water. */
    @GameTest(structure = ARENA, maxTicks = 500, skyAccess = true)
    public void fleesOutOfTheWaterOntoLand(TestContext context) {
        for (int x = 9; x <= 15; x++) for (int z = 9; z <= 15; z++) for (int y = 0; y <= 1; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.WATER);
        var her = TestBody.spawn(context, new BlockPos(12, 1, 12));
        var bear = context.spawnEntity(EntityType.POLAR_BEAR, new BlockPos(12, 2, 5));
        context.waitAndRun(3, () -> {
            bear.setAngryAt(her.body.getUuid());
            bear.setAngerTime(600);
            bear.setTarget(her.body);
            her.run(new Flee(null), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK, "did not get away from " + bear.getBlockPos()
                    + " at " + test.body.getBlockPos() + " in water=" + test.body.isTouchingWater()
                    + " threats=" + Things.threats(test.body, 16).size());
                test.expect(!test.body.isTouchingWater(), "still in the water at " + test.body.getBlockPos());
                test.expect(bear.squaredDistanceTo(test.body) > 9 * 9, "bear only " + Math.sqrt(bear.squaredDistanceTo(test.body)) + " away");
                bear.discard();
            });
        });
    }

    /** Seed 22, r19: a great cave under a hill has more floor than any pit, but no way out is still no way out. */
    @GameTest(structure = ARENA, maxTicks = 40, skyAccess = true)
    public void aBigCaveIsNotOpenGround(TestContext context) {
        roofOver(context, null);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        context.waitAndRun(2, () -> {
            boolean free = DigOut.free(her.body);
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            if (free) throw context.createError("a sealed cave counted as open ground");
            context.complete();
        });
    }

    @GameTest(structure = ARENA, maxTicks = 40, skyAccess = true)
    public void aCaveOpenToTheSkyIsAWayOut(TestContext context) {
        roofOver(context, new BlockPos(16, 5, 16));
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        context.waitAndRun(2, () -> {
            boolean free = DigOut.free(her.body);
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            if (!free) throw context.createError("a cave with a wide opening to the sky counted as sealed");
            context.complete();
        });
    }

    /** Walls round the arena's edge and a stone roof at y=5, with an optional 3x3 hole open to the sky. */
    private static void roofOver(TestContext context, BlockPos hole) {
        for (int x = 0; x < 24; x++) for (int z = 0; z < 24; z++) {
            boolean edge = x == 0 || z == 0 || x == 23 || z == 23;
            boolean open = hole != null && Math.abs(x - hole.getX()) <= 1 && Math.abs(z - hole.getZ()) <= 1;
            if (!open) context.setBlockState(new BlockPos(x, 5, z), Blocks.STONE);
            if (edge) for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        }
    }

    /** Seed 22, r19: from a cave at y=65 her hut site was picked on the hilltop at y=95. */
    @GameTest(structure = ARENA, maxTicks = 40, skyAccess = true)
    public void picksNoHutSiteFarAboveOrBelowHer(TestContext context) {
        var world = context.getWorld();
        BlockPos floor = context.getAbsolutePos(new BlockPos(12, 2, 12));
        if (dev.deskpet.minecraft.life.skills.BuildHut.findSite(world, floor, 8) == null) throw context.createError("no site on flat ground");
        if (dev.deskpet.minecraft.life.skills.BuildHut.findSite(world, floor.down(12), 8) != null) throw context.createError("a site 12 above her");
        if (dev.deskpet.minecraft.life.skills.BuildHut.findSite(world, floor.up(12), 8) != null) throw context.createError("a site 12 below her");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 300)
    public void cornered_hitsTheCreeperAway(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.STONE_SWORD));
        var creeper = context.spawnMob(EntityType.CREEPER, new BlockPos(9, 2, 6));
        creeper.setAiDisabled(true);
        her.run(new Fight(6, 4, true), test -> {
            test.expect(creeper.getHealth() < creeper.getMaxHealth() || !creeper.isAlive(), "never hit the creeper");
            test.expect(test.body.isAlive(), "blown up");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true)
    public void descendsARidgeForShelter(TestContext context) {
        // An unbreakable staircase is the only route down to diggable soil four levels below.
        for (int x = 2; x <= 21; x++) for (int z = 2; z <= 21; z++) {
            for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        }
        for (int x = 3; x <= 9; x++) for (int z = 8; z <= 16; z++)
            for (int y = 5; y <= Math.min(8, 14 - x); y++) context.setBlockState(new BlockPos(x, y, z), Blocks.OBSIDIAN);
        var her = TestBody.spawn(context, new BlockPos(6, 9, 12));
        boolean[] covered = {false};
        context.runAtEveryTick(() -> {
            var feet = her.body.getBlockPos();
            if (feet.getY() == her.abs(12, 2, 12).getY() && context.getWorld().getBlockState(feet.up(2)).isOf(Blocks.DIRT))
                covered[0] = true;
        });
        context.waitAndRun(5, () -> her.run(new DigIn(40), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not shelter below ridge " + test.outcome);
            test.expect(covered[0], "did not dig and seal a shelter");
            test.expect(test.body.getBlockY() >= her.abs(12, 4, 12).getY(), "did not climb out");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void sheltersOnBareSandWithoutSupplies(TestContext context) {
        checkSandShelter(context, Blocks.SAND, Blocks.SANDSTONE);
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void sheltersOnRedSandWithoutSupplies(TestContext context) {
        checkSandShelter(context, Blocks.RED_SAND, Blocks.RED_SANDSTONE);
    }

    private void checkSandShelter(TestContext context, net.minecraft.block.Block sand, net.minecraft.block.Block lid) {
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) {
            context.setBlockState(new BlockPos(x, 1, z), lid);
            for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), sand);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 5, 12));
        boolean[] covered = {false};
        context.runAtEveryTick(() -> {
            if (context.getBlockState(new BlockPos(12,4,12)).isOf(lid)) covered[0] = true;
        });
        context.waitAndRun(5, () -> her.run(new DigIn(40), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not shelter on sand " + test.outcome);
            test.expect(covered[0], "missing sandstone lid");
            test.expect(test.body.getBlockY() >= her.abs(12, 4, 12).getY(), "did not climb out");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void digsOutOfASandPitThatKeepsFillingIn(TestContext context) {
        // Desert: sand four deep over sandstone, and a one-block pit three deep.
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) {
            context.setBlockState(new BlockPos(x, 1, z), Blocks.SANDSTONE);
            for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.SAND);
        }
        for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(12, y, 12), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        context.waitAndRun(5, () -> her.run(new DigOut(null), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "still in the sand pit");
            test.expect(DigOut.free(test.body), "out but not free at " + test.body.getBlockPos());
        }));
    }

    /** Seed 101, [-419,60,-133]: a block underfoot, no level neighbours and nowhere to jump. */
    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true)
    public void stepsDownOffAnIsolatedBlockUnderALowCeiling(TestContext context) {
        for (int x = 0; x < 24; x++) for (int z = 0; z < 24; z++) {
            for (int y = 2; y <= 6; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            if (Math.max(Math.abs(x - 12), Math.abs(z - 12)) <= 1)
                for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.AIR);
        }
        context.setBlockState(new BlockPos(12, 2, 12), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(12, 3, 12)).give(new ItemStack(Items.DIRT, 4));
        context.waitAndRun(5, () -> her.run(new DigOut(null), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.progress(), "stayed on the isolated block");
            test.expect(test.body.getBlockY() >= her.abs(12, 6, 12).getY() && DigOut.free(test.body), "still in the chamber");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 300, skyAccess = true)
    public void canLeaveAnIsolatedStoneLedgeForAWalkableCoast(TestContext context) {
        for (int x = 8; x <= 10; x++) for (int z = 8; z <= 10; z++)
            for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(9, 5, 9));
        context.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.Skill() {
            public String name() { return "coast"; }
            public Outcome start(HerBody body) { return body.navigator.startForWood(her.abs(18, 2, 9), 0); }
            public Outcome tick(HerBody body) { return body.navigator.tick(); }
        }, test -> test.expect(!test.outcome.failed() && test.body.getHealth() == 20
            && test.body.getBlockPos().equals(her.abs(18, 2, 9)), "could not reach the coast")));
    }

    @GameTest(structure = ARENA, maxTicks = 280, skyAccess = true)
    public void aFirstTimberSearchCanStepOffLowRootsOntoOpenGround(TestContext context) {
        for (int x = 8; x <= 10; x++) for (int z = 8; z <= 10; z++)
            for (int y = 2; y <= 3; y++) context.setBlockState(new BlockPos(x,y,z), Blocks.MANGROVE_ROOTS);
        var her = TestBody.spawn(context, new BlockPos(9, 4, 9));
        context.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.Skill() {
            public String name() { return "wood_search"; }
            public Outcome start(HerBody body) { return body.navigator.startForWood(her.abs(16, 2, 9), 0); }
            public Outcome tick(HerBody body) { return body.navigator.tick(); }
        }, test -> test.expect(!test.outcome.failed() && test.body.getHealth() == 20
            && test.body.getBlockPos().equals(her.abs(16, 2, 9)), "did not land safely")));
    }

    /** A scout can see the bottom of this pit but cannot climb the three-block lip on the way back. */
    @GameTest(structure = ARENA, maxTicks = 300, skyAccess = true)
    public void timberSearchStillRefusesASealedPitUnderRoots(TestContext context) {
        for (int x = 1; x < 23; x++) for (int z = 1; z < 23; z++) {
            if (x >= 10 && x <= 14 && z >= 10 && z <= 14) continue;
            for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.MANGROVE_ROOTS);
        }
        var her = TestBody.spawn(context, new BlockPos(8,5,12));
        context.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.Skill() {
            public String name() { return "wood_search"; }
            public Outcome start(HerBody body) { return body.navigator.startForWood(her.abs(12, 2, 12), 0); }
            public Outcome tick(HerBody body) { return body.navigator.tick(); }
        }, test -> test.expect(test.outcome.failed() && test.body.getBlockY() == her.abs(8, 5, 12).getY(), "entered the pit")));
    }

    @GameTest(structure = ARENA, maxTicks = 300, skyAccess = true)
    public void scoutingAvoidsOneWayDrops(TestContext context) {
        for (int x = 1; x < 23; x++) for (int z = 1; z < 23; z++) {
            if (x >= 10 && x <= 14 && z >= 10 && z <= 14) continue;
            for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        }
        var her = TestBody.spawn(context, new BlockPos(8, 5, 12));
        context.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.Skill() {
            public String name() { return "scout"; }
            public Outcome start(HerBody body) { return body.navigator.startExploring(her.abs(12, 2, 12), 0); }
            public Outcome tick(HerBody body) { return body.navigator.tick(); }
        }, test -> {
            test.expect(test.outcome.failed() && "no_path".equals(test.outcome.reason()), "took a one-way route");
            test.expect(test.body.getBlockY() == her.abs(8, 5, 12).getY(), "dropped into the pit");
            test.expect(test.body.navigator.start(her.abs(12, 2, 12), 0).running(), "ordinary navigation disabled");
            test.body.navigator.cancel();
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void climbsOutOfARavineOpenToTheSky(TestContext context) {
        // A raised field cut by a ravine three wide and six deep: a long floor under the open sky, walls on both sides.
        for (int x = 0; x <= 23; x++) for (int z = 0; z <= 23; z++) {
            for (int y = 2; y <= 6; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 7, z), Blocks.GRASS_BLOCK);
        }
        for (int x = 11; x <= 13; x++) for (int z = 3; z <= 21; z++) for (int y = 2; y <= 7; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        context.waitAndRun(5, () -> {
            if (DigOut.free(her.body)) throw context.createError("thinks the ravine floor is open ground");
            // Home is off to the east, up on the field.
            her.run(new DigOut(her.abs(20, 8, 12)), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.progress(), "did not climb out");
                test.expect(test.body.getBlockY() >= her.abs(12, 7, 12).getY(), "still in the ravine at " + test.body.getBlockPos());
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true)
    public void digsOutOfAWalledInHollowOpenToTheSky(TestContext context) {
        // A raised field with a 6x6 hollow five deep: plenty of room to walk about, no way up.
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) {
            for (int y = 1; y <= 5; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 6, z), Blocks.GRASS_BLOCK);
        }
        for (int x = 10; x <= 15; x++) for (int z = 10; z <= 15; z++) for (int y = 2; y <= 6; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        context.waitAndRun(5, () -> {
            if (DigOut.free(her.body)) throw context.createError("thinks the hollow is open ground");
            her.run(new DigOut(null), test -> {
                test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.progress(), "did not climb out");
                test.expect(test.body.getBlockY() >= her.abs(12, 6, 12).getY(), "still in the hollow at " + test.body.getBlockPos());
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120, skyAccess = true, environment = "deskpet-gametest:day")
    public void openCaveBeyondTheNearHomeRadiusStillNeedsAnExit(TestContext context) {
        // She can walk into open air to the west, but her home is high on the east plateau.
        for (int x = 8; x <= 21; x++) for (int z = 6; z <= 17; z++)
            context.setBlockState(new BlockPos(x, 6, z), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_PICKAXE));
        context.waitAndRun(4, () -> {
            var exit = new DigOut(her.abs(12, 2, 12).add(70, 49, 0), true);
            her.expect(DigOut.free(her.body), "fixture needs a broad open floor");
            her.outcome = exit.start(her.body);
            her.expect(her.outcome.running(), "wide cave floor incorrectly treated as a successful return");
            exit.stop(her.body);
            HerPresence.leave(her.body);
            context.complete();
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120, skyAccess = true, environment = "deskpet-gametest:day")
    public void failedWalkHomeFromShallowSideTunnelNeedsARealWayOut(TestContext context) {
        for (int x = 8; x <= 21; x++) for (int z = 6; z <= 17; z++)
            context.setBlockState(new BlockPos(x, 6, z), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.STONE_PICKAXE));
        context.waitAndRun(4, () -> {
            var home = her.abs(12, 2, 12).add(91, 8, 0);
            her.expect(DigOut.free(her.body), "fixture needs a broad open floor");
            var check = new DigOut(home, true, false);
            her.expect(!check.start(her.body).running(), "no failed walk yet, leave the shallow cave alone");
            var exit = new DigOut(home, true, true);
            her.outcome = exit.start(her.body);
            her.expect(her.outcome.running(), "failed walk in a shallow side tunnel reported as a successful exit");
            exit.stop(her.body);
            HerPresence.leave(her.body);
            context.complete();
        });
    }

    // again 1283132139 day 5 and blind 440444778 day 21: she stood pressed against the north side of her pen's
    // corner post, so her centre was inside the fence's cell. Every walk home failed (no_path), dig_in kept saying
    // site_changed, and she rested in the open all night until a skeleton shot her.
    @GameTest(structure = ARENA, maxTicks = 400, environment = "deskpet-gametest:day")
    public void walksAwayFromAgainstAFenceCorner(TestContext context) {
        var post = Blocks.OAK_FENCE.getDefaultState();
        context.setBlockState(new BlockPos(8, 2, 10), post.with(net.minecraft.block.FenceBlock.EAST, true).with(net.minecraft.block.FenceBlock.SOUTH, true));
        for (int x = 9; x <= 13; x++)
            context.setBlockState(new BlockPos(x, 2, 10), post.with(net.minecraft.block.FenceBlock.WEST, true).with(net.minecraft.block.FenceBlock.EAST, x < 13));
        for (int z = 11; z <= 14; z++)
            context.setBlockState(new BlockPos(8, 2, z), post.with(net.minecraft.block.FenceBlock.NORTH, true).with(net.minecraft.block.FenceBlock.SOUTH, z < 14));
        var her = TestBody.spawn(context, new BlockPos(8, 2, 6));
        var corner = her.abs(8, 2, 10);
        var away = her.abs(8, 2, 4);
        context.waitAndRun(8, () -> {
            her.body.refreshPositionAndAngles(corner.getX() + 0.5, corner.getY(), corner.getZ() + 0.06, 0, 0);
            her.body.setVelocity(0, 0, 0);
            context.waitAndRun(4, () -> {
                her.expect(net.minecraft.util.math.BlockPos.ofFloored(her.body.getPos()).equals(corner),
                    "setup: her centre is not in the fence cell " + her.body.getPos());
                her.expect(!her.body.navigator.feet().equals(corner), "feet are inside the fence " + her.body.getPos());
                her.run(new GoTo(away, 0), test -> {
                    test.expect(test.outcome.status() == Outcome.Status.OK, "could not walk away from the fence " + test.outcome);
                    test.expect(test.body.navigator.feet().equals(away), "stopped at " + test.body.getPos());
                });
            });
        });
    }
}
