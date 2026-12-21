package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.skills.BuildHut;
import dev.deskpet.minecraft.life.skills.ChestSkill;
import dev.deskpet.minecraft.life.skills.Craft;
import dev.deskpet.minecraft.life.skills.GoTo;
import dev.deskpet.minecraft.life.skills.LayRug;
import dev.deskpet.minecraft.life.skills.LightHut;
import dev.deskpet.minecraft.life.skills.Renovate;
import dev.deskpet.minecraft.life.skills.ReopenPath;
import dev.deskpet.minecraft.life.skills.RearExit;
import static dev.deskpet.minecraft.gametest.TestBody.inOrder;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.block.Block;
import net.minecraft.block.TallPlantBlock;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.mob.MobEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

public final class HomeTests {
    private static final String ARENA = "deskpet-gametest:arena";
    private static final String ENV = "deskpet-gametest:homestead";
    // Run site variants in their own group. Simultaneous builders must fit in
    // the real server's history of eight protected homes.
    private static final String SITES = "deskpet-gametest:homestead_sites";
    private static final String GRANARY = "deskpet-gametest:granary";
    // Keep concurrent homes below the production registry's eight-site limit.
    private static final String ADOBE = "deskpet-gametest:adobe";
    private static final String GUARD = "deskpet-gametest:home_guard";

    @GameTest(structure = ARENA, maxTicks = 6600, skyAccess = true, environment = "deskpet-gametest:lamps")
    public void repairsTheOpenSnowHutOverADeepCrater(TestContext context) {
        // Saved snow hut, day 32. Local x=-1..5, z=-1..5 from the front,
        // floor at y=0. The front step and four floor tiles had no support.
        String[] layers = {
            "sssssss sss.sss dgg..ss ddddsss ddddsss sddddss sddddds",
            "ggg.ddd ggg.gdd g.....d ggggdss dggdsss dddddds sddddds",
            "....ddd .....dd ~....dd ...~ddd d..dddd ddddddd ddddddd",
            "....ggg ..cccdg .c.ccdg .cc.cdg gccc.dg gdddddg ggggggg",
            ".....~~ ....cp~ .....p~ .c...p~ ~c...p~ ~ppppp~ ~~~~~~~",
            "....... .cc.pp. .c...c. .c...p. .p...c. .ppppp. .......",
            "ll..... .ppppp. .p...p. .p...p. .p..pp. .ppppp. ......."
        };
        for (int x = 4; x <= 18; x++) for (int z = 4; z <= 18; z++)
            for (int y = 2; y <= 5; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        for (int y = 0; y < layers.length; ++y) {
            var rows = layers[y].split(" ");
            for (int z = 0; z < 7; z++) for (int x = 0; x < 7; x++) {
                var block = switch (rows[z].charAt(x)) {
                    case 'c' -> Blocks.COBBLESTONE;
                    case 'd' -> Blocks.DIRT;
                    case 'g' -> Blocks.GRASS_BLOCK;
                    case 's' -> Blocks.STONE;
                    case 'p' -> Blocks.SPRUCE_PLANKS;
                    case 'l' -> Blocks.SPRUCE_LEAVES;
                    case '~' -> Blocks.SNOW;
                    default -> Blocks.AIR;
                };
                context.setBlockState(new BlockPos(15-x, y+2, 15-z), block);
            }
        }
        var her = TestBody.spawn(context, new BlockPos(12, 6, 17)).give(new ItemStack(Items.COBBLESTONE, 24))
            .give(new ItemStack(Items.SPRUCE_PLANKS, 11)).give(new ItemStack(Items.DIRT, 41))
            .give(new ItemStack(Items.SPRUCE_DOOR, 3)).give(new ItemStack(Items.STONE_PICKAXE))
            .give(new ItemStack(Items.CHEST)).give(new ItemStack(Items.FURNACE));
        var site = her.abs(12, 5, 14);
        var inside = her.abs(12, 6, 12);
        OwnerBlocks.builtHome(her.abs(10, 4, 10), her.abs(14, 8, 16));
        her.run(inOrder(new BuildHut(site, Direction.SOUTH), new GoTo(inside, 0)), test -> {
            var facts = test.outcome.facts();
            test.expect(!test.outcome.failed(), "repair: " + test.outcome.reason() + " " + facts.get("holeCells") + " " + facts.get("problems"));
            test.expect(test.body.getBlockPos().equals(inside), "no walkable entrance");
            var world = context.getWorld();
            for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) {
                for (int y : new int[] {5, 8}) {
                    var pos = her.abs(x, y, z);
                    test.expect(world.getBlockState(pos).isSolidBlock(world, pos), "left a floor or roof hole at " + pos);
                }
                if (x == 10 || x == 14 || z == 10 || z == 14)
                    for (int y = 6; y <= 7; y++) test.expect(!world.isAir(her.abs(x, y, z)), "left an open wall");
            }
        });
    }

    private void buildAndImprove(TestContext context, String style, boolean slope) {
        buildAndImprove(context, style, slope, false);
    }

