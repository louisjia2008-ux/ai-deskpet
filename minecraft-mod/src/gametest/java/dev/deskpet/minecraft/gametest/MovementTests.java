package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.skills.GoTo;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.block.DoorBlock;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

public final class MovementTests {
    private static final String ARENA = "deskpet-gametest:arena";

    @GameTest(structure = ARENA, maxTicks = 300, skyAccess = true)
    public void outsideStrollBounds(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 12));
        her.run(new dev.deskpet.minecraft.life.skills.Wander(her.abs(20, 2, 12), 10), test -> {
            test.expect(test.outcome.failed() && "outside_stroll".equals(test.outcome.reason()),
                "an unreachable survey must not count as a walk");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 550, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void walksRoundAPursuerOnTheWayBackUnderARoof(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(0, 2, 23));
        var danger = her.abs(0, 2, 0);
        var home = her.abs(23, 2, 0);
        context.setBlockState(new BlockPos(23, 4, 0), Blocks.OAK_PLANKS);
        boolean[] entered = {false};
        context.runAtEveryTick(() -> {
            if (her.body.getBlockPos().getSquaredDistance(danger) < 19 * 19) entered[0] = true;
        });
        her.run(new GoTo(home, 0, false, java.util.List.of(danger.down(5))), test -> {
            test.expect(!test.outcome.failed() && test.body.getBlockPos().equals(home), "missed the shelter");
            test.expect(!entered[0], "the return walk went back into danger");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 50, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void aShallowPoolIsNotADryEscape(TestContext context) {
        var start = new BlockPos(12, 2, 12);
        for (int x = 1; x < 24; x++) for (int z = 1; z < 24; z++) {
            var at = new BlockPos(x, 2, z);
            if (at.getSquaredDistance(start) >= 36) context.setBlockState(at, Blocks.WATER);
        }
        var world = context.getWorld();
        var escape = dev.deskpet.minecraft.life.Navigator.escape(world, context.getAbsolutePos(start),
            java.util.List.of(context.getAbsolutePos(start.west(3)).toCenterPos()), 10, 900, java.util.Set.of());
        if (escape == null || !world.getFluidState(escape).isEmpty())
            throw context.createError("chose to run into water when a dry bank was available");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 500, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void aNewOutingCanWalkAroundTheValleyWhereSheDied(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(0, 2, 23));
        var valley = her.abs(0, 2, 0);
        var entered = new boolean[]{false};
        context.runAtEveryTick(() -> {
            if (her.body.getBlockPos().getSquaredDistance(valley) < 19 * 19) entered[0] = true;
        });
        her.run(new dev.deskpet.minecraft.life.skills.Explore(225, 32, false, true).avoiding(java.util.List.of(valley.down(44))), test -> {
            test.expect(!test.outcome.failed() && test.body.getBlockPos().getSquaredDistance(her.abs(23, 2, 0)) <= 16,
                "did not reach the other side " + test.body.getBlockPos());
            test.expect(!entered[0], "walked through the same valley again");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 850, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void aSearchForGrassWalksAroundACoveredDip(TestContext context) {
        // The destination is sunlit. The shorter diagonal runs under rock
        // five blocks below the departure, with open ground around either end.
        for (int x = 0; x <= 5; x++) for (int z = 0; z < 24; z++)
            for (int y = 2; y <= 6 - x; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        for (int x = 9; x <= 14; x++) for (int z = 4; z <= 19; z++)
            context.setBlockState(new BlockPos(x, 6, z), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(0, 7, 0));
        boolean[] inside = { false };
        context.runAtEveryTick(() -> {
            var at = her.body.getBlockPos();
            if (at.getY() <= her.abs(0, 3, 0).getY() && !context.getWorld().isSkyVisible(at.up())) inside[0] = true;
        });
        her.run(new dev.deskpet.minecraft.life.skills.Explore(315, 32, false, true), test -> {
            test.expect(!test.outcome.failed() && test.body.getBlockPos().getSquaredDistance(her.abs(23, 2, 23)) <= 16,
                "didn't reach the far corner " + test.body.getBlockPos());
            test.expect(!inside[0], "took the cave shortcut between two open points");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 300, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void timberSearchApproachesARealTrunkBeyondOrphanedLeaves(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 12));
        var trunk = new BlockPos(21, 2, 12);
        context.setBlockState(trunk.down(), Blocks.GRASS_BLOCK);
        for (int h = 0; h < 5; h++) context.setBlockState(trunk.up(h), Blocks.SPRUCE_LOG);
        for (int dx = -1; dx <= 1; dx++) for (int dz = -1; dz <= 1; dz++) {
            var leaf = Blocks.SPRUCE_LEAVES.getDefaultState().with(net.minecraft.block.LeavesBlock.DISTANCE, 1 + Math.abs(dx) + Math.abs(dz));
            context.setBlockState(trunk.add(dx, 5, dz), leaf);
            context.setBlockState(trunk.add(dx - 6, 5, dz), leaf.with(net.minecraft.block.LeavesBlock.PERSISTENT, true));
            // On a real ridge (531757748) every adjacent stand was blocked
            // at head height, but a spot three blocks out was clear.
            if (dx != 0 || dz != 0) context.setBlockState(trunk.add(dx, 1, dz), leaf);
        }
        her.run(new dev.deskpet.minecraft.life.skills.Explore(90, 24, true), test -> {
            test.expect(test.body.getBlockPos().isWithinDistance(context.getAbsolutePos(trunk), 6),
                "did not get within chopping range of an actual trunk " + test.outcome);
            test.expect(context.getBlockState(trunk).isOf(Blocks.SPRUCE_LOG), "scouting should leave the tree intact");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 540)
    public void walksOffRootsToNearbySoilWhenNoDistantTreeIsReachable(TestContext context) {
        BlockPos perch = new BlockPos(10, 4, 10);
        context.setBlockState(perch.down(), Blocks.MANGROVE_ROOTS);
        for (int z = 2; z <= 18; z++) for (int x = 2; x <= 18; x++)
            context.setBlockState(new BlockPos(x, 1, z), x == 10 && z == 10 ? Blocks.STONE : Blocks.DIRT);
        var her = TestBody.spawn(context, perch);
        context.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.skills.Explore(90, 24, true), test -> {
            BlockPos to = test.body.navigator.feet();
            test.expect(!test.outcome.failed() && to.getSquaredDistance(context.getAbsolutePos(perch)) >= 64
                && test.body.getWorld().getBlockState(to.down()).isOf(Blocks.DIRT), "did not reach the bank");
            test.expect(test.body.getHealth() == 20 && !test.body.isTouchingWater(), "unsafe landing");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 300)
    public void reportsChoosingToStayWhenAnIdleWalkWouldCrossACliff(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 9));
        her.run(new dev.deskpet.minecraft.life.skills.Wander(her.abs(7, 10, 9), 10), test ->
            test.expect(!test.outcome.progress() && test.outcome.facts().get("lingered").getAsBoolean(), "reported a walk"));
    }

    @GameTest(structure = ARENA, maxTicks = 670)
    public void leavesAnIsolatedCrownBySwimmingToADryBank(TestContext context) {
        for (int x = 1; x <= 21; x++) for (int z = 1; z <= 21; z++) {
            if (x < 3 || x > 19 || z < 3 || z > 19) context.setBlockState(new BlockPos(x, 1, z), Blocks.DIRT);
            else for (int y = 0; y <= 1; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.WATER);
        }
        BlockPos perch = new BlockPos(11, 5, 11);
        context.setBlockState(perch.down(), Blocks.MANGROVE_ROOTS);
        var her = TestBody.spawn(context, perch);
        context.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.skills.Explore(0, 24, true), test -> {
            BlockPos to = test.body.navigator.feet();
            test.expect(!test.outcome.failed() && test.body.getWorld().getBlockState(to.down()).isOf(Blocks.DIRT), "missed bank");
            test.expect(test.body.getHealth() == 20 && !test.body.isTouchingWater() && test.body.getAir() > 200, "unsafe swim");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void setsOffFromDeepSnow(TestContext context) {
        // Snow five layers deep: she stands in the snow's own cell, on top of it. Seed 33, r16: on a snowy mountain
        // every walk was refused as "start not standable" and she stayed out all night.
        for (int x = 9; x <= 13; x++) for (int z = 4; z <= 8; z++)
            context.setBlockState(new BlockPos(x, 2, z), Blocks.SNOW.getDefaultState().with(net.minecraft.block.SnowBlock.LAYERS, 5));
        var her = TestBody.spawn(context, new BlockPos(11, 3, 6));
        context.waitAndRun(10, () -> her.run(new GoTo(her.abs(11, 2, 18), 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not set off: " + test.outcome);
            test.expect(test.body.getBlockPos().equals(test.abs(11, 2, 18)), "stopped at " + test.body.getBlockPos());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 400, skyAccess = true)
    public void jumpsDownOffATreetop(TestContext context) {
        // Seed 22, r18: she spawned on a tree's leaves and every way down was a drop of 4 or more.
        for (int x = 8; x <= 12; x++) for (int z = 8; z <= 12; z++)
            context.setBlockState(new BlockPos(x, 6, z), Blocks.OAK_LEAVES.getDefaultState().with(net.minecraft.block.LeavesBlock.PERSISTENT, true));
        var her = TestBody.spawn(context, new BlockPos(10, 7, 10));
        context.waitAndRun(5, () -> her.run(new GoTo(her.abs(10, 2, 18), 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not get down: " + test.outcome);
            test.expect(test.body.getBlockPos().equals(test.abs(10, 2, 18)), "stopped at " + test.body.getBlockPos());
            test.expect(test.body.getHealth() >= test.body.getMaxHealth() - 2, "hurt more than one heart: " + test.body.getHealth());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void staysUpWhenTooHurtToJump(TestContext context) {
        // Seed 22, r21: at 6 health she took a 4-block drop on a stroll, fell into a ravine and a skeleton finished her.
        for (int x = 8; x <= 12; x++) for (int z = 8; z <= 12; z++)
            context.setBlockState(new BlockPos(x, 6, z), Blocks.OAK_LEAVES.getDefaultState().with(net.minecraft.block.LeavesBlock.PERSISTENT, true));
        var her = TestBody.spawn(context, new BlockPos(10, 7, 10));
        context.waitAndRun(5, () -> {
            her.body.getHungerManager().setFoodLevel(10); // no healing while the test runs
            her.body.setHealth(9);
            her.run(new GoTo(her.abs(10, 2, 18), 0), test -> {
                test.expect(test.outcome.status() != Outcome.Status.OK, "jumped down hurt: " + test.outcome);
                test.expect(test.body.getBlockPos().getY() >= test.abs(10, 7, 10).getY(), "left the treetop: " + test.body.getBlockPos());
                test.expect(test.body.getHealth() >= 9, "got hurt: " + test.body.getHealth());
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void takesTheStairsRatherThanJumping(TestContext context) {
        // The same treetop with a staircase down: no reason to get hurt.
        for (int x = 8; x <= 12; x++) for (int z = 8; z <= 12; z++)
            context.setBlockState(new BlockPos(x, 6, z), Blocks.OAK_LEAVES.getDefaultState().with(net.minecraft.block.LeavesBlock.PERSISTENT, true));
        for (int step = 0; step < 4; step++) for (int y = 2; y <= 5 - step; y++) context.setBlockState(new BlockPos(10, y, 13 + step), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(10, 7, 10));
        context.waitAndRun(5, () -> her.run(new GoTo(her.abs(10, 2, 19), 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not arrive: " + test.outcome);
            test.expect(test.body.getHealth() == test.body.getMaxHealth(), "jumped and got hurt: " + test.body.getHealth());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void walksAroundAWall(TestContext context) {
        for (int x = 4; x <= 18; x++) for (int y = 2; y <= 4; y++) context.setBlockState(new BlockPos(x, y, 12), Blocks.COBBLESTONE);
        var her = TestBody.spawn(context, new BlockPos(11, 2, 6));
        her.run(new GoTo(her.abs(11, 2, 18), 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not arrive");
            test.expect(test.body.getBlockPos().equals(test.abs(11, 2, 18)), "stopped at " + test.body.getBlockPos());
        });
    }

    @GameTest(structure = ARENA, maxTicks = 400)
    public void climbsStepsAndDropsDown(TestContext context) {
        // A two-step staircase up onto a 2-high platform, then a 3-block drop on the far side.
        for (int x = 8; x <= 14; x++) for (int z = 4; z <= 20; z++) {
            context.setBlockState(new BlockPos(x, 2, z), Blocks.STONE);
            if (x >= 10) context.setBlockState(new BlockPos(x, 3, z), Blocks.STONE);
            if (x >= 12) context.setBlockState(new BlockPos(x, 4, z), Blocks.STONE);
        }
        for (int x = 4; x <= 7; x++) for (int z = 4; z <= 20; z++) context.setBlockState(new BlockPos(x, 2, z), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(18, 2, 12));
        her.run(new GoTo(her.abs(5, 2, 12), 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not arrive");
            test.expect(test.body.getHealth() >= test.body.getMaxHealth() - 0.01f, "hurt on the way: " + test.body.getHealth());
        });
    }

    @GameTest(structure = ARENA, maxTicks = 500)
    public void opensAndClosesADoor(TestContext context) {
        // A closed room with one wooden door facing south.
        for (int x = 6; x <= 12; x++) for (int z = 6; z <= 12; z++) for (int y = 2; y <= 4; y++) {
            boolean wall = x == 6 || x == 12 || z == 6 || z == 12;
            context.setBlockState(new BlockPos(x, y, z), wall ? Blocks.OAK_PLANKS.getDefaultState() : Blocks.AIR.getDefaultState());
        }
        for (int x = 6; x <= 12; x++) for (int z = 6; z <= 12; z++) context.setBlockState(new BlockPos(x, 5, z), Blocks.OAK_PLANKS);
        var door = Blocks.OAK_DOOR.getDefaultState().with(DoorBlock.FACING, Direction.SOUTH);
        context.setBlockState(new BlockPos(9, 2, 12), door.with(DoorBlock.HALF, DoubleBlockHalf.LOWER));
        context.setBlockState(new BlockPos(9, 3, 12), door.with(DoorBlock.HALF, DoubleBlockHalf.UPPER));
        var her = TestBody.spawn(context, new BlockPos(9, 2, 8));
        her.run(new GoTo(her.abs(9, 2, 18), 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not get out");
            test.expect(!context.getBlockState(new BlockPos(9, 2, 12)).get(DoorBlock.OPEN), "left the door open");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 500)
    public void shutsTheDoorBehindHerWhenSheStopsJustInside(TestContext context) {
        // Her hut: in through the door, to her spot two steps inside. A door left open there lets monsters see her.
        for (int x = 6; x <= 12; x++) for (int z = 6; z <= 12; z++) for (int y = 2; y <= 4; y++) {
            boolean wall = x == 6 || x == 12 || z == 6 || z == 12;
            context.setBlockState(new BlockPos(x, y, z), wall ? Blocks.OAK_PLANKS.getDefaultState() : Blocks.AIR.getDefaultState());
        }
        for (int x = 6; x <= 12; x++) for (int z = 6; z <= 12; z++) context.setBlockState(new BlockPos(x, 5, z), Blocks.OAK_PLANKS);
        var door = Blocks.OAK_DOOR.getDefaultState().with(DoorBlock.FACING, Direction.SOUTH);
        context.setBlockState(new BlockPos(9, 2, 12), door.with(DoorBlock.HALF, DoubleBlockHalf.LOWER));
        context.setBlockState(new BlockPos(9, 3, 12), door.with(DoorBlock.HALF, DoubleBlockHalf.UPPER));
        var her = TestBody.spawn(context, new BlockPos(9, 2, 17));
        her.run(new GoTo(her.abs(9, 2, 10), 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not get in");
            test.expect(!context.getBlockState(new BlockPos(9, 2, 12)).get(DoorBlock.OPEN), "left the door open behind her");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 500)
    public void wadesThroughAShallowStream(TestContext context) {
        for (int x = 0; x < 24; x++) for (int z = 10; z <= 13; z++) {
            context.setBlockState(new BlockPos(x, 1, z), Blocks.WATER);
        }
        // The stream is one block deep: its bed is the dirt layer below.
        var her = TestBody.spawn(context, new BlockPos(11, 2, 5));
        her.run(new GoTo(her.abs(11, 2, 18), 0), test -> test.expect(test.outcome.status() == Outcome.Status.OK, "did not cross"));
    }

    @GameTest(structure = ARENA, maxTicks = 600)
    public void stepsOffALilyPadAndOntoACarpet(TestContext context) {
        // A two-deep swamp pond; she starts on a lily pad in the middle and walks to a rug on the far bank.
        for (int x = 4; x <= 12; x++) for (int z = 4; z <= 12; z++) for (int y = 0; y <= 1; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.WATER);
        context.setBlockState(new BlockPos(8, 2, 8), Blocks.LILY_PAD);
        for (int x = 15; x <= 18; x++) context.setBlockState(new BlockPos(x, 2, 17), Blocks.RED_CARPET);
        var her = TestBody.spawn(context, new BlockPos(8, 2, 8));
        her.run(new GoTo(her.abs(17, 2, 17), 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not arrive: " + test.outcome);
            test.expect(test.body.getBlockPos().equals(test.abs(17, 2, 17)), "stopped at " + test.body.getBlockPos());
        });
    }

    @GameTest(structure = ARENA, maxTicks = 200)
    public void reportsAnUnreachablePlaceAsTheTarget(TestContext context) {
        // A sealed cobblestone box she cannot enter.
        for (int x = 15; x <= 19; x++) for (int z = 15; z <= 19; z++) for (int y = 2; y <= 5; y++)
            if (x == 15 || x == 19 || z == 15 || z == 19 || y == 5) context.setBlockState(new BlockPos(x, y, z), Blocks.COBBLESTONE);
        var her = TestBody.spawn(context, new BlockPos(4, 2, 4));
        her.run(new GoTo(her.abs(17, 2, 17), 0), test -> {
            test.expect(test.outcome.failed(), "claimed to arrive");
            test.expect("target".equals(test.outcome.kind()), "wrong kind " + test.outcome.kind());
        });
    }
}