    @GameTest(structure = ARENA, maxTicks = 8500, skyAccess = true, environment = ADOBE)
    public void keepsTheUpperRockStepBelowThePorchLight(TestContext context) {
        // 575133519, the slope rises twice on one side of the entrance.
        for (int y : new int[]{2, 3}) context.setBlockState(new BlockPos(10, y, 16), Blocks.BROWN_TERRACOTTA);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.SPRUCE_LOG, 32)).give(new ItemStack(Items.COBBLESTONE, 48))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.WHITE_BED)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE)).give(new ItemStack(Items.FURNACE)).give(new ItemStack(Items.TORCH, 2));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var facing = Direction.SOUTH;
        her.run(inOrder(new BuildHut(at, facing), new Renovate(at, facing, "hip", 2, "", 0),
                new GoTo(inside, 0), new Craft("minecraft:cobblestone_slab", 6),
                new Renovate(at, facing, "hip", 3, "", 0), new GoTo(inside, 0)), test -> {
            test.expect(!test.outcome.failed(), "could not roof the bank " + test.outcome);
            var step = new BlockPos(10, 3, 16);
            test.expect(context.getBlockState(step).isOf(Blocks.BROWN_TERRACOTTA), "dug out the bank");
            test.expect(context.getBlockState(step.up()).isOf(Blocks.TORCH), "no light on the step");
            OwnerBlocks.placed(her.abs(10, 3, 16));
            try {
                var denied = new Renovate(at, facing, "hip", 3, "", 0).start(test.body);
                test.expect("addition_obstructed".equals(denied.reason()), "accepted a claimed step");
            } finally { OwnerBlocks.removed(her.abs(10, 3, 16)); }
        });
    }

    @GameTest(structure = ARENA, maxTicks = 8500, skyAccess = true, environment = GRANARY)
    public void aSettledHutCanImproveTheOutsideWhileKeepingRoomForTheFirstBed(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.SPRUCE_LOG, 32)).give(new ItemStack(Items.COBBLESTONE, 48))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.WHITE_WOOL, 3)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE)).give(new ItemStack(Items.FURNACE)).give(new ItemStack(Items.TORCH, 3));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var facing = Direction.SOUTH;
        var beforeBed = new Skill() {
            @Override public String name() { return "inspect"; }
            @Override public Outcome start(HerBody body) {
                her.expect(context.getBlockState(new BlockPos(13, 2, 12)).isAir()
                    && context.getBlockState(new BlockPos(13, 2, 11)).isAir(), "bed space blocked");
                her.expect(context.getBlockState(new BlockPos(12, 6, 12)).isOf(Blocks.COBBLESTONE), "roof not built");
                return Outcome.ok(true);
            }
            @Override public Outcome tick(HerBody body) { return Outcome.ok(false); }
        };
        her.run(inOrder(new BuildHut(at, facing), new GoTo(inside, 0),
            new Renovate(at, facing, "hip", 2, "", 0, true), new GoTo(inside, 0),
            new Craft("minecraft:cobblestone_slab", 6),
            new Renovate(at, facing, "hip", 3, "", 0, true), new GoTo(inside, 0), beforeBed,
            new Craft("minecraft:white_bed", 1), new BuildHut(at, facing), new GoTo(inside, 0)), test -> {
            test.expect(!test.outcome.failed(), "could not install the bed later " + test.outcome);
            test.expect(context.getBlockState(new BlockPos(13, 2, 12)).isOf(Blocks.WHITE_BED)
                && context.getBlockState(new BlockPos(13, 2, 11)).isOf(Blocks.WHITE_BED), "missing real bed");
            test.expect(test.count(Items.WHITE_WOOL) == 0, "bed did not consume wool");
        });
    }

    private void buildAndImprove(TestContext context, String style, boolean slope, boolean canopy) {
        buildAndImprove(context, style, slope, canopy, false);
    }

    @GameTest(structure = ARENA, maxTicks = 12000, skyAccess = true, environment = ENV)
    public void framesLivingFlowersOnTheInsideEdgeOfAWideWorkshop(TestContext context) {
        buildAndImprove(context, "hip", false, false, true);
    }

    private void buildAndImprove(TestContext context, String style, boolean slope, boolean canopy, boolean flowers) {
        if (flowers) {
            for (int z : new int[]{10, 14}) {
                context.setBlockState(new BlockPos(9, 1, z), Blocks.GRASS_BLOCK);
                context.setBlockState(new BlockPos(9, 2, z), z == 10 ? Blocks.PINK_PETALS : Blocks.WILDFLOWERS);
            }
        }
        boolean narrow = slope && style.equals("gable");
        if (narrow) {
            // A one-block terrace between the house and the bank (1327140606).
            for (int z = 10; z <= 14; z++) {
                context.setBlockState(new BlockPos(9, 2, z), Blocks.GRASS_BLOCK);
                context.setBlockState(new BlockPos(8, 2, z), Blocks.DIRT);
                context.setBlockState(new BlockPos(8, 3, z), Blocks.GRASS_BLOCK);
            }
            context.setBlockState(new BlockPos(15, 2, 12), Blocks.CRAFTING_TABLE);
            context.setBlockState(new BlockPos(12, 2, 9), Blocks.CRAFTING_TABLE);
        }
        if (canopy) {
            context.setBlockState(new BlockPos(12, 7, 9), Blocks.OAK_LOG);
            // Back of the ridge below a tree in a natural world (1391611593).
            for (int x = 9; x <= 13; x++) for (int y = 5; y <= 8; y++) for (int z = 10; z <= 12; z++) {
                if (y == 5 && z > 10 || y == 6 && z == 12 && x > 11) continue;
                context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_LEAVES.getDefaultState()
                    .with(net.minecraft.block.LeavesBlock.DISTANCE, 1));
            }
        }
        if (slope && !narrow) {
            context.setBlockState(new BlockPos(12, 1, 16), Blocks.AIR);
            context.setBlockState(new BlockPos(12, 0, 16), Blocks.DIRT);
            context.setBlockState(new BlockPos(12, 5, 11), Blocks.OAK_LEAVES.getDefaultState()
                .with(net.minecraft.block.LeavesBlock.DISTANCE, 1));
            context.setBlockState(new BlockPos(11, 4, 15), Blocks.BEE_NEST.getDefaultState()
                .with(net.minecraft.state.property.Properties.HORIZONTAL_FACING, Direction.SOUTH));
            // A six-face pocket at the last post of the porch (1939588079).
            context.setBlockState(new BlockPos(8, 5, 16), Blocks.OAK_LOG);
            for (int x = 9; x <= 10; x++) for (int y = 4; y <= 5; y++) for (int z = 15; z <= 16; z++)
                context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_LEAVES.getDefaultState()
                    .with(net.minecraft.block.LeavesBlock.DISTANCE, 1));
        }
        int slabs = style.equals("gable") ? 12 : 6;
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.SPRUCE_LOG, 32)).give(new ItemStack(Items.COBBLESTONE, (slope && !narrow ? 32 : 33) + slabs / 2))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE, 2)).give(new ItemStack(Items.FURNACE)).give(new ItemStack(Items.TORCH, 3));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var direction = Direction.SOUTH;
        int span = narrow ? 1 : style.equals("gable") ? 3 : 4;
        her.run(inOrder(new BuildHut(at, direction),
                new Renovate(at, direction, style, 2, "", 0), new GoTo(inside, 0),
                new Craft("minecraft:cobblestone_slab", slabs),
                new Renovate(at, direction, style, 3, "", 0), new GoTo(inside, 0),
                new Renovate(at, direction, style, 4, "", 0), new GoTo(inside, 0),
                new BuildHut(at, direction), new GoTo(inside, 0),
                new Renovate(at, direction, style, 4, "right", span)), test -> {
            test.expect(!test.outcome.failed() && !test.outcome.progress(), "repair changed the finished house");
            var facts = test.outcome.facts();
            test.expect(facts.getAsJsonArray("houseBlocks").size() == 87, "missing part of the original shelter");
            var exterior = facts.getAsJsonArray("additions");
            if (flowers) {
                test.expect(context.getBlockState(new BlockPos(9, 2, 10)).isOf(Blocks.PINK_PETALS)
                    && context.getBlockState(new BlockPos(9, 2, 14)).isOf(Blocks.WILDFLOWERS), "flower bed lost");
                test.expect(exterior.asList().stream().anyMatch(row -> row.toString().equals("[5,1,0,4,\"wildflowers\"]"))
                    && exterior.asList().stream().anyMatch(row -> row.toString().equals("[5,0,0,4,\"grass_block\"]")),
                    "flower bed missing from the house survey");
                test.expect(context.getBlockState(new BlockPos(8, 2, 14)).isIn(BlockTags.PLANKS), "walkway cut in two");
                var flower = her.abs(9, 2, 10);
                OwnerBlocks.placed(flower);
                try {
                    test.expect(new Renovate(at, direction, style, 4, "right", span).start(test.body).failed(), "claimed a player garden");
                } finally { OwnerBlocks.removed(flower); }
            }
            test.expect(exterior.size() == facts.get("total").getAsInt(), "missing inspected additions");
            test.expect(exterior.asList().stream().anyMatch(row -> row.toString().equals("[" + (4 + span) + ",2,3,4,\"crafting_table\"]")),
                "workbench reported in the wrong local coordinates");
            test.expect(facts.get("stage").getAsInt() == 4 && facts.get("width").getAsInt() == span + 5, "wrong footprint");
            test.expect(context.getBlockState(new BlockPos(13, 2, 12)).isIn(BlockTags.BEDS), "bed lost");
            test.expect(context.getBlockState(new BlockPos(11, 2, 11)).isOf(Blocks.CHEST), "chest lost");
            test.expect(context.getBlockState(new BlockPos(12, 2, 14)).isIn(BlockTags.WOODEN_DOORS), "door lost");
            test.expect(context.getBlockState(new BlockPos(12, 6, 12)).isOf(style.equals("gable") ? Blocks.SPRUCE_LOG : Blocks.COBBLESTONE), "wrong ridge");
            test.expect(context.getBlockState(new BlockPos(10 - span, 3, 11)).isOf(Blocks.CRAFTING_TABLE), "no outdoor table");
            test.expect(OwnerBlocks.inHome(her.abs(10 - span, 3, 11)), "workshop protection shrank on repair");
            test.expect(test.body.getBlockPos().equals(inside), "not back inside");
            test.expect(test.body.hands.count(Items.COBBLESTONE) == (narrow ? 26 : style.equals("gable") ? 24 : 0), "wrong stone bill");
            test.expect(test.body.hands.count(Items.SPRUCE_LOG) == (style.equals("gable") ? 18 : 23), "wrong timber bill");
            test.expect(test.body.hands.count(Items.TORCH) == 0, "wrong lighting bill");
            test.expect(test.body.hands.count(Items.COBBLESTONE_SLAB) == 0, "unused slabs");
            test.expect(exterior.asList().stream().filter(row -> row.toString().contains("\"cobblestone_slab\"")).count() == slabs,
                "missing roof slabs");
            for (int x : new int[]{10, 14})
                test.expect(context.getBlockState(new BlockPos(x, 4, 16)).isOf(Blocks.TORCH), "doorway light missing");
            if (narrow) {
                var blocked = new Renovate(at, direction, style, 5, "right", 1).start(test.body);
                test.expect("invalid_home_design".equals(blocked.reason()), "sealed a one-wide passage");
                test.expect(context.getBlockState(new BlockPos(9, 5, 12)).isAir(), "no headroom to enter");
                test.expect(context.getBlockState(new BlockPos(8, 3, 12)).isOf(Blocks.GRASS_BLOCK), "dug away the bank");
                test.expect(context.getBlockState(new BlockPos(15, 2, 12)).isOf(Blocks.CRAFTING_TABLE), "old table lost");
            } else if (slope) {
                test.expect(context.getBlockState(new BlockPos(11, 4, 15)).isOf(Blocks.BEE_NEST), "nest damaged");
                test.expect(context.getBlockState(new BlockPos(11, 4, 16)).isAir(), "nest entrance blocked");
            }
        });
    }

    @GameTest(structure = ARENA, maxTicks = 12000, skyAccess = true, environment = ENV)
    public void reopensOnlyHerOwnRecordedTableInTheDoor(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.OAK_DOOR));
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) {
            context.setBlockState(new BlockPos(x, 4, z), Blocks.OAK_PLANKS);
            if (x == 10 || x == 14 || z == 10 || z == 14) for (int y = 2; y <= 3; y++)
                context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_PLANKS);
        }
        var table = new BlockPos(12, 2, 14);
        context.setBlockState(table, Blocks.CRAFTING_TABLE);
        context.setBlockState(table.up(), Blocks.AIR);
        context.setBlockState(new BlockPos(11, 2, 12), Blocks.CRAFTING_TABLE);
        var door = her.abs(12, 2, 14);
        OwnerBlocks.builtHome(her.abs(10, 0, 10), her.abs(14, 4, 16));
        var unchecked = new BuildHut(door.down(), Direction.SOUTH).start(her.body);
        her.expect("doorway_occupied".equals(unchecked.reason()), "no table receipt");
        OwnerBlocks.placed(door);
        try {
            var protectedTable = new BuildHut(door.down(), Direction.SOUTH, door).start(her.body);
            her.expect("site_has_owner_blocks".equals(protectedTable.reason()), "owner table not protected");
        } finally {
            OwnerBlocks.removed(door);
        }
        her.run(new BuildHut(null, null, door), test -> {
            test.expect(!test.outcome.failed(), "could not recover the door");
            test.expect(context.getBlockState(table).isIn(BlockTags.WOODEN_DOORS)
                && context.getBlockState(table.up()).isIn(BlockTags.WOODEN_DOORS), "no usable door");
            test.expect(context.getBlockState(new BlockPos(11, 2, 12)).isOf(Blocks.CRAFTING_TABLE), "indoor table lost");
        });
    }

    private void underminedHut(TestContext context, boolean protectedBank) {
        // 346148959: an emergency climb dislodged two sand blocks directly
        // under a wooden wall. Neither void has a face visible from inside.
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.OAK_PLANKS, 2))
            .give(new ItemStack(Items.RED_SAND, 2));
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) {
            context.setBlockState(new BlockPos(x, 4, z), Blocks.OAK_PLANKS);
            if (x == 12 && z == 14) continue;
            if (x == 10 || x == 14 || z == 10 || z == 14) for (int y = 2; y <= 3; y++)
                context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_PLANKS);
        }
        for (int z : new int[]{12, 13}) {
            context.setBlockState(new BlockPos(14, 1, z), Blocks.AIR);
            context.setBlockState(new BlockPos(14, 0, z), Blocks.AIR);
            context.setBlockState(new BlockPos(15, 0, z), Blocks.TERRACOTTA);
            context.setBlockState(new BlockPos(15, 1, z), Blocks.RED_SAND);
        }
        OwnerBlocks.builtHome(her.abs(10, 0, 10), her.abs(14, 4, 16));
        var bank = her.abs(15, 1, 12);
        if (protectedBank) OwnerBlocks.placed(bank);
        her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            try {
                if (protectedBank) {
                    test.expect("unfinished".equals(test.outcome.reason())
                        && test.outcome.facts().get("floorHoles").getAsInt() > 0, "reported a damaged floor as complete");
                } else {
                    test.expect(test.outcome.status() == Outcome.Status.OK, "no foundation repair");
                    for (int z : new int[]{12, 13}) test.expect(context.getBlockState(new BlockPos(14, 1, z))
                        .isOf(Blocks.OAK_PLANKS), "hole under wall at " + z);
                }
                for (int z : new int[]{12, 13}) test.expect(context.getBlockState(new BlockPos(15, 1, z))
                    .isOf(Blocks.RED_SAND), "bank not preserved");
            } finally {
                if (protectedBank) OwnerBlocks.removed(bank);
            }
        });
    }

    @GameTest(structure = ARENA, maxTicks = 3600, skyAccess = true, environment = SITES)
    public void restoresAnUnderminedFoundation(TestContext context) { underminedHut(context, false); }

    @GameTest(structure = ARENA, maxTicks = 3600, skyAccess = true, environment = SITES)
    public void refusesToLiftPlayerLandscaping(TestContext context) { underminedHut(context, true); }

    @GameTest(structure = ARENA, maxTicks = 1800, skyAccess = true, environment = ENV)
    public void prunesOnlyNaturalLeavesOnTheLastStepsHome(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 21));
        for (int x = 10; x <= 14; x++) for (int z = 8; z <= 16; z++) {
            context.setBlockState(new BlockPos(x, 1, z), Blocks.DIRT);
            for (int y = 2; y <= 4; y++)
                if (x == 10 || x == 14 || z == 8 || z == 12 || y == 4 || z > 12 && x != 12)
                    context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_PLANKS);
        }
        var door = Blocks.OAK_DOOR.getDefaultState().with(net.minecraft.block.DoorBlock.FACING, Direction.SOUTH);
        context.setBlockState(new BlockPos(12, 2, 12), door);
        context.setBlockState(new BlockPos(12, 3, 12), door.with(net.minecraft.block.DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        var at = her.abs(12, 2, 12);
        var first = new BlockPos(12, 3, 16);
        var leaf = Blocks.OAK_LEAVES.getDefaultState().with(net.minecraft.block.LeavesBlock.DISTANCE, 1);
        context.setBlockState(first, leaf);
        context.setBlockState(first.north(), leaf);
        // Keep each leaf supported independently. Otherwise the second
        // can decay on a random tick as soon as the first is removed.
        context.setBlockState(new BlockPos(11, 3, 16), Blocks.OAK_LOG);
        context.setBlockState(new BlockPos(11, 3, 15), Blocks.OAK_LOG);
        her.expect(new ReopenPath(at, Direction.SOUTH).start(her.body).failed(), "no recorded home here");
        OwnerBlocks.builtHome(her.abs(10, 0, 8), her.abs(14, 4, 14));
        OwnerBlocks.placed(her.abs(12, 3, 16));
        try {
            her.expect(new ReopenPath(at, Direction.SOUTH).start(her.body).failed(), "protected leaves");
        } finally { OwnerBlocks.removed(her.abs(12, 3, 16)); }
        context.setBlockState(first, leaf.with(net.minecraft.block.LeavesBlock.PERSISTENT, true));
        her.expect(new ReopenPath(at, Direction.SOUTH).start(her.body).failed(), "decorative hedge");
        context.setBlockState(first, leaf);
        her.run(new ReopenPath(at, Direction.SOUTH), test -> {
            test.expect(!test.outcome.failed() && test.outcome.facts().get("leaves").getAsInt() == 2, "path still blocked");
            test.expect(test.body.getBlockPos().equals(at.north(2)), "did not reach the interior");
            test.expect(context.getBlockState(first).isAir() && context.getBlockState(first.north()).isAir(), "obstruction");
            test.expect(context.getBlockState(new BlockPos(11, 3, 16)).isOf(Blocks.OAK_LOG)
                && context.getBlockState(new BlockPos(11, 3, 15)).isOf(Blocks.OAK_LOG), "tree cut down");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 6000, skyAccess = true, environment = ENV)
    public void buildsOnTheBankInsteadOfAnIceSheetWithHerFirstStack(TestContext context) {
        // A real start had 66 blocks. An apparently flat patch over open water
        // asked for 81, although the bank a few blocks away needed only 56.
        for (int x = 1; x <= 23; x++) for (int z = 1; z <= 23; z++) {
            var ground = new BlockPos(x, 8, z);
            context.setBlockState(ground.down(2), Blocks.STONE);
            context.setBlockState(ground.down(), Blocks.DIRT);
            context.setBlockState(ground, Blocks.GRASS_BLOCK);
        }
        for (int x = 8; x <= 16; x++) for (int z = 8; z <= 16; z++) {
            context.setBlockState(new BlockPos(x, 8, z), Blocks.ICE);
            context.setBlockState(new BlockPos(x, 7, z), Blocks.WATER);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 9, 12)).give(new ItemStack(Items.OAK_DOOR))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.COBBLESTONE, 2));
        context.waitAndRun(4, () -> {
            var world = context.getWorld();
            her.expect(BuildHut.findSite(world, her.abs(12, 9, 12), 0) == null, "selected ice over water");
            var site = BuildHut.findSite(world, her.abs(12, 9, 12), 8);
            her.expect(site != null && site[0].getY() == her.abs(12, 8, 12).getY(), "missed the nearby bank");
            her.run(new BuildHut(null, null), test -> {
                var facts = test.outcome.facts();
                test.expect(!test.outcome.failed() && facts.get("remaining").getAsInt() == 0 && facts.get("hasDoor").getAsBoolean(),
                    "did not finish on shore " + test.outcome);
                test.expect(BlockPos.stream(test.abs(8, 8, 8), test.abs(16, 8, 16))
                    .allMatch(pos -> world.getBlockState(pos).isOf(Blocks.ICE)), "changed the ice");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120, skyAccess = true, environment = ENV)
    public void siteLeavesTheOutdoorWorkbenchAlone(TestContext context) {
        var centre = context.getAbsolutePos(new BlockPos(12, 2, 12));
        context.setBlockState(new BlockPos(12, 2, 14), Blocks.CRAFTING_TABLE);
        if (BuildHut.findSite(context.getWorld(), centre, 0) != null) throw context.createError("selected a blocked doorway");
        context.setBlockState(new BlockPos(12, 2, 14), Blocks.AIR);
        if (BuildHut.findSite(context.getWorld(), centre, 0) == null) throw context.createError("unused site rejected");
        context.complete();
    }

    // 1904769886: the exterior of the wall over her chest drops two
    // levels to a dry river bank. The roof itself cannot be walked onto.
    @GameTest(structure = ARENA, maxTicks = 8500, skyAccess = true, environment = GRANARY)
    public void repairsOneLostEaveFromTheLowerBank(TestContext context) {
        for (int x = 10; x <= 17; x++) for (int z = 7; z <= 20; z++) for (int y = 2; y <= 3; y++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.TERRACOTTA);
        for (int z = 15; z <= 18; z++) context.setBlockState(new BlockPos(9, 2, z), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(12, 4, 18))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 32))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE)).give(new ItemStack(Items.FURNACE));
        var at = her.abs(12, 3, 14);
        var inside = her.abs(12, 4, 12);
        var gap = new BlockPos(10, 6, 11);
        var damage = new Skill() {
            int planks;
            @Override public String name() { return "wind"; }
            @Override public Outcome start(HerBody body) {
                planks = body.hands.count(Items.OAK_PLANKS);
                her.expect(context.getBlockState(gap).isOf(Blocks.OAK_PLANKS), "roof was never built");
                context.setBlockState(gap, Blocks.AIR);
                return Outcome.ok(true);
            }
            @Override public Outcome tick(HerBody body) { return Outcome.ok(false); }
        };
        her.run(inOrder(new BuildHut(at, Direction.SOUTH), new GoTo(inside, 0), damage,
            new BuildHut(at, Direction.SOUTH), new GoTo(inside, 0)), test -> {
            test.expect(!test.outcome.failed(), "unreachable eave");
            test.expect(context.getBlockState(gap).isOf(Blocks.OAK_PLANKS) && test.count(Items.OAK_PLANKS) == damage.planks - 1,
                "wrong roof repair");
            test.expect(context.getBlockState(new BlockPos(11, 4, 11)).isOf(Blocks.CHEST), "chest lost");
            test.expect(test.body.getBlockPos().equals(inside), "could not return from the bank");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 8000, skyAccess = true, environment = GUARD)
    public void leavesThroughTheBackWithoutOpeningAnOccupiedDoor(TestContext context) {
        occupiedDoor(context, EntityType.PILLAGER);
    }

    @GameTest(structure = ARENA, maxTicks = 8000, skyAccess = true, environment = GUARD)
    public void waitsForTheSkeletonToLoseSightThenUsesOnlyTheRear(TestContext context) {
        occupiedDoor(context, EntityType.SKELETON);
    }

    @GameTest(structure = ARENA, maxTicks = 8000, skyAccess = true, environment = GUARD)
    public void keepsTheFrontShutWhenADistantCreeperCutsOffTheField(TestContext context) {
        occupiedDoor(context, EntityType.CREEPER);
    }

    private void occupiedDoor(TestContext context, EntityType<? extends MobEntity> kind) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.OAK_DOOR, 3)).give(new ItemStack(Items.RED_BED)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE)).give(new ItemStack(Items.FURNACE))
            .give(new ItemStack(Items.COBBLESTONE, 24)).give(new ItemStack(Items.OAK_LOG, 8));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var front = at.up();
        var rear = front.north(4);
        var world = context.getWorld();
        var watched = kind == EntityType.CREEPER ? her.abs(22, 2, 23) : null;
        var guard = new Skill() {
            MobEntity mob;
            boolean opened;
            @Override public String name() { return "blockade"; }
            @Override public Outcome start(HerBody body) {
                mob = context.spawnMob(kind, watched == null ? new BlockPos(12, 2, 14) : new BlockPos(22, 2, 23));
                mob.setAiDisabled(true);
                if (watched != null) {
                    her.expect(mob.getBlockPos().equals(watched) && watched.getSquaredDistance(rear) >= 16 * 16,
                        "fixture needs a clear rear sill");
                    her.expect(new RearExit(front, Direction.SOUTH, true).start(body).failed(), "no sustained watch");
                    her.expect(new RearExit(front, Direction.SOUTH, true, watched.east()).start(body).failed(), "stale sighting");
                    mob.setTarget(body);
                    her.expect(new RearExit(front, Direction.SOUTH, true, watched).start(body).failed(), "already targeted");
                    mob.setTarget(null);
                }
                if (kind == EntityType.SKELETON) {
                    mob.setTarget(body);
                    her.expect(!RearExit.separated(body, mob), "targeting guard counted as safe indoors");
                    her.expect(new RearExit(front, Direction.SOUTH, true).start(body).failed(), "still targeting her");
                    mob.setTarget(null);
                    her.expect(RearExit.separated(body, mob), "closed front door missing from the scan");
                    var neighbour = context.spawnMob(net.minecraft.entity.EntityType.ZOMBIE, new BlockPos(11, 2, 16));
                    try {
                        her.expect(new RearExit(front, Direction.SOUTH, true).start(body).failed(), "another guard nearby");
                    } finally { neighbour.discard(); }
                }
                return tick(body);
            }
            @Override public Outcome tick(HerBody body) { return Outcome.ok(false); }
        };
        context.runAtEveryTick(() -> {
            var state = world.getBlockState(front);
            if (guard.mob != null && (!state.isIn(BlockTags.WOODEN_DOORS) || state.get(net.minecraft.block.DoorBlock.OPEN))) guard.opened = true;
        });
        her.run(inOrder(new BuildHut(at, Direction.SOUTH), new GoTo(inside, 0), guard,
            new RearExit(front, Direction.SOUTH, true, watched), new GoTo(inside, 0),
            new RearExit(front, Direction.SOUTH, false, watched), new GoTo(inside, 0),
            new BuildHut(at, Direction.SOUTH)), test -> {
            try {
                test.expect(!test.outcome.failed(), "no route via the rear door");
                test.expect(!guard.opened && test.count(Items.OAK_DOOR) == 1, "used the front door or wasted a door");
                test.expect(test.outcome.facts().get("holes").getAsInt() == 0, "treated back door as a hole");
                test.expect(!test.outcome.progress(), "repaired over the rear exit");
                test.expect(world.getBlockState(rear).isOf(Blocks.OAK_DOOR) && world.getBlockState(rear.up()).isOf(Blocks.OAK_DOOR)
                    && !world.getBlockState(rear).get(net.minecraft.block.DoorBlock.OPEN), "back door left open");
                test.expect(test.body.getBlockPos().equals(inside), "did not return to the same home");
            } finally {
                if (guard.mob != null) guard.mob.discard();
            }
        });
    }

    @GameTest(structure = ARENA, maxTicks = 8000, skyAccess = true, environment = GUARD)
    public void neverOpensAnUnsafeLaneAndResealsInterruptedWork(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.CRAFTING_TABLE));
        var front = her.abs(12, 2, 14);
        var rear = front.north(4);
        var world = context.getWorld();
        var check = new Skill() {
            net.minecraft.entity.mob.PillagerEntity mob;
            final RearExit exit = new RearExit(front, Direction.SOUTH, true);
            @Override public String name() { return "interrupted"; }
            private void refused(HerBody body, String why) {
                var attempt = new RearExit(front, Direction.SOUTH, true);
                var result = attempt.start(body);
                attempt.stop(body);
                her.expect(result.failed() && world.getBlockState(rear.up()).isOf(Blocks.OAK_PLANKS), why);
            }
            @Override public Outcome start(HerBody body) {
                mob = context.spawnMob(net.minecraft.entity.EntityType.PILLAGER, new BlockPos(12, 2, 14));
                mob.setAiDisabled(true);
                refused(body, "no spare door");
                her.give(new ItemStack(Items.OAK_DOOR));
                OwnerBlocks.placed(rear.up());
                try { refused(body, "owner wall"); } finally { OwnerBlocks.removed(rear.up()); }
                var lane = new BlockPos(12, 2, 8);
                context.setBlockState(lane, Blocks.WATER);
                try { refused(body, "water in exit lane"); } finally { context.setBlockState(lane, Blocks.AIR); }
                var second = context.spawnMob(net.minecraft.entity.EntityType.PILLAGER, new BlockPos(9, 2, 14));
                try { refused(body, "second threat"); } finally { second.discard(); }
                return exit.start(body);
            }
            @Override public Outcome tick(HerBody body) {
                var step = exit.tick(body);
                if (!step.running()) return step;
                if (!world.getBlockState(rear.up()).isAir()) return Outcome.RUNNING;
                exit.stop(body);
                return Outcome.ok(true);
            }
            @Override public void stop(HerBody body) {
                exit.stop(body);
                if (mob != null) mob.discard();
            }
        };
        her.run(inOrder(new BuildHut(front.down(), Direction.SOUTH), new GoTo(her.abs(12, 2, 12), 0), check), test -> {
            test.expect(!test.outcome.failed() && test.count(Items.OAK_DOOR) == 1, "used a door or never began digging");
            test.expect(world.getBlockState(rear).isOf(Blocks.OAK_PLANKS) && world.getBlockState(rear.up()).isOf(Blocks.OAK_PLANKS),
                "left a hole on cancellation");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 12000, skyAccess = true, environment = ENV)
    public void gabledHouseWithWorkshop(TestContext context) { buildAndImprove(context, "gable", false); }

    @GameTest(structure = ARENA, maxTicks = 12000, skyAccess = true, environment = ENV)
    public void hippedHouseWithWorkshop(TestContext context) { buildAndImprove(context, "hip", false); }

    @GameTest(structure = ARENA, maxTicks = 16000, skyAccess = true, environment = GRANARY)
    public void adobeTerraceKeepsAnAccessibleRoofAndACompactGallery(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.SPRUCE_LOG, 24)).give(new ItemStack(Items.COBBLESTONE, 12))
            .give(new ItemStack(Items.RED_TERRACOTTA, 12)).give(new ItemStack(Items.TERRACOTTA, 16))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE, 2)).give(new ItemStack(Items.FURNACE)).give(new ItemStack(Items.TORCH, 5))
            .give(new ItemStack(Items.BARREL)).give(new ItemStack(Items.OAK_FENCE, 3));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var roof = her.abs(12, 5, 12);
        var facing = Direction.SOUTH;
        her.run(inOrder(new BuildHut(at, facing),
            new Renovate(at, facing, "terrace", 2, "", 0), new GoTo(inside, 0),
            new Renovate(at, facing, "terrace", 3, "", 0), new GoTo(inside, 0),
            new Renovate(at, facing, "terrace", 4, "", 0), new GoTo(inside, 0),
            new Renovate(at, facing, "terrace", 5, "right", 2),
            new GoTo(roof, 0), new GoTo(inside, 0),
            new Renovate(at, facing, "terrace", 5, "right", 2)), test -> {
            test.expect(!test.outcome.failed() && !test.outcome.progress(), "failed to complete and recheck the sun deck");
            var facts = test.outcome.facts();
            test.expect(facts.get("stage").getAsInt() == 5 && facts.get("width").getAsInt() == 7
                && facts.get("depth").getAsInt() == 7, "wrong footprint");
            test.expect(facts.getAsJsonArray("additions").asList().stream()
                .filter(part -> part.toString().contains("terracotta")).count() == 28, "wrong terracotta count");
            test.expect(test.count(Items.TERRACOTTA) + test.count(Items.RED_TERRACOTTA) == 0, "materials left over");
            test.expect(test.count(Items.TORCH) == 0 && context.getBlockState(new BlockPos(11, 6, 10)).isOf(Blocks.TORCH)
                && context.getBlockState(new BlockPos(13, 6, 10)).isOf(Blocks.TORCH), "unlit terrace");
            test.expect(context.getBlockState(new BlockPos(8, 3, 13)).isOf(Blocks.BARREL), "missing barrel");
            test.expect(context.getBlockState(new BlockPos(12, 5, 12)).isAir(), "terrace filled in");
            test.expect(test.body.getBlockPos().equals(inside), "could not get home from the roof");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 100, skyAccess = true, environment = GRANARY)
    public void leavesTheOwnersPlantInTheBedSpaceAlone(TestContext context) {
        leavesDecorations(context, Blocks.DEAD_BUSH);
    }

    @GameTest(structure = ARENA, maxTicks = 100, skyAccess = true, environment = ADOBE)
    public void leavesTheOwnersLitterInTheBedSpaceAlone(TestContext context) {
        leavesDecorations(context, Blocks.LEAF_LITTER);
    }

    private void leavesDecorations(TestContext context, net.minecraft.block.Block cover) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        var plant = new BlockPos(13, 2, 11);
        context.setBlockState(plant.down(), Blocks.DIRT);
        context.setBlockState(plant, cover);
        var owned = context.getAbsolutePos(plant);
        OwnerBlocks.placed(owned);
        her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            OwnerBlocks.removed(owned);
            test.expect("site_has_owner_blocks".equals(test.outcome.reason())
                && context.getBlockState(plant).isOf(cover), "cleared a player-owned plant");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 8500, skyAccess = true, environment = ADOBE)
    public void finishesTheAdobeEavesWithNoSparePlanksAndKeepsTheTwoLogsForBedAndMeals(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE)).give(new ItemStack(Items.FURNACE));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var facing = Direction.SOUTH;
        var desert = new Skill() {
            @Override public String name() { return "porch_stock"; }
            @Override public Outcome start(HerBody body) {
                body.getInventory().clear();
                her.give(new ItemStack(Items.OAK_LOG, 2)).give(new ItemStack(Items.COBBLESTONE))
                    .give(new ItemStack(Items.ORANGE_TERRACOTTA, 12));
                var shortOrder = new Renovate(at, facing, "terrace", 2, "", 0, true).start(body);
                her.expect("renovation_supplies".equals(shortOrder.reason()) && shortOrder.facts().get("placed").getAsInt() == 0
                    && her.count(Items.ORANGE_TERRACOTTA) == 12, "began without the final pair of eaves");
                her.give(new ItemStack(Items.ORANGE_TERRACOTTA, 2));
                return Outcome.ok(false);
            }
            @Override public Outcome tick(HerBody body) { return Outcome.ok(false); }
        };
        her.run(inOrder(new BuildHut(at, facing), new GoTo(inside, 0), desert,
            new Renovate(at, facing, "terrace", 2, "", 0, true), new GoTo(inside, 0),
            new Renovate(at, facing, "terrace", 2, "", 0, true)), test -> {
            test.expect(!test.outcome.failed() && !test.outcome.progress(), "porch did not survive inspection");
            test.expect(test.outcome.facts().get("stage").getAsInt() == 2 && test.count(Items.ORANGE_TERRACOTTA) == 0,
                "did not finish the clay porch");
            for (int x : new int[]{11, 13}) test.expect(context.getBlockState(new BlockPos(x, 4, 15))
                .isOf(Blocks.ORANGE_TERRACOTTA), "eave missing");
            test.expect(test.count(Items.OAK_LOG) == 2 && test.count(Items.COBBLESTONE) == 1, "took emergency stock");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 10500, skyAccess = true, environment = ADOBE)
    public void usesLocalClayForThePorchAndRoofWhenTimberAndStoneAreScarce(TestContext context) {
        clayHouse(context, Blocks.DEAD_BUSH, Blocks.SHORT_GRASS);
    }

    @GameTest(structure = ARENA, maxTicks = 10500, skyAccess = true, environment = ADOBE)
    public void clearsLeafLitterFromTheBedBeforeInspectingTheHouse(TestContext context) {
        clayHouse(context, Blocks.LEAF_LITTER, Blocks.LEAF_LITTER);
    }

    @GameTest(structure = ARENA, maxTicks = 10500, skyAccess = true, environment = ADOBE)
    public void makesRoomForABedUnderAnExistingSnowRoof(TestContext context) {
        clayHouse(context, Blocks.SNOW, Blocks.SNOW);
    }

    @GameTest(structure = ARENA, maxTicks = 6000, skyAccess = true)
    public void clearsTallGrassFromTheBedAndHerSpotBeforeLayingTheBed(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 20))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.CHEST)).give(new ItemStack(Items.CRAFTING_TABLE));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var facing = Direction.SOUTH;
        // A hut built over tall grass kept it at the head of the bed and where
        // she stands to lay it. Every later try failed with no_place_to_stand.
        var overgrown = new Skill() {
            @Override public String name() { return "overgrown"; }
            @Override public Outcome start(HerBody body) {
                for (var pos : new BlockPos[]{new BlockPos(13, 2, 11), new BlockPos(13, 2, 13)}) {
                    context.setBlockState(pos.down(), Blocks.DIRT);
                    var grass = Blocks.TALL_GRASS.getDefaultState();
                    context.setBlockState(pos, grass.with(TallPlantBlock.HALF, DoubleBlockHalf.LOWER));
                    context.setBlockState(pos.up(), grass.with(TallPlantBlock.HALF, DoubleBlockHalf.UPPER));
                }
                her.give(new ItemStack(Items.WHITE_BED));
                return Outcome.ok(false);
            }
            @Override public Outcome tick(HerBody body) { return Outcome.ok(false); }
        };
        her.run(inOrder(new BuildHut(at, facing), new GoTo(inside, 0), overgrown, new BuildHut(at, facing)), test -> {
            test.expect(context.getBlockState(new BlockPos(13, 2, 12)).isIn(BlockTags.BEDS), "no bed: " + test.outcome.facts());
            test.expect(test.count(Items.WHITE_BED) == 0, "bed still in hand");
        });
    }

    private void clayHouse(TestContext context, Block footCover, Block headCover) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.OAK_LOG, 2)).give(new ItemStack(Items.COBBLESTONE))
            .give(new ItemStack(Items.ORANGE_TERRACOTTA, 12)).give(new ItemStack(Items.TERRACOTTA, 21))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.WHITE_WOOL, 3)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE)).give(new ItemStack(Items.FURNACE)).give(new ItemStack(Items.TORCH, 5));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var facing = Direction.SOUTH;
        // 1553755893: an earlier hut kept a dead bush and grass where the bed
        // should go. Put both back in a finished shell, then do a normal check.
        var oldFloor = new Skill() {
            @Override public String name() { return "old_floor"; }
            @Override public Outcome start(HerBody body) {
                for (int z : new int[]{11, 12}) context.setBlockState(new BlockPos(13, 1, z), Blocks.DIRT);
                context.setBlockState(new BlockPos(13, 2, 12), footCover);
                context.setBlockState(new BlockPos(13, 2, 11), headCover);
                context.setBlockState(new BlockPos(13, 2, 13), Blocks.LEAF_LITTER);
                return Outcome.ok(false);
            }
            @Override public Outcome tick(HerBody body) { return Outcome.ok(false); }
        };
        her.run(inOrder(new BuildHut(at, facing), new GoTo(inside, 0), oldFloor,
            new BuildHut(at, facing), new GoTo(inside, 0),
            new Renovate(at, facing, "terrace", 2, "", 0, true), new GoTo(inside, 0),
            new Renovate(at, facing, "terrace", 3, "", 0, true), new GoTo(inside, 0),
            new Craft("minecraft:white_bed", 1), new BuildHut(at, facing), new GoTo(inside, 0),
            new Renovate(at, facing, "terrace", 3, "", 0)), test -> {
            test.expect(!test.outcome.failed() && !test.outcome.progress(), "could not recheck the clay terrace");
            test.expect(test.outcome.facts().get("stage").getAsInt() == 3, "terrace not finished");
            test.expect(test.count(Items.OAK_LOG) == 2 && test.count(Items.COBBLESTONE) == 1, "used up the emergency reserve");
            test.expect(test.count(Items.ORANGE_TERRACOTTA) + test.count(Items.TERRACOTTA) == 0, "wrong clay bill");
            test.expect(context.getBlockState(new BlockPos(13, 2, 12)).isOf(Blocks.WHITE_BED), "lost space for the bed");
            test.expect(context.getBlockState(new BlockPos(13, 2, 13)).isOf(Blocks.LEAF_LITTER), "swept the whole hut");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 15000, skyAccess = true, environment = GRANARY)
    public void finishesAGlassGranaryAfterTheWorkshop(TestContext context) { granary(context, true); }

    @GameTest(structure = ARENA, maxTicks = 15000, skyAccess = true, environment = GRANARY)
    public void buildsAWoodenLatticeWithoutSand(TestContext context) { granary(context, false); }

    @GameTest(structure = ARENA, maxTicks = 400, environment = GRANARY)
    public void leavesRoomForBreadInHerOwnSingleChest(TestContext context) {
        var pos = new BlockPos(5, 2, 7);
        context.setBlockState(pos, Blocks.CHEST);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5)).give(new ItemStack(Items.WHEAT, 64))
            .give(new ItemStack(Items.WHEAT_SEEDS, 52)).give(new ItemStack(Items.DIAMOND));
        var chest = her.abs(5, 2, 7);
        var put = ChestSkill.grainChest(chest, false, s -> s.isOf(Items.WHEAT), 128);
        her.expect(put.start(her.body).failed(), "outside home");
        OwnerBlocks.builtHome(chest.add(-2, -1, -2), chest.add(2, 3, 2));
        OwnerBlocks.placed(chest);
        try { her.expect(put.start(her.body).failed(), "used an owner's chest"); }
        finally { OwnerBlocks.removed(chest); }
        var storage = context.getBlockEntity(pos, net.minecraft.block.entity.ChestBlockEntity.class);
        for (int i = 0; i < 24; i++) storage.setStack(i, new ItemStack(Items.COBBLESTONE, 64));
        storage.setStack(24, new ItemStack(Items.BREAD, 12));
        her.run(inOrder(ChestSkill.grainChest(chest, false, s -> s.isOf(Items.DIAMOND), 1), put,
                ChestSkill.grainChest(chest, false, s -> s.isOf(Items.WHEAT_SEEDS), 20),
                ChestSkill.grainChest(chest, true, s -> s.isOf(Items.WHEAT), 3)), test -> {
            test.expect(test.count(Items.WHEAT) == 3 && test.count(Items.WHEAT_SEEDS) == 52
                && test.count(Items.DIAMOND) == 1, "unexpected transfer " + test.outcome);
            test.expect(storage.count(Items.WHEAT) == 61 && storage.count(Items.BREAD) == 12
                && storage.getStack(26).isEmpty(), "didn't leave a slot");
            var facts = test.outcome.facts();
            test.expect(facts.get("wheat").getAsInt() == 61 && facts.get("seeds").getAsInt() == 0, "bad stock " + facts);
        });
    }

    @GameTest(structure = ARENA, maxTicks = 400, environment = GRANARY)
    public void onlyTransfersGrainAtTheHouseholdBarrel(TestContext context) {
        var pos = new BlockPos(10, 2, 8);
        context.setBlockState(pos, Blocks.BARREL);
        context.setBlockState(pos.up(), Blocks.OAK_FENCE);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5))
            .give(new ItemStack(Items.DIAMOND)).give(new ItemStack(Items.WHEAT, 37))
            .give(new ItemStack(Items.WHEAT_SEEDS, 52));
        var barrel = her.abs(10, 2, 8);
        var wheat = ChestSkill.grain(barrel, false, stack -> stack.isOf(Items.WHEAT), 13);
        her.expect(wheat.start(her.body).failed(), "used a barrel outside her house");
        OwnerBlocks.builtHome(barrel.add(-2, -1, -2), barrel.add(2, 3, 2));
        OwnerBlocks.placed(barrel);
        try { her.expect(wheat.start(her.body).failed(), "used an owner's barrel"); }
        finally { OwnerBlocks.removed(barrel); }
        her.expect(new ChestSkill(barrel, true, s -> true, 1).start(her.body).failed(), "normal requests gained barrel access");
        her.run(inOrder(wheat, ChestSkill.grain(barrel, false, s -> s.isOf(Items.WHEAT_SEEDS), 20),
                ChestSkill.grain(barrel, false, s -> s.isOf(Items.DIAMOND), 1),
                ChestSkill.grain(barrel, true, s -> s.isOf(Items.WHEAT), 3)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.WHEAT) == 27
                && test.count(Items.WHEAT_SEEDS) == 32 && test.count(Items.DIAMOND) == 1, "bad harvest transfer " + test.outcome);
            var storage = context.getBlockEntity(pos, net.minecraft.block.entity.BarrelBlockEntity.class);
            test.expect(storage.count(Items.WHEAT) == 10 && storage.count(Items.WHEAT_SEEDS) == 20, "real amounts differ");
            var facts = test.outcome.facts();
            test.expect(facts.get("moved").getAsInt() == 3 && facts.get("wheat").getAsInt() == 10
                && facts.get("seeds").getAsInt() == 20, "stale stock " + facts);
        });
    }

    @GameTest(structure = ARENA, maxTicks = 5500, skyAccess = true, environment = "deskpet-gametest:lamps")
    public void lightsABedlessHutAndKeepsTheWallLightThroughRepairs(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.CRAFTING_TABLE))
            .give(new ItemStack(Items.CHARCOAL)).give(new ItemStack(Items.STICK));
        var site = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var face = Direction.SOUTH;
        her.expect(new LightHut(site, face).start(her.body).failed(), "accepted an unbuilt site");
        var bed = new Skill() {
            @Override public String name() { return "bring_bed"; }
            @Override public Outcome start(HerBody body) {
                her.expect(her.count(Items.TORCH) == 3, "did not pay for lighting");
                her.give(new ItemStack(Items.RED_BED));
                return Outcome.ok(true);
            }
            @Override public Outcome tick(HerBody body) { throw new AssertionError(); }
        };
        her.run(inOrder(new BuildHut(site, face), new GoTo(inside, 0),
            new Craft("minecraft:torch", 4, true), new LightHut(site, face), bed,
            new BuildHut(site, face), new GoTo(inside, 0), new LightHut(site, face)), test -> {
            test.expect(!test.outcome.failed() && !test.outcome.progress(), "second inspection " + test.outcome);
            test.expect(test.count(Items.TORCH) == 3 && test.count(Items.RED_BED) == 0, "spent twice or blocked the bed");
            var facts = test.outcome.facts();
            test.expect(facts.get("minBlockLight").getAsInt() > 0 && facts.get("checked").getAsInt() >= 4, "unlit floor " + facts);
            for (int x = 11; x <= 13; x++) for (int z = 11; z <= 13; z++) {
                var cell = her.abs(x, 2, z);
                if (context.getWorld().isAir(cell))
                    test.expect(context.getWorld().getLightLevel(net.minecraft.world.LightType.BLOCK, cell) >= 8, "unlit cell " + cell);
            }
            var protectedWall = her.abs(10, 3, 12);
            OwnerBlocks.placed(protectedWall);
            try {
                test.expect(new LightHut(site, face).start(test.body).failed(), "ignored player work");
            } finally { OwnerBlocks.removed(protectedWall); }
        });
    }

    @GameTest(structure = ARENA, maxTicks = 7500, skyAccess = true, environment = ADOBE)
    public void weavesARunnerThenUsesTheDoorAndChestAndRechecksTheBed(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED))
            .give(new ItemStack(Items.CHEST)).give(new ItemStack(Items.CRAFTING_TABLE)).give(new ItemStack(Items.FURNACE))
            .give(new ItemStack(Items.BROWN_WOOL, 2)).give(new ItemStack(Items.BREAD, 4));
        var site = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var chest = her.abs(11, 2, 11);
        var face = Direction.SOUTH;
        var rug = "minecraft:brown_carpet";
        her.run(inOrder(new BuildHut(site, face), new GoTo(inside, 0),
            new Craft(rug, 3, true), new LayRug(site, face, rug),
            new GoTo(her.abs(12, 2, 18), 0), new GoTo(inside, 0),
            new ChestSkill(chest, false, s -> s.isOf(Items.BREAD), 2, true),
            new ChestSkill(chest, true, s -> s.isOf(Items.BREAD), 1, true),
            new BuildHut(site, face), new GoTo(inside, 0), new LayRug(site, face, rug)), test -> {
            test.expect(!test.outcome.failed() && !test.outcome.progress(), "rug did not survive a round trip");
            test.expect(test.count(Items.BREAD) == 3, "could not use chest from rug");
            test.expect(test.count(Items.BROWN_WOOL) == 0 && test.count(Items.BROWN_CARPET) == 1, "wrong rug cost");
            test.expect(test.outcome.facts().getAsJsonArray("houseBlocks").asList().stream()
                .filter(b -> b.toString().contains("brown_carpet")).count() == 2, "bad rug survey");
            test.expect(context.getBlockState(new BlockPos(12, 2, 11)).isAir()
                && context.getBlockState(new BlockPos(13, 2, 11)).isIn(BlockTags.BEDS)
                && context.getBlockState(new BlockPos(12, 2, 14)).isIn(BlockTags.WOODEN_DOORS), "blocked bed or door");
            test.expect(test.body.getBlockPos().equals(inside), "could not come home");
            var entry = her.abs(12, 2, 13);
            OwnerBlocks.placed(entry);
            var refuses = new LayRug(site, face, rug).start(test.body);
            OwnerBlocks.removed(entry);
            test.expect(refuses.failed() && test.count(Items.BROWN_CARPET) == 1, "ignored owner's decoration");
            test.expect(new LayRug(site, face, "minecraft:oak_planks").start(test.body).failed(), "accepted a solid rug");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 500, skyAccess = true, environment = GUARD)
    public void thinRugFitsUnderTheHutCeilingButThickerBlocksStillDoNot(TestContext context) {
        var pos = new BlockPos(11, 2, 10);
        var here = context.getAbsolutePos(pos);
        context.setBlockState(pos.up(2), Blocks.OAK_PLANKS);
        context.setBlockState(pos, Blocks.OAK_SLAB);
        context.assertTrue(!dev.deskpet.minecraft.life.Navigator.canStand(context.getWorld(), here), net.minecraft.text.Text.literal("slab inside a low roof"));
        context.setBlockState(pos, Blocks.RED_CARPET);
        context.assertTrue(dev.deskpet.minecraft.life.Navigator.canStand(context.getWorld(), here), net.minecraft.text.Text.literal("carpet blocks the aisle"));
        context.setBlockState(pos.up(), Blocks.GLASS);
        context.assertTrue(!dev.deskpet.minecraft.life.Navigator.canStand(context.getWorld(), here), net.minecraft.text.Text.literal("no headroom"));
        context.complete();
    }

    private void granary(TestContext context, boolean glass) {
        String style = glass ? "hip" : "gable";
        int span = glass ? 4 : 3;
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.OAK_PLANKS, 32)).give(new ItemStack(Items.SPRUCE_LOG, 32))
            .give(new ItemStack(Items.COBBLESTONE, 44)).give(new ItemStack(Items.OAK_DOOR))
            .give(new ItemStack(Items.RED_BED)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE, 2)).give(new ItemStack(Items.FURNACE))
            .give(new ItemStack(Items.TORCH, 3)).give(new ItemStack(Items.STICK, 4));
        if (glass) her.give(new ItemStack(Items.GLASS, 3));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        var facing = Direction.SOUTH;
        var finish = new Renovate(at, facing, style, 5, "right", span);
        her.run(inOrder(new BuildHut(at, facing),
                new Renovate(at, facing, style, 2, "", 0), new GoTo(inside, 0),
                new Craft("minecraft:cobblestone_slab", glass ? 6 : 12),
                new Renovate(at, facing, style, 3, "", 0), new GoTo(inside, 0),
                new Renovate(at, facing, style, 4, "right", span), new GoTo(inside, 0),
                new Craft("minecraft:oak_slab", 6), new Craft("minecraft:barrel", 1),
                glass ? new GoTo(inside, 0) : new Craft("minecraft:oak_fence", 3), finish), test -> {
            var outcome = test.outcome;
            var blocked = outcome.facts().getAsJsonArray("obstacle");
            var issue = blocked == null ? at : new BlockPos(blocked.get(0).getAsInt(), blocked.get(1).getAsInt(), blocked.get(2).getAsInt());
            test.expect(outcome.status() == Outcome.Status.OK && outcome.facts().get("stage").getAsInt() == 5,
                "granary not completed " + outcome.reason() + " " + blocked + " " + context.getWorld().getBlockState(issue)
                + " owner=" + OwnerBlocks.isOwners(issue));
            var barrel = new BlockPos(10 - span, 3, 13);
            test.expect(test.count(Items.BARREL) == 0 && context.getBlockState(barrel).isOf(Blocks.BARREL), "no barrel");
            test.expect(context.getBlockState(barrel.up()).isOf(glass ? Blocks.GLASS : Blocks.OAK_FENCE), "window missing");
            test.expect(context.getBlockState(barrel.north().up()).isOf(glass ? Blocks.GLASS : Blocks.OAK_FENCE), "window short");
            test.expect(context.getBlockState(barrel.north()).isOf(glass ? Blocks.GLASS : Blocks.SPRUCE_LOG), "wrong sill");
            test.expect(context.getBlockState(new BlockPos(11, 2, 11)).isOf(Blocks.CHEST)
                && context.getBlockState(new BlockPos(13, 2, 12)).isIn(BlockTags.BEDS), "original hut damaged");
            test.expect(outcome.facts().getAsJsonArray("additions").asList().stream().anyMatch(b ->
                b.toString().equals("[" + (4 + span) + ",2,1,5,\"barrel\"]")), "missing barrel in survey");
            var again = new Renovate(at, facing, style, 5, "right", span).start(test.body);
            test.expect(again.status() == Outcome.Status.OK && !again.progress(), "duplicated the granary");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 12000, skyAccess = true, environment = SITES)
    public void finishesARidgeUnderACanopy(TestContext context) { buildAndImprove(context, "hip", false, true); }

    @GameTest(structure = ARENA, maxTicks = 9000, skyAccess = true, environment = SITES)
    public void keepsTheFirstWorkbenchOpenInThePorchFloor(TestContext context) {
        // Downhill site (124435425), first workbench at local (3,0,-2).
        var bench = new BlockPos(11, 1, 16);
        context.setBlockState(bench, Blocks.CRAFTING_TABLE);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.BIRCH_PLANKS, 64)).give(new ItemStack(Items.BIRCH_PLANKS, 64))
            .give(new ItemStack(Items.BIRCH_LOG, 12)).give(new ItemStack(Items.COBBLESTONE, 32))
            .give(new ItemStack(Items.BIRCH_DOOR)).give(new ItemStack(Items.WHITE_BED))
            .give(new ItemStack(Items.COBBLESTONE_SLAB, 6)).give(new ItemStack(Items.TORCH, 2));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        her.run(inOrder(new BuildHut(at, Direction.SOUTH),
                new Renovate(at, Direction.SOUTH, "hip", 2, "", 0), new GoTo(inside, 0),
                new Renovate(at, Direction.SOUTH, "hip", 3, "", 0), new GoTo(inside, 0)), test -> {
            test.expect(!test.outcome.failed(), "bench blocked the porch " + test.outcome);
            test.expect(context.getBlockState(bench).isOf(Blocks.CRAFTING_TABLE), "workbench removed");
            test.expect(context.getBlockState(bench.up()).isAir(), "workbench covered");
            test.expect(context.getBlockState(new BlockPos(13, 2, 16)).isOf(Blocks.COBBLESTONE), "other stair missing");
            test.expect(test.body.getBlockPos().equals(inside), "could not get back in");
            var table = her.abs(11, 1, 16);
            OwnerBlocks.placed(table);
            try {
                var result = new Renovate(at, Direction.SOUTH, "hip", 3, "", 0).start(test.body);
                test.expect(result.failed(), "included a protected workbench");
            } finally { OwnerBlocks.removed(table); }
        });
    }

    @GameTest(structure = ARENA, maxTicks = 9000, skyAccess = true, environment = SITES)
    public void climbsThePorchWithLeavesAboveTheFirstStep(TestContext context) {
        // Birch crown over the approach (870032930). The first missing ridge block at
        // the back has no leaves around it, but the front steps have no jump clearance.
        var leaf = Blocks.BIRCH_LEAVES.getDefaultState().with(net.minecraft.block.LeavesBlock.DISTANCE, 1);
        for (int x = 1; x <= 5; x++) {
            context.setBlockState(new BlockPos(14 - x, 4, 17), leaf);
            for (int z = 14; z <= 17; z++) {
                if (x != 3 || z != 16) context.setBlockState(new BlockPos(14 - x, 5, z), leaf);
                if (x >= 2 && z > 14 && (x != 4 || z != 15)) context.setBlockState(new BlockPos(14 - x, 6, z), leaf);
            }
        }
        var trunk = new BlockPos(11, 6, 16);
        context.setBlockState(trunk, Blocks.BIRCH_LOG);
        var kept = new BlockPos(9, 5, 16);
        context.setBlockState(kept, leaf.with(net.minecraft.block.LeavesBlock.PERSISTENT, true));
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.BIRCH_PLANKS, 64)).give(new ItemStack(Items.BIRCH_PLANKS, 64))
            .give(new ItemStack(Items.BIRCH_LOG, 12)).give(new ItemStack(Items.COBBLESTONE, 32))
            .give(new ItemStack(Items.BIRCH_DOOR)).give(new ItemStack(Items.WHITE_BED))
            .give(new ItemStack(Items.COBBLESTONE_SLAB, 6)).give(new ItemStack(Items.TORCH, 2));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        her.run(inOrder(new BuildHut(at, Direction.SOUTH),
                new Renovate(at, Direction.SOUTH, "hip", 2, "", 0), new GoTo(inside, 0),
                new Renovate(at, Direction.SOUTH, "hip", 3, "", 0), new GoTo(inside, 0)), test -> {
            test.expect(!test.outcome.failed(), "blocked steps " + test.outcome);
            test.expect(context.getBlockState(new BlockPos(12, 5, 11)).isOf(Blocks.BIRCH_PLANKS), "missing ridge");
            test.expect(context.getBlockState(trunk).isOf(Blocks.BIRCH_LOG), "tree removed");
            test.expect(context.getBlockState(kept).isOf(Blocks.BIRCH_LEAVES), "persistent leaf removed");
            test.expect(test.body.getBlockPos().equals(inside), "could not get back in");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 12000, skyAccess = true, environment = SITES)
    public void fitsASmallWorkGalleryOnABank(TestContext context) { buildAndImprove(context, "gable", true); }

    @GameTest(structure = ARENA, maxTicks = 12000, skyAccess = true, environment = SITES)
    public void roofWithADownhillStepAndOverhangingLeaves(TestContext context) { buildAndImprove(context, "hip", true); }

    @GameTest(structure = ARENA, maxTicks = 7000, skyAccess = true, environment = SITES)
    public void buildsSnowPorchAroundAReplantedSapling(TestContext context) {
        // Cold starts 201324950 and 753289885. The seedling is on the inner bench.
        var tree = new BlockPos(11, 2, 16);
        var snow = new BlockPos(12, 1, 16);
        var drift = new BlockPos(10, 2, 16);
        context.setBlockState(tree.down(), Blocks.DIRT);
        context.setBlockState(tree, Blocks.SPRUCE_SAPLING);
        context.setBlockState(snow, Blocks.SNOW_BLOCK);
        context.setBlockState(drift, Blocks.POWDER_SNOW);
        context.setBlockState(new BlockPos(13, 2, 16), Blocks.SNOW_BLOCK);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.SPRUCE_LOG, 24)).give(new ItemStack(Items.COBBLESTONE, 32))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED))
            .give(new ItemStack(Items.COBBLESTONE_SLAB, 12)).give(new ItemStack(Items.TORCH, 2));
        var at = her.abs(12, 1, 14);
        var inside = her.abs(12, 2, 12);
        her.run(inOrder(new BuildHut(at, Direction.SOUTH),
                new Renovate(at, Direction.SOUTH, "gable", 2, "", 0), new GoTo(inside, 0),
                new Renovate(at, Direction.SOUTH, "gable", 3, "", 0), new GoTo(inside, 0)), test -> {
            test.expect(!test.outcome.failed(), "snow porch blocked " + test.outcome);
            test.expect(context.getBlockState(tree).isOf(Blocks.SPRUCE_SAPLING), "sapling removed");
            test.expect(context.getBlockState(snow).isOf(Blocks.SNOW_BLOCK), "solid snow removed");
            test.expect(context.getBlockState(drift).isOf(Blocks.COBBLESTONE), "powder under a post");
            test.expect(context.getBlockState(new BlockPos(10, 4, 16)).isOf(Blocks.TORCH), "lamp absent");
            test.expect(test.body.getBlockPos().equals(inside), "entrance blocked");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 5000, skyAccess = true, environment = ENV)
    public void refusesToStartWithoutSuppliesOrOverPlayerProperty(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20))
            .give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.WHITE_BED));
        var at = her.abs(12, 1, 14);
        var direction = Direction.SOUTH;
        her.run(new BuildHut(at, direction), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "no starter hut");
            var shortage = new Renovate(at, direction, "hip", 2, "", 0).start(test.body);
            test.expect(shortage.failed() && "material".equals(shortage.kind())
                && shortage.facts().getAsJsonObject("needs").get("stone").getAsInt() == 10
                && shortage.facts().get("placed").getAsInt() == 0, "missing material not reported");
            var site = at.south(2).east(2).up();
            OwnerBlocks.placed(site);
            try {
                var blocked = new Renovate(at, direction, "hip", 2, "", 0).start(test.body);
                test.expect("addition_obstructed".equals(blocked.reason()), "owner placement ignored");
            } finally {
                OwnerBlocks.removed(site);
            }
            var skipped = new Renovate(at, direction, "gable", 4, "", 0).start(test.body);
            test.expect("earlier_phase_missing".equals(skipped.reason()), "phase skipped");
            test.expect(test.body.getWorld().isAir(site), "surprise construction");
        });
    }
}
