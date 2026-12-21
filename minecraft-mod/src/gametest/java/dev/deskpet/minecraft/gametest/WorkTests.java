package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.skills.GoTo;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.life.skills.ChestSkill;
import dev.deskpet.minecraft.life.skills.ChopTree;
import dev.deskpet.minecraft.life.skills.Collect;
import dev.deskpet.minecraft.life.skills.Compost;
import dev.deskpet.minecraft.life.skills.SeedGarden;
import dev.deskpet.minecraft.life.skills.Forage;
import dev.deskpet.minecraft.life.skills.Craft;
import dev.deskpet.minecraft.life.skills.Farm;
import dev.deskpet.minecraft.life.skills.GardenFarm;
import dev.deskpet.minecraft.life.skills.Hunt;
import dev.deskpet.minecraft.life.skills.GatherString;
import dev.deskpet.minecraft.life.skills.Mine;
import dev.deskpet.minecraft.life.skills.ProspectIron;
import dev.deskpet.minecraft.life.skills.StationSurvey;
import dev.deskpet.minecraft.life.skills.Place;
import dev.deskpet.minecraft.life.skills.BuildHut;
import net.minecraft.util.math.Direction;
import net.minecraft.block.DoorBlock;
import java.util.List;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.block.ChestBlock;
import net.minecraft.block.CropBlock;
import net.minecraft.block.LeavesBlock;
import net.minecraft.block.entity.ChestBlockEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;

public final class WorkTests {
    private static final String ARENA = "deskpet-gametest:arena";
    private static final String YARD = "deskpet-gametest:yard";

    @GameTest(structure = ARENA, skyAccess = true, maxTicks = 660, environment = "deskpet-gametest:dry_field")
    public void checksForMonstersByTheWheatBeforeLeavingAtOneHeart(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 12));
        her.body.setHealth(2);
        her.body.getHungerManager().setFoodLevel(15);
        var plot = new BlockPos(15, 1, 12);
        context.setBlockState(plot, Blocks.FARMLAND);
        context.setBlockState(plot.up(), Blocks.WHEAT.getDefaultState().with(net.minecraft.block.CropBlock.AGE, 7));
        var mob = context.spawnMob(net.minecraft.entity.EntityType.SKELETON, new BlockPos(21, 2, 12));
        var centre = context.getAbsolutePos(plot);
        var first = new Farm(centre, 4, 0).start(her.body);
        mob.discard();
        her.expect(first.failed() && "field_guarded".equals(first.reason()) && !her.body.navigator.active(),
            "left the shelter before checking the far edge of the field");
        her.expect(context.getBlockState(plot.up()).isOf(Blocks.WHEAT), "harvested while the field was guarded");
        her.run(new Farm(centre, 4, 0), test -> {
            test.expect(!test.outcome.failed() && test.count(Items.WHEAT) == 1, "did not return after the field cleared");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 350, skyAccess = true)
    public void gathersWildSeedWithShearsPutAway(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(10, 2, 12));
        for (int slot = 0; slot < 9; slot++) her.give(new ItemStack(Items.SHEARS));
        her.give(new ItemStack(Items.DIRT));
        for (var block : List.of(Blocks.SHORT_GRASS, Blocks.TALL_GRASS, Blocks.FERN, Blocks.LARGE_FERN)) {
            her.body.hands.hold(Items.SHEARS);
            her.body.hands.holdBestToolFor(block.getDefaultState());
            her.expect(!her.body.getMainHandStack().isOf(Items.SHEARS), "still shearing " + block);
        }
        BlockPos plant = new BlockPos(12, 2, 12);
        context.setBlockState(plant.down(), Blocks.GRASS_BLOCK);
        context.setBlockState(plant, Blocks.FERN);
        her.run(new Mine(state -> state.isOf(Blocks.FERN), "fern", 1, 5), test -> {
            test.expect(context.getBlockState(plant).isAir(), "did not gather fern");
            test.expect(test.count(Items.BREAD) == 1 && test.outcome.facts().get("gained").getAsInt() == test.count(Items.WHEAT_SEEDS),
                "counted unrelated supplies as seeds");
            test.expect(test.body.hands.count(s -> s.isOf(Items.SHEARS) && s.getDamage() == 0) == 9,
                "sheared a fern instead of gathering seed");
            test.expect(test.body.hands.count(Items.FERN) == 0, "shears dropped a fern");
        });
        // Another pickup between the initial count and the last collection.
        her.give(new ItemStack(Items.BREAD));
    }

    private static TestBody quarry(TestContext context) {
        for (int x = 2; x <= 21; x++) for (int z = 10; z <= 14; z++)
            for (int y = 3; y <= 7; y++)
                context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        return TestBody.spawn(context, new BlockPos(4, 8, 12))
            .give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.TORCH, 8));
    }

    private static com.google.gson.JsonArray stoneStair(TestContext context, int length) {
        for (int x = 2; x <= 22; x++) for (int y = 2; y <= 9; y++) for (int z = 7; z <= 17; z++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        var trail = new com.google.gson.JsonArray();
        for (int n = 0; n < length; n++) {
            var p = new BlockPos(14 + n, 10 - n, 12);
            trail.add(Things.pos(context.getAbsolutePos(p)));
            for (int h = 0; h < 3; h++) context.setBlockState(p.up(h), Blocks.AIR);
        }
        return trail;
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true, environment = "deskpet-gametest:day")
    public void keepsTheSideOfTheMineClosedBesideAnOpenCave(TestContext context) {
        var trail = stoneStair(context, 5);
        for (int x = 19; x <= 20; x++) for (int y = 5; y <= 7; y++) for (int z = 13; z <= 16; z++)
            context.setBlockState(new BlockPos(x, y, z), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(4, 10, 12))
            .give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.TORCH, 12));
        context.waitAndRun(5, () -> her.run(new ProspectIron(her.abs(4, 10, 12), trail, 1, 0), test -> {
            test.expect(test.outcome.facts().get("returned").getAsBoolean(), "not home");
            for (int y = 5; y <= 7; y++) test.expect(context.getBlockState(new BlockPos(19, y, 12)).isOf(Blocks.STONE),
                "broke into the side gallery");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true, environment = "deskpet-gametest:day")
    public void turnsBackBeforeReusingAStairWithAnOpenRoof(TestContext context) {
        var trail = stoneStair(context, 6);
        for (int x = 19; x <= 21; x++) for (int z = 12; z <= 15; z++)
            context.setBlockState(new BlockPos(x, 8, z), Blocks.AIR);
        context.setBlockState(new BlockPos(20, 5, 12), Blocks.IRON_ORE);
        var her = TestBody.spawn(context, new BlockPos(4, 10, 12))
            .give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.TORCH, 12));
        context.waitAndRun(5, () -> her.run(new ProspectIron(her.abs(4, 10, 12), trail, 1, 0), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.get("returned").getAsBoolean() && facts.get("why").getAsString().equals("unsafe")
                && facts.getAsJsonArray("trail").size() < 6, "reused the route through an opening");
            test.expect(test.count(Items.RAW_IRON) == 0 && test.count(Items.TORCH) == 12, "worked beyond the gap");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true, environment = "deskpet-gametest:night")
    public void returnsUpTheSavedStairAtNightWithoutTools(TestContext context) {
        for (int x = 2; x <= 21; x++) for (int z = 10; z <= 14; z++)
            for (int y = 2; y <= 7; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        var trail = new com.google.gson.JsonArray();
        for (int n = 0; n < 6; n++) {
            var at = new BlockPos(14 + n, 8 - n, 12);
            trail.add(Things.pos(context.getAbsolutePos(at)));
            for (int h = 0; h < 3; h++) context.setBlockState(at.up(h), Blocks.AIR);
        }
        var her = TestBody.spawn(context, new BlockPos(19, 3, 12));
        context.waitAndRun(5, () -> her.run(new ProspectIron(her.abs(4, 8, 12), trail, 1, 0, true), test -> {
            var facts = test.outcome.facts();
            test.expect(!test.outcome.failed() && facts.get("returned").getAsBoolean()
                && facts.get("dug").getAsInt() == 0 && facts.get("lamps").getAsInt() == 0, "failed to walk out");
            test.expect(test.body.getBlockPos().isWithinDistance(her.abs(4, 8, 12), 5), "ended underground");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 100, skyAccess = true, environment = "deskpet-gametest:day")
    public void refusesAPlayersNewBuildOnTheStair(TestContext context) {
        var her = quarry(context);
        var trail = new com.google.gson.JsonArray();
        trail.add(Things.pos(her.abs(16, 8, 12)));
        var owned = her.abs(17, 7, 12);
        OwnerBlocks.placed(owned);
        her.run(new ProspectIron(her.abs(4, 8, 12), trail, 2, 0), test -> {
            OwnerBlocks.removed(owned);
            test.expect(test.outcome.failed() && "entrance_blocked".equals(test.outcome.reason()), "entered a claimed site");
            test.expect(test.count(Items.TORCH) == 8 && context.getWorld().getBlockState(owned).isOf(Blocks.STONE), "modified a player block");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true, environment = "deskpet-gametest:day")
    public void minesARealStairAndWalksTheIronBack(TestContext context) {
        var her = quarry(context);
        var trail = new com.google.gson.JsonArray();
        trail.add(Things.pos(her.abs(16, 8, 12)));
        context.setBlockState(new BlockPos(17, 7, 12), Blocks.IRON_ORE);
        context.setBlockState(new BlockPos(18, 6, 12), Blocks.IRON_ORE);
        var home = her.abs(4, 8, 12);
        context.waitAndRun(5, () -> her.run(new ProspectIron(home, trail, 2, 0), test -> {
            test.expect(test.outcome.progress() && test.count(Items.RAW_IRON) == 2, "did not bring back the iron");
            var facts = test.outcome.facts();
            test.expect(facts.get("returned").getAsBoolean() && test.body.getBlockPos().isWithinDistance(home, 5),
                "did not return home");
            test.expect(facts.getAsJsonArray("trail").size() >= 3 && facts.get("lamps").getAsInt() >= 1
                && test.count(Items.TORCH) < 8, "missing steps or light");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true, environment = "deskpet-gametest:day")
    public void branchesFromTheWalkedStairWithoutReopeningItsSealedEnd(TestContext context) {
        var her = quarry(context);
        var trail = new com.google.gson.JsonArray();
        for (int i = 0; i <= 2; i++) {
            var cell = new BlockPos(16 + i, 8 - i, 12);
            trail.add(Things.pos(context.getAbsolutePos(cell)));
            for (int y = 0; y <= 2; y++) context.setBlockState(cell.up(y), Blocks.AIR);
        }
        context.setBlockState(new BlockPos(17, 6, 13), Blocks.IRON_ORE);
        var home = her.abs(4, 8, 12);
        context.waitAndRun(5, () -> her.run(new ProspectIron(home, trail, 1, 0, false, 1), test -> {
            var facts = test.outcome.facts();
            test.expect(!test.outcome.failed() && facts.get("branch").getAsBoolean() && facts.get("returned").getAsBoolean(), "no return");
            test.expect(test.count(Items.RAW_IRON) == 1, "did not work the new side");
            test.expect(facts.getAsJsonArray("junction").equals(trail.get(1)), "lost junction coordinates");
            test.expect(context.getBlockState(new BlockPos(18, 5, 12)).isOf(Blocks.STONE), "undermined old stairs");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 800, skyAccess = true, environment = "deskpet-gametest:day")
    public void retreatsAlongTheWalkedStairInsteadOfEnteringASideCave(TestContext context) {
        var her = quarry(context);
        var trail = new com.google.gson.JsonArray();
        trail.add(Things.pos(her.abs(16, 8, 12)));
        context.setBlockState(new BlockPos(17, 7, 12), Blocks.IRON_ORE);
        var home = her.abs(4, 8, 12);
        var zombie = context.spawnMob(net.minecraft.entity.EntityType.ZOMBIE, new BlockPos(20, 8, 12));
        zombie.setAiDisabled(true);
        for (int z = 11; z <= 13; z++) for (int h = 8; h <= 10; h++)
            context.setBlockState(new BlockPos(19, h, z), Blocks.STONE);
        context.setBlockState(new BlockPos(20, 10, 12), Blocks.STONE);
        context.waitAndRun(5, () -> her.run(new ProspectIron(home, trail, 1, 0), test -> {
            var facts = test.outcome.facts();
            test.expect(!test.outcome.failed() && facts.get("why").getAsString().equals("danger")
                && facts.get("returned").getAsBoolean(), "did not retreat on the known path");
            test.expect(context.getBlockState(new BlockPos(17, 7, 12)).isOf(Blocks.IRON_ORE), "dug on toward the danger");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 800, skyAccess = true, environment = "deskpet-gametest:day")
    public void leavesAnUnsafeDeadEndIntact(TestContext context) {
        var her = quarry(context);
        var trail = new com.google.gson.JsonArray();
        trail.add(Things.pos(her.abs(16, 8, 12)));
        context.setBlockState(new BlockPos(17, 7, 12), Blocks.IRON_ORE);
        context.setBlockState(new BlockPos(18, 7, 12), Blocks.WATER);
        context.setBlockState(new BlockPos(16, 7, 11), Blocks.CHEST);
        context.setBlockState(new BlockPos(16, 7, 13), Blocks.GRAVEL);
        context.waitAndRun(5, () -> her.run(new ProspectIron(her.abs(4, 8, 12), trail, 1, 0), test -> {
            test.expect(!test.outcome.failed() && test.outcome.facts().get("returned").getAsBoolean()
                && test.outcome.facts().get("dug").getAsInt() == 0, "should have gone home");
            test.expect(context.getWorld().getBlockState(her.abs(17, 7, 12)).isOf(Blocks.IRON_ORE)
                && context.getWorld().getBlockState(her.abs(16, 7, 11)).isOf(Blocks.CHEST)
                && context.getWorld().getBlockState(her.abs(16, 7, 13)).isOf(Blocks.GRAVEL), "damaged dead end");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 100, skyAccess = true)
    public void readsNorthUpSurfaceAndNewRoofWithoutChangingTheWorld(TestContext context) {
        var centre = new BlockPos(10, 2, 10);
        context.setBlockState(centre, Blocks.GRASS_BLOCK);
        context.setBlockState(centre.north(), Blocks.WATER);
        context.setBlockState(centre.east(), Blocks.FARMLAND);
        context.setBlockState(centre.east().up(), ((CropBlock) Blocks.WHEAT).withAge(7));
        for (int pass = 0; pass <= 1; pass++) {
            if (pass == 1) context.setBlockState(centre.up(3), Blocks.OAK_PLANKS);
            var data = dev.deskpet.minecraft.god.WorldSurface.sample(context.getWorld(), context.getAbsolutePos(centre));
            var bytes = java.util.Base64.getDecoder().decode(data.get("tiles").getAsString());
            int[] cells = new int[81 * 81];
            int cursor = 0;
            for (int i = 0; i < bytes.length; i += 3) {
                int count = bytes[i] & 255;
                java.util.Arrays.fill(cells, cursor, cursor + count, (bytes[i + 1] << 8) | (bytes[i + 2] & 255));
                cursor += count;
            }
            int mid = cells.length / 2;
            if (cursor != cells.length || cells[mid] != (pass == 0 ? 1 * 256 + 128 : 11 * 256 + 131)
                    || cells[mid - 81] != 2 * 256 + 128 || cells[mid + 1] != 10 * 256 + 129)
                throw context.createError("Unexpected terrain " + cursor + " " + cells[mid] + " " + cells[mid - 81] + " " + cells[mid + 1]);
        }
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 100)
    public void seesFloorUnderRoofButNotThroughTheWall(TestContext context) {
        var here = new BlockPos(10, 2, 10);
        context.setBlockState(here.down(), Blocks.OAK_PLANKS);
        context.setBlockState(here.up(2), Blocks.STONE);
        for (int z = -3; z <= 3; z++) context.setBlockState(here.add(1, 0, z), Blocks.STONE);
        context.setBlockState(here.east(2), Blocks.CHEST);
        var data = dev.deskpet.minecraft.god.WorldSurface.sample(context.getWorld(), context.getAbsolutePos(here));
        var bytes = java.util.Base64.getDecoder().decode(data.get("section").getAsString());
        int[] cells = new int[81 * 81];
        int cursor = 0;
        for (int i = 0; i < bytes.length; i += 3) {
            int count = bytes[i] & 255;
            java.util.Arrays.fill(cells, cursor, cursor + count, bytes[i + 1] & 255);
            cursor += count;
        }
        int mid = cells.length / 2;
        if (cursor != cells.length || cells[mid] != 11 || cells[mid + 1] != 25 || cells[mid + 2] != 0)
            throw context.createError("Interior should show a timber floor, a wall and fog");
        context.complete();
    }

    @GameTest(structure = YARD, maxTicks = 250)
    public void buildsAndTestsSwitchableHopper(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3,2,3));
        for (var item : List.of(Items.CHEST, Items.COBBLESTONE, Items.HOPPER, Items.LEVER)) her.give(new ItemStack(item));
        her.run(new dev.deskpet.minecraft.life.skills.CollectionStation(her.abs(7,2,7)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "station failed " + test.outcome);
            test.expect(test.outcome.facts().get("tested").getAsBoolean(), "switch not tested");
            test.expect(test.body.hands.count(stack -> stack.isOf(Items.HOPPER)) == 0, "did not consume hopper");
        });
    }

    @GameTest(structure = YARD, maxTicks = 50)
    public void rejectsOccupiedStationSite(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3,2,3));
        context.setBlockState(new BlockPos(7,2,7), Blocks.CHEST);
        her.expect(new dev.deskpet.minecraft.life.skills.CollectionStation(her.abs(7,2,7)).start(her.body).failed(), "took over a chest");
        her.expect(context.getBlockState(new BlockPos(7,2,7)).isOf(Blocks.CHEST), "changed chest");
        dev.deskpet.minecraft.life.HerPresence.leave(her.body); context.complete();
    }

    @GameTest(structure = YARD, maxTicks = 850)
    public void buildsSmelterAndRoutesRealIron(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3,2,3));
        her.give(new ItemStack(Items.CHEST)).give(new ItemStack(Items.COBBLESTONE, 3))
            .give(new ItemStack(Items.HOPPER, 3)).give(new ItemStack(Items.FURNACE));
        var base = her.abs(7,2,7);
        var world = context.getWorld();
        var fed = new boolean[1];
        her.run(new dev.deskpet.minecraft.life.skills.AutoSmelter(base), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "smelter failed");
            test.expect(test.count(Items.HOPPER) == 0 && test.count(Items.FURNACE) == 0, "parts left in inventory");
            if (!fed[0]) {
                ((net.minecraft.inventory.Inventory) world.getBlockEntity(base.up(3))).setStack(0, new ItemStack(Items.RAW_IRON, 2));
                ((net.minecraft.inventory.Inventory) world.getBlockEntity(base.east().up(2))).setStack(0, new ItemStack(Items.COAL));
                fed[0] = true;
            }
            var output = ((ChestBlockEntity) world.getBlockEntity(base)).getStack(0);
            if (!output.isOf(Items.IRON_INGOT) || output.getCount() != 2) throw context.createError("waiting for two smelted ingots");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void storesARealHarvestInHayBalesAndUnpacksOneForBread(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5));
        context.setBlockState(new BlockPos(6, 2, 6), Blocks.CRAFTING_TABLE);
        for (int n : new int[]{64, 64, 64, 43}) her.give(new ItemStack(Items.WHEAT, n));
        for (int i = 0; i < 31; i++) her.give(new ItemStack(Items.COBBLESTONE, 64));
        var server = context.getWorld().getServer();
        var start = dev.deskpet.minecraft.life.LifeChannel.observe(server, her.body);
        her.expect(start.get("freeSlots").getAsInt() == 1, "setup did not leave one slot");
        var result = new Craft("minecraft:hay_block", 22, true).start(her.body);
        var packed = dev.deskpet.minecraft.life.LifeChannel.observe(server, her.body);
        her.expect(result.status() == Outcome.Status.OK && her.count(Items.HAY_BLOCK) == 22
            && her.count(Items.WHEAT) == 37 && packed.get("freeSlots").getAsInt() == 3, "lost harvest " + result);
        var opened = new Craft("minecraft:wheat", 9, true).start(her.body);
        her.expect(opened.status() == Outcome.Status.OK && her.count(Items.HAY_BLOCK) == 21
            && her.count(Items.WHEAT) == 46, "did not recover grain " + opened);
        her.run(new Craft("minecraft:bread", 3, true), test -> {
            test.expect(test.count(Items.BREAD) == 3 && test.count(Items.WHEAT) == 37
                && test.count(Items.HAY_BLOCK) == 21, "couldn't bake with stored grain");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void craftReservesSpaceBeforeConsumingPackedMaterials(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5));
        var inventory = her.body.getInventory();
        inventory.setStack(0, new ItemStack(Items.OAK_PLANKS, 12));
        for (int i = 1; i < net.minecraft.entity.player.PlayerInventory.MAIN_SIZE; i++)
            inventory.setStack(i, new ItemStack(Items.TERRACOTTA, 64));
        var full = new Craft("minecraft:stick", 4).start(her.body);
        her.expect(full.failed() && "inventory_full".equals(full.reason()) && her.count(Items.OAK_PLANKS) == 12
            && her.count(Items.STICK) == 0, "consumed materials without space for the sticks " + full);
        inventory.setStack(35, new ItemStack(Items.STICK, 62));
        var partial = new Craft("minecraft:stick", 4).start(her.body);
        her.expect(partial.failed() && "inventory_full".equals(partial.reason()) && her.count(Items.STICK) == 62
            && her.count(Items.OAK_PLANKS) == 12, "dropped partial output " + partial);
        inventory.setStack(35, new ItemStack(Items.STICK, 60));
        var batch = new Craft("minecraft:stick", 12).start(her.body);
        her.expect(batch.status() == Outcome.Status.OK && her.count(Items.STICK) == 64 && her.count(Items.OAK_PLANKS) == 10
            && batch.facts().get("made").getAsInt() == 4, "claimed uncollected output " + batch);
        inventory.setStack(0, new ItemStack(Items.OAK_PLANKS, 2));
        her.run(new Craft("minecraft:stick", 4), test -> {
            test.expect(test.count(Items.STICK) == 68 && test.count(Items.OAK_PLANKS) == 0,
                "could not reuse the slot freed by the consumed ingredients");
            test.expect(test.body.getWorld().getEntitiesByClass(net.minecraft.entity.ItemEntity.class,
                test.body.getBoundingBox().expand(3), drop -> drop.getStack().isOf(Items.STICK)).isEmpty(), "dropped sticks");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void repairsOnlyPlainWornStonePicksWithVanillaRecipes(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5));
        var worn = new ItemStack(Items.STONE_PICKAXE);
        worn.setDamage(worn.getMaxDamage() - 1);
        for (int i = 0; i < 8; i++) her.give(worn.copy());
        var named = worn.copy();
        named.set(net.minecraft.component.DataComponentTypes.CUSTOM_NAME, net.minecraft.text.Text.literal("Souvenir"));
        her.give(named).give(new ItemStack(Items.STONE_PICKAXE));
        her.expect(dev.deskpet.minecraft.life.skills.RepairPicks.available(her.body) == 8, "protected tool not excluded");
        her.run(new dev.deskpet.minecraft.life.skills.RepairPicks(), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.get("freed").getAsInt() > 4 && facts.get("usesAfter").getAsInt() > facts.get("usesBefore").getAsInt(), "no improvement");
            test.expect(test.body.hands.count(stack -> stack.isOf(Items.STONE_PICKAXE) && "Souvenir".equals(stack.getName().getString())) == 1, "lost named pick");
            test.expect(test.body.hands.count(stack -> stack.isOf(Items.STONE_PICKAXE) && !stack.isDamaged()) == 1, "consumed spare");
        });
    }

    @GameTest(structure = YARD, maxTicks = 120)
    public void pairsWornWoodOnlyWithWoodOnAStonePoorMesa(TestContext context) {
        var worn = new ItemStack(Items.WOODEN_PICKAXE);
        worn.setDamage(58);
        var stone = new ItemStack(Items.STONE_PICKAXE);
        stone.setDamage(stone.getMaxDamage() - 2);
        var named = worn.copy();
        named.set(net.minecraft.component.DataComponentTypes.CUSTOM_NAME, net.minecraft.text.Text.literal("Keepsake"));
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5)).give(stone).give(named).give(worn);
        her.expect(dev.deskpet.minecraft.life.skills.RepairPicks.available(her.body) < 2, "mixed tool materials");
        var other = new ItemStack(Items.WOODEN_PICKAXE);
        other.setDamage(40);
        her.give(other);
        her.expect(dev.deskpet.minecraft.life.skills.RepairPicks.available(her.body) == 2, "missed a matching pair");
        her.run(new dev.deskpet.minecraft.life.skills.RepairPicks(), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.get("freed").getAsInt() == 1 && facts.get("usesAfter").getAsInt() > facts.get("usesBefore").getAsInt(),
                "no useful wood repair");
            test.expect(test.count(Items.STONE_PICKAXE) == 1 && test.count(Items.WOODEN_PICKAXE) == 2
                && test.body.hands.count(stack -> "Keepsake".equals(stack.getName().getString())) == 1, "changed a protected tool");
        });
    }

    @GameTest(structure = YARD, maxTicks = 120)
    public void countsSpentPicksWithoutHidingThemFromThePlayer(TestContext context) {
        var worn = new ItemStack(Items.WOODEN_PICKAXE);
        worn.setDamage(58);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5)).give(worn);
        var stone = Blocks.STONE.getDefaultState();
        her.expect(!her.body.hands.canHarvest(stone), "using the last point of a wooden pick");
        var server = context.getWorld().getServer();
        var first = dev.deskpet.minecraft.life.LifeChannel.observe(server, her.body);
        String id = "minecraft:wooden_pickaxe";
        her.expect(first.has("spentPicks") && first.getAsJsonObject("spentPicks").get(id).getAsInt() == 1
            && first.getAsJsonObject("inventory").get(id).getAsInt() == 1, "did not report the spent pick");
        her.give(new ItemStack(Items.WOODEN_PICKAXE));
        var next = dev.deskpet.minecraft.life.LifeChannel.observe(server, her.body);
        her.expect(her.body.hands.canHarvest(stone) && next.getAsJsonObject("spentPicks").get(id).getAsInt() == 1
            && next.getAsJsonObject("inventory").get(id).getAsInt() == 2, "replacement count disagrees with mining");
        context.complete();
    }

    private static BlockPos smelterForHands(TestContext context) {
        var base = new BlockPos(7, 2, 7);
        var hopper = Blocks.HOPPER.getDefaultState();
        context.setBlockState(base, Blocks.CHEST);
        context.setBlockState(base.up(), hopper);
        context.setBlockState(base.up(2), Blocks.FURNACE);
        context.setBlockState(base.up(3), hopper);
        context.setBlockState(base.east().up(2), hopper.with(net.minecraft.block.HopperBlock.FACING, net.minecraft.util.math.Direction.WEST));
        context.setBlockState(base.south(2), Blocks.COBBLESTONE);
        context.setBlockState(base.south(), Blocks.COBBLESTONE);
        context.setBlockState(base.south().up(), Blocks.COBBLESTONE);
        return context.getAbsolutePos(base);
    }

    @GameTest(structure = YARD, maxTicks = 1120)
    public void operatesBothInletsAndTakesOnlyTheNewIngots(TestContext context) {
        var base = smelterForHands(context);
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3));
        her.give(new ItemStack(Items.RAW_IRON, 3)).give(new ItemStack(Items.COAL, 4));
        her.run(new dev.deskpet.minecraft.life.skills.RunStation(base, true, false), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.facts().get("collected").getAsInt() == 3, "handoff");
            test.expect(test.count(Items.IRON_INGOT) == 3 && test.count(Items.RAW_IRON) == 0 && test.count(Items.COAL) == 3, "inventory");
            test.expect(dev.deskpet.minecraft.life.FurnaceWork.pending(test.body) == null, "unsettled batch");
        });
    }

    @GameTest(structure = YARD, maxTicks = 350)
    public void refusesAStockedOutputBoxWithoutLoadingEitherInlet(TestContext context) {
        var base = smelterForHands(context);
        var chest = (ChestBlockEntity)context.getWorld().getBlockEntity(base);
        chest.setStack(1, new ItemStack(Items.IRON_INGOT, 12));
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3)).give(new ItemStack(Items.RAW_IRON, 2)).give(new ItemStack(Items.COAL));
        her.run(new dev.deskpet.minecraft.life.skills.RunStation(base, true, false), test -> {
            test.expect(test.outcome.failed() && "station_busy".equals(test.outcome.reason()), "used occupied device");
            test.expect(chest.getStack(1).getCount() == 12 && test.count(Items.IRON_INGOT) == 0, "took stock");
            test.expect(test.count(Items.RAW_IRON) == 2 && test.count(Items.COAL) == 1, "loaded a busy machine");
        });
    }

    @GameTest(structure = YARD, maxTicks = 400)
    public void checksOutAndReturnsOneItemThroughAnEmptyCollector(TestContext context) {
        var pos = new BlockPos(7, 2, 7);
        context.setBlockState(pos, Blocks.CHEST);
        context.setBlockState(pos.east(), Blocks.COBBLESTONE);
        context.setBlockState(pos.up(), Blocks.HOPPER);
        context.setBlockState(pos.east().up(), Blocks.LEVER.getDefaultState().with(net.minecraft.block.LeverBlock.FACE,
            net.minecraft.block.enums.BlockFace.FLOOR));
        var her = TestBody.spawn(context, new BlockPos(3,2,3)).give(new ItemStack(Items.COBBLESTONE, 23));
        her.run(new dev.deskpet.minecraft.life.skills.RunStation(context.getAbsolutePos(pos), false, false), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.facts().get("collected").getAsInt() == 1, "transfer");
            test.expect(test.count(Items.COBBLESTONE) == 23 && test.body.currentScreenHandler.getCursorStack().isEmpty(), "lost stone");
        });
    }

    @GameTest(structure = YARD, maxTicks = 50)
    public void rejectsObstructedSmelterBeforePlacingAnything(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3,2,3));
        var base = new BlockPos(7,2,7);
        context.setBlockState(base.up(3), Blocks.GLASS);
        var result = new dev.deskpet.minecraft.life.skills.AutoSmelter(context.getAbsolutePos(base)).start(her.body);
        her.expect(result.failed() && "station_occupied".equals(result.reason()), "expected occupied input");
        her.expect(context.getBlockState(base).isAir(), "placed chest prematurely");
        dev.deskpet.minecraft.life.HerPresence.leave(her.body); context.complete();
    }

    static void tree(TestContext context, BlockPos base, int height) {
        context.setBlockState(base.down(), Blocks.DIRT);
        for (int y = 0; y < height; y++) context.setBlockState(base.up(y), Blocks.OAK_LOG);
        BlockPos top = base.up(height - 1);
        for (BlockPos pos : BlockPos.iterate(top.add(-2, -1, -2), top.add(2, 1, 2))) {
            if (context.getBlockState(pos).isAir())
                context.setBlockState(pos.toImmutable(), Blocks.OAK_LEAVES.getDefaultState().with(LeavesBlock.PERSISTENT, false).with(LeavesBlock.DISTANCE, 1));
        }
    }

    @GameTest(structure = ARENA, maxTicks = 650)
    public void stopsSearchingWhenTheNearbyCanopyIsInaccessible(TestContext context) {
        // A forest of unreachable trunks must not start a new 12-tree survey after each failed walk.
        for (int x = 4; x <= 16; x += 4) for (int z = 4; z <= 16; z += 4)
            tree(context, new BlockPos(x, 9, z), 2);
        var her = TestBody.spawn(context, new BlockPos(10, 2, 10));
        her.run(new ChopTree(12, "minecraft:oak_log"), test -> {
            test.expect("no_reachable_tree".equals(test.outcome.reason()), "expected a bounded failure");
            int tried = test.outcome.facts().get("tried").getAsInt();
            test.expect(tried > 0 && tried <= 12, "searched the whole canopy (" + tried + ")");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1000, skyAccess = true)
    public void aWoolTripOnlyTakesTheObservedShortTree(TestContext context) {
        var small = new BlockPos(14, 2, 11);
        var tall = new BlockPos(7, 2, 7);
        var other = new BlockPos(5, 2, 20);
        tree(context, tall, 7);
        tree(context, small, 4);
        tree(context, other, 4);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 10)).give(new ItemStack(Items.OAK_SAPLING));
        var target = her.abs(14, 2, 11);
        her.expect(target.equals(ChopTree.nearbyTrailTree(her.body)), "missed the short tree or picked the tall one");
        her.expect(ChopTree.onTrail(her.abs(7, 2, 7)).start(her.body).failed(), "ignored the height limit");
        OwnerBlocks.placed(target.up(2));
        try {
            her.expect(ChopTree.onTrail(target).start(her.body).failed() && !her.body.navigator.active(),
                "selected a second tree after a player claimed the first");
            her.expect(her.abs(5, 2, 20).equals(ChopTree.nearbyTrailTree(her.body)), "still preferred a claimed trunk");
        } finally { OwnerBlocks.removed(target.up(2)); }
        her.run(ChopTree.onTrail(target), test -> {
            test.expect(!test.outcome.failed() && test.count(Items.OAK_LOG) == 4, "wood did not reach the pack " + test.outcome);
            test.expect(context.getBlockState(tall).isOf(Blocks.OAK_LOG) && context.getBlockState(other).isOf(Blocks.OAK_LOG),
                "strayed from the selected tree");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 950)
    public void gathersNaturalMangrovesOnRootsAndKeepsTheFloor(TestContext context) {
        var root = new BlockPos(11, 2, 10);
        context.setBlockState(root, Blocks.MANGROVE_ROOTS);
        for (int i = 1; i <= 4; i++) context.setBlockState(root.up(i), Blocks.MANGROVE_LOG);
        context.setBlockState(root.up(5), Blocks.MANGROVE_LEAVES.getDefaultState().with(LeavesBlock.DISTANCE, 1));
        var her = TestBody.spawn(context, new BlockPos(4, 2, 10));
        her.run(new ChopTree(16), test -> {
            test.expect(!test.outcome.failed() && test.count(Items.MANGROVE_LOG) >= 2, "missed mangrove wood");
            test.expect(context.getBlockState(root).isOf(Blocks.MANGROVE_ROOTS), "removed the roots");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1150)
    public void collectsFelledWoodWhenTheUpperTrunkCannotBeReached(TestContext context) {
        var base = new BlockPos(13, 2, 10);
        tree(context, base, 7);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 10));
        her.run(new ChopTree(16), test -> {
            test.expect(!test.outcome.failed() && test.count(Items.OAK_LOG) >= 3, "left the fallen logs");
            test.expect(test.outcome.facts().get("gained").getAsInt() == test.count(Items.OAK_LOG), "pickup ledger");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900)
    public void collectsLogsFromBehindTwoRowsOfLowLeaves(TestContext context) {
        var base = new BlockPos(14, 2, 14);
        tree(context, base, 4);
        for (var cell : BlockPos.iterate(base.add(-2, 1, -2), base.add(2, 1, 2))) {
            if (!cell.equals(base.up())) context.setBlockState(cell.toImmutable(), Blocks.OAK_LEAVES.getDefaultState()
                .with(LeavesBlock.PERSISTENT, false).with(LeavesBlock.DISTANCE, 1));
        }
        var her = TestBody.spawn(context, new BlockPos(17, 2, 18));
        her.run(new ChopTree(8), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "never approached the low crown");
            test.expect(test.count(Items.OAK_LOG) >= 3, "cut wood but left it under leaves");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 380)
    public void reachesFallenTimberWhenTheLastLowLeavesStillHaveSupport(TestContext context) {
        var base = new BlockPos(12, 2, 12);
        for (var cell : BlockPos.iterate(base.add(-2, 1, -2), base.add(2, 1, 2))) {
            if (!cell.equals(base.up())) context.setBlockState(cell.toImmutable(), Blocks.OAK_LEAVES.getDefaultState()
                .with(LeavesBlock.PERSISTENT, false).with(LeavesBlock.DISTANCE, 1));
        }
        // A neighbouring branch keeps the leaves from eventually decaying.
        context.setBlockState(base.add(0, 2, -1), Blocks.OAK_LOG);
        var her = TestBody.spawn(context, base.south(4));
        context.spawnItem(Items.OAK_LOG, new Vec3d(12.5, 2.05, 12.5));
        her.run(Collect.afterChopping(context.getAbsolutePos(base)), test -> {
            test.expect(test.count(Items.OAK_LOG) == 1, "never reached the landed log");
            test.expect(context.getBlockState(base.add(0, 2, -1)).isOf(Blocks.OAK_LOG), "cut the neighbouring branch");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 300)
    public void leavesAPlantedHedgeAloneEvenIfTimberFallsInside(TestContext context) {
        var base = new BlockPos(12, 2, 12);
        for (var cell : BlockPos.iterate(base.add(-2, 1, -2), base.add(2, 1, 2))) {
            if (!cell.equals(base.up())) context.setBlockState(cell.toImmutable(), Blocks.OAK_LEAVES.getDefaultState()
                .with(LeavesBlock.PERSISTENT, true));
        }
        var her = TestBody.spawn(context, base.south(4));
        context.spawnItem(Items.OAK_LOG, new Vec3d(12.5, 2.05, 12.5));
        her.run(Collect.afterChopping(context.getAbsolutePos(base)), test -> {
            test.expect(test.count(Items.OAK_LOG) == 0, "reached the log through a hedge");
            for (var pos : BlockPos.iterate(base.add(-2, 1, -2), base.add(2, 1, 2))) {
                if (!pos.equals(base.up())) test.expect(context.getBlockState(pos).isOf(Blocks.OAK_LEAVES), "damaged a hedge");
            }
        });
    }

    @GameTest(structure = ARENA, maxTicks = 300)
    public void waitsForTheLastLogToLandBeforePlanningTheWalk(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6));
        context.spawnItem(Items.OAK_LOG, new Vec3d(10.5, 7.5, 6.5));
        her.run(Collect.afterChopping(), test ->
            test.expect(test.count(Items.OAK_LOG) == 1, "gave up on a falling log"));
    }

    @GameTest(structure = ARENA, maxTicks = 900)
    public void keepsLowHedgesAroundNaturalTrunks(TestContext context) {
        var base = new BlockPos(12, 2, 12);
        tree(context, base, 4);
        for (var cell : BlockPos.iterate(base.add(-2, 1, -2), base.add(2, 1, 2))) {
            if (!cell.equals(base.up())) context.setBlockState(cell.toImmutable(), Blocks.OAK_LEAVES.getDefaultState()
                .with(LeavesBlock.PERSISTENT, true));
        }
        var her = TestBody.spawn(context, new BlockPos(16, 2, 14));
        her.run(new ChopTree(7), test -> {
            test.expect(test.outcome.failed(), "accepted a hedge as prunable");
            int remaining = 0;
            for (var cell : BlockPos.iterate(base.add(-2, 1, -2), base.add(2, 1, 2)))
                if (context.getBlockState(cell).isOf(Blocks.OAK_LEAVES)) remaining++;
            test.expect(remaining == 24 && context.getBlockState(base).isOf(Blocks.OAK_LOG), "changed a persistent hedge");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900)
    public void fellsATreeAndReplantsIt(TestContext context) {
        tree(context, new BlockPos(14, 2, 14), 5);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5)).give(new ItemStack(Items.OAK_SAPLING, 2));
        her.run(new ChopTree(20), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not fell the tree");
            test.expect(test.count(Items.OAK_LOG) >= 4, "picked up only " + test.count(Items.OAK_LOG) + " logs");
            test.expect(context.getBlockState(new BlockPos(14, 2, 14)).isIn(BlockTags.SAPLINGS), "did not replant");
        });
    }

    // Share the small home-guard batch. Other concurrent builders can
    // evict this fixture from the eight most recent homes during chopping.
    @GameTest(structure = ARENA, maxTicks = 900, environment = "deskpet-gametest:home_guard")
    public void keepsThePorchFreeOfNewTrees(TestContext context) {
        tree(context, new BlockPos(14, 2, 14), 5);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5)).give(new ItemStack(Items.OAK_SAPLING, 2));
        OwnerBlocks.builtHome(her.abs(10, 0, 6), her.abs(14, 4, 11));
        her.run(new ChopTree(20), test -> {
            test.expect(OwnerBlocks.nearHome(her.abs(14, 2, 14), 5), "lost the registered home during chopping");
            test.expect(!test.outcome.failed() && test.count(Items.OAK_LOG) >= 4, "logs");
            test.expect(context.getBlockState(new BlockPos(14, 2, 14)).isAir(), "replanted in the doorway");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900)
    public void leavesOtherTreesWhenThePlanNeedsOak(TestContext context) {
        var near = new BlockPos(6, 2, 8);
        tree(context, near, 4);
        for (int y = 0; y < 4; y++) context.setBlockState(near.up(y), Blocks.BIRCH_LOG);
        tree(context, new BlockPos(14, 2, 14), 5);
        var her = TestBody.spawn(context, new BlockPos(5, 2, 5));
        her.run(new ChopTree(20, "minecraft:oak_log"), test -> {
            test.expect(test.count(Items.OAK_LOG) >= 4, "did not gather oak");
            test.expect(context.getBlockState(near).isOf(Blocks.BIRCH_LOG), "cut the nearer birch");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 200)
    public void leavesTheOwnersLogsAlone(TestContext context) {
        BlockPos base = new BlockPos(12, 2, 12);
        tree(context, base, 4);
        for (int y = 0; y < 4; y++) OwnerBlocks.placed(context.getAbsolutePos(base.up(y)));
        var her = TestBody.spawn(context, new BlockPos(10, 2, 10));
        her.run(new ChopTree(16), test -> {
            for (int y = 0; y < 4; y++) OwnerBlocks.removed(context.getAbsolutePos(base.up(y)));
            test.expect(test.outcome.failed(), "cut the owner's logs");
            test.expect(context.getBlockState(base).isOf(Blocks.OAK_LOG), "base log is gone");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900)
    public void minesExposedStoneWithAPickaxe(TestContext context) {
        for (int x = 14; x <= 18; x++) for (int z = 10; z <= 13; z++) context.setBlockState(new BlockPos(x, 2, z), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 11)).give(new ItemStack(Items.WOODEN_PICKAXE));
        her.run(new Mine(state -> state.isOf(Blocks.STONE), "stone", 3, 16), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not mine");
            test.expect(test.count(Items.COBBLESTONE) >= 3, "carries " + test.count(Items.COBBLESTONE) + " cobblestone");
        });
    }

    // OwnerBlocks remembers the eight most recent homes in a world. Do not let a batch of
    // simultaneous hut-building tests evict this test's home while the quarry is in progress.
    @GameTest(structure = ARENA, maxTicks = 900, environment = "deskpet-gametest:home_guard")
    public void minesStoneButNotTheFloorOfHerHut(TestContext context) {
        // The nearest stone lies inside her hut; the stone she may take is further off.
        context.setBlockState(new BlockPos(9, 2, 11), Blocks.STONE);
        context.setBlockState(new BlockPos(17, 2, 11), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 11)).give(new ItemStack(Items.WOODEN_PICKAXE));
        dev.deskpet.minecraft.life.OwnerBlocks.builtHome(her.abs(8, 1, 10), her.abs(10, 4, 12));
        her.run(new Mine(state -> state.isOf(Blocks.STONE), "stone", 1, 16), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not mine: " + test.outcome);
            test.expect(context.getBlockState(new BlockPos(9, 2, 11)).isOf(Blocks.STONE), "dug into her own hut");
            test.expect(!context.getBlockState(new BlockPos(17, 2, 11)).isOf(Blocks.STONE), "did not take the stone outside");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1800, skyAccess = true, environment = "deskpet-gametest:home_guard")
    public void walksAwayFromHomeBeforeStartingAQuarry(TestContext context) {
        for (int x = 1; x <= 22; x++) for (int z = 1; z <= 22; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
            for (int y = 4; y <= 6; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
        }
        var her = TestBody.spawn(context, new BlockPos(11, 7, 11)).give(new ItemStack(Items.STONE_PICKAXE));
        OwnerBlocks.builtHome(her.abs(10, 6, 10), her.abs(12, 9, 12));
        context.waitAndRun(5, () -> her.run(new Mine(state -> state.isOf(Blocks.STONE), "stone", 1, 16), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.COBBLESTONE) >= 1, "did not relocate: " + test.outcome);
            test.expect(OwnerBlocks.inHome(test.abs(11, 7, 11)), "home footprint lost before result");
            for (int x = 9; x <= 13; x++) for (int z = 9; z <= 13; z++) for (int y = 1; y <= 6; y++) {
                var cell = new BlockPos(x, y, z);
                var block = context.getBlockState(cell);
                test.expect(block.isOf(y <= 3 ? Blocks.STONE : Blocks.DIRT), "undermined the house at " + cell + ": " + block);
            }
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 300)
    public void givesUpOnStoneSheCannotGetTo(TestContext context) {
        // Seed 101, r22: every stone in sight was out of reach and each search for a way ran its whole budget;
        // she stood "mining" on her doorstep from morning to night. Stone hanging overhead: seen, never reachable.
        for (int i = 0; i < 12; i++) context.setBlockState(new BlockPos(3 + (i % 6) * 3, 8, 6 + (i / 6) * 10), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 11)).give(new ItemStack(Items.WOODEN_PICKAXE));
        her.run(new Mine(state -> state.isOf(Blocks.STONE), "stone", 1, 16), test ->
            test.expect(test.context.getBlockState(new BlockPos(3, 8, 6)).isOf(Blocks.STONE), "reached stone overhead?"));
    }

    @GameTest(structure = ARENA, maxTicks = 100)
    public void asksForAPickaxeBeforeMiningStone(TestContext context) {
        context.setBlockState(new BlockPos(12, 2, 12), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 12));
        her.run(new Mine(state -> state.isOf(Blocks.STONE), "stone", 1, 8), test -> {
            test.expect(test.outcome.failed() && "material".equals(test.outcome.kind()), "should need a pickaxe");
            test.expect(context.getBlockState(new BlockPos(12, 2, 12)).isOf(Blocks.STONE), "broke stone by hand");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void craftsPlanksSticksAndATableByHand(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.OAK_LOG, 3));
        var planks = new Craft("minecraft:oak_planks", 12);
        her.run(planks, test -> {
            test.expect(test.count(Items.OAK_PLANKS) == 12, "planks " + test.count(Items.OAK_PLANKS));
            var sticks = new Craft("minecraft:stick", 4);
            test.expect(sticks.start(test.body).status() == Outcome.Status.OK && test.count(Items.STICK) == 4, "sticks " + test.count(Items.STICK));
            var table = new Craft("minecraft:crafting_table", 1);
            test.expect(table.start(test.body).status() == Outcome.Status.OK && test.count(Items.CRAFTING_TABLE) == 1, "no table");
            test.expect(test.count(Items.OAK_PLANKS) == 6, "planks left " + test.count(Items.OAK_PLANKS));
        });
    }

    @GameTest(structure = ARENA, maxTicks = 2000, skyAccess = true, environment = "deskpet-gametest:garden")
    public void restoresWildGrassWithFallenLeavesAndReturnsHome(TestContext context) {
        wildCompost(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 2000, skyAccess = true, environment = "deskpet-gametest:garden")
    public void supplementsAHandfulOfLitterOnTheSameTrip(TestContext context) {
        wildCompost(context, true);
    }

    @GameTest(structure = ARENA, maxTicks = 2200, skyAccess = true, environment = "deskpet-gametest:garden")
    public void resumesOnlyHerOwnWildComposterAfterAnInterruption(TestContext context) {
        revisitGarden(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 2200, skyAccess = true, environment = "deskpet-gametest:garden")
    public void returnsToHerWildComposterWithEmptyPocketsForMoreLitter(TestContext context) {
        revisitGarden(context, true);
    }

    private void revisitGarden(TestContext context, boolean empty) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12)).give(new ItemStack(Items.COMPOSTER))
            .give(new ItemStack(Items.LEAF_LITTER, 40));
        OwnerBlocks.builtHome(her.abs(2, 1, 10), her.abs(6, 5, 14));
        var home = her.abs(4, 2, 12);
        var turf = her.abs(17, 1, 12);
        for (int x = 7; x <= 21; x++) for (int z = 2; z <= 21; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.GRASS_BLOCK);
        var first = new SeedGarden(home, turf, 40);
        var firstTrip = new Skill() {
            @Override public String name() { return "install_once"; }
            @Override public Outcome start(HerBody body) { return first.start(body); }
            @Override public Outcome tick(HerBody body) {
                var result = first.tick(body);
                if (her.count(Items.COMPOSTER) > 0) return result;
                first.stop(body);
                if (empty) {
                    body.getInventory().clear();
                    for (int x = 13; x <= 17; x++) for (int z = 10; z <= 14; z++) {
                        var pos = new BlockPos(x, 2, z);
                        if (context.getBlockState(pos).isAir() && !her.abs(x, 2, z).equals(turf.up()))
                            context.setBlockState(pos, Blocks.LEAF_LITTER);
                    }
                }
                return Outcome.ok(true);
            }
        };
        context.waitAndRun(4, () -> her.run(TestBody.inOrder(firstTrip, new GoTo(home, 0), new SeedGarden(home, turf, empty ? 0 : 40)), test -> {
            var facts = test.outcome.facts();
            test.expect(!test.outcome.failed() && facts.has("leafLitter") && test.count(Items.LEAF_LITTER) < 40
                && facts.has("reused") && facts.get("reused").getAsBoolean(), "lost her own composter " + test.outcome);
            if (empty) test.expect(facts.get("leavesPicked").getAsInt() > 0 && facts.get("leafLitter").getAsInt() > 0,
                "no new litter " + facts);
            test.expect(test.body.getBlockPos().equals(home), "failed to return from the second visit");
            long bins = BlockPos.stream(turf.add(-6, -2, -6), turf.add(6, 3, 6))
                .filter(p -> context.getWorld().getBlockState(p).isOf(Blocks.COMPOSTER)).count();
            test.expect(bins == 1, "left extra composters on the field");
            var placed = OwnerBlocks.gardenBins().stream().filter(p -> p.getSquaredDistance(turf) <= 49).findFirst().orElseThrow();
            OwnerBlocks.placed(placed);
            OwnerBlocks.removed(placed);
            test.expect(!OwnerBlocks.gardenBins().contains(placed), "still claimed a replaced container");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1900, skyAccess = true, environment = "deskpet-gametest:garden")
    public void collectsTheLastStandOfGrassWithoutBuyingAnotherBin(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12));
        OwnerBlocks.builtHome(her.abs(2, 1, 10), her.abs(6, 5, 14));
        var home = her.abs(4, 2, 12);
        var plant = her.abs(17, 2, 12);
        for (int x = 15; x <= 18; x++) for (int z = 10; z <= 14; z++) {
            context.setBlockState(new BlockPos(x, 1, z), Blocks.GRASS_BLOCK);
            context.setBlockState(new BlockPos(x, 2, z), Blocks.SHORT_GRASS);
        }
        her.body.setHealth(1);
        context.waitAndRun(4, () -> {
            var observed = Forage.observe(her.body);
            her.expect(observed.get("seeds").getAsBoolean() && observed.has("grass"), "did not offer a real plant " + observed);
            OwnerBlocks.placed(plant);
            her.expect(SeedGarden.gather(home, plant).start(her.body).failed(), "borrowed grass from a player");
            OwnerBlocks.removed(plant);
            her.run(SeedGarden.gather(home, plant), test -> {
                var facts = test.outcome.facts();
                test.expect(!test.outcome.failed() && test.body.getBlockPos().equals(home), "failed return " + test.outcome);
                test.expect(BlockPos.stream(plant.add(-2, 0, -2), plant.add(1, 0, 2))
                    .anyMatch(cell -> context.getWorld().isAir(cell)), "left every plant behind");
                test.expect(!facts.has("leafLitter") && !facts.has("boneMealUsed")
                    && facts.get("seedsPicked").getAsInt() == test.count(Items.WHEAT_SEEDS), "invented ingredients or seeds");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 2000, skyAccess = true, environment = "deskpet-gametest:garden")
    public void finishesAnInterruptedGardenWithTheFertilizerInHerPack(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12));
        OwnerBlocks.builtHome(her.abs(2, 1, 10), her.abs(6, 5, 14));
        var home = her.abs(4, 2, 12);
        var turf = her.abs(17, 1, 12);
        for (int x = 7; x <= 21; x++) for (int z = 2; z <= 21; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.GRASS_BLOCK);
        her.body.setHealth(1);
        context.waitAndRun(4, () -> {
            her.expect(SeedGarden.resume(home, turf).start(her.body).failed(), "resumed without bone meal");
            her.give(new ItemStack(Items.BONE_MEAL, 2));
            OwnerBlocks.placed(turf.north(5));
            her.expect(SeedGarden.resume(home, turf).start(her.body).failed(), "grew grass on a protected patch");
            OwnerBlocks.removed(turf.north(5));
            her.run(SeedGarden.resume(home, turf), test -> {
                var facts = test.outcome.facts();
                test.expect(!test.outcome.failed() && test.body.getBlockPos().equals(home), "did not return " + test.outcome);
                test.expect(!facts.has("leafLitter") && !facts.has("at") && facts.has("boneMealUsed")
                    && test.count(Items.BONE_MEAL) == 1, "incorrect fertilizer cost " + facts);
                test.expect(facts.get("seedsPicked").getAsInt() == test.count(Items.WHEAT_SEEDS), "wrong harvest");
            });
        });
    }

    private void wildCompost(TestContext context, boolean forage) {
        int initial = forage ? 10 : 40;
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12)).give(new ItemStack(Items.COMPOSTER))
            .give(new ItemStack(Items.LEAF_LITTER, initial));
        OwnerBlocks.builtHome(her.abs(2, 1, 10), her.abs(6, 5, 14));
        var home = her.abs(4, 2, 12);
        var turf = her.abs(17, 1, 12);
        for (int x = 7; x <= 21; x++) for (int z = 2; z <= 21; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.GRASS_BLOCK);
        if (forage) for (int x = 13; x <= 16; x++) for (int z = 9; z <= 15; z += 2)
            context.setBlockState(new BlockPos(x, 2, z), Blocks.LEAF_LITTER);
        her.body.setHealth(1);
        her.body.getHungerManager().setFoodLevel(6);
        context.waitAndRun(4, () -> {
            OwnerBlocks.placed(turf.north(5));
            her.expect(new SeedGarden(home, turf, 40).start(her.body).failed(), "started on protected ground");
            OwnerBlocks.removed(turf.north(5));
            her.run(new SeedGarden(home, turf, 40), test -> {
                var facts = test.outcome.facts();
                test.expect(test.body.getBlockPos().equals(home) && test.body.getHealth() == 1, "lost health or failed to return " + facts);
                int gathered = facts.has("leavesPicked") ? facts.get("leavesPicked").getAsInt() : 0;
                test.expect(!forage || gathered > 0, "ignored the fallen leaves " + facts);
                test.expect(facts.has("leafLitter") && test.count(Items.COMPOSTER) == 0
                    && initial + gathered - test.count(Items.LEAF_LITTER) == facts.get("leafLitter").getAsInt(), "missing compost receipt " + facts);
                if (facts.get("boneMeal").getAsInt() == 1)
                    test.expect(facts.has("boneMealUsed") && test.count(Items.BONE_MEAL) == 0, "unused fertilizer " + facts);
                else test.expect(test.count(Items.LEAF_LITTER) == 0 && !facts.has("boneMealUsed"), "invented fertilizer");
                test.expect(facts.get("seedsPicked").getAsInt() == test.count(Items.WHEAT_SEEDS), "invented seeds");
            });
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void neverFeedsHerLastSowingToAComposter(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(7, 2, 6)).give(new ItemStack(Items.WHEAT_SEEDS, 17));
        context.setBlockState(new BlockPos(7, 1, 8), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(7, 2, 8), Blocks.WHEAT);
        context.setBlockState(new BlockPos(6, 2, 6), Blocks.COMPOSTER);
        her.run(new Compost(her.abs(7, 1, 8), her.abs(6, 2, 6), 500), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.WHEAT_SEEDS) == 16, "reserve spent");
            test.expect(test.count(Items.BONE_MEAL) == 0 && test.outcome.facts().get("used").getAsInt() == 1
                && test.outcome.facts().get("boneMeal").getAsInt() == 0, "unearned fertiliser");
            test.expect(context.getBlockState(new BlockPos(6, 2, 6)).get(net.minecraft.block.ComposterBlock.LEVEL) == 1,
                "did not use vanilla compost");
        });
    }

    @GameTest(structure = YARD, maxTicks = 500, skyAccess = true)
    public void craftsAndPlacesABinThenUsesTheRealDrops(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(7, 2, 6)).give(new ItemStack(Items.WHEAT_SEEDS, 64))
            .give(new ItemStack(Items.OAK_PLANKS, 6));
        var field = her.abs(7, 1, 8);
        context.setBlockState(new BlockPos(7, 1, 8), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(7, 2, 8), Blocks.WHEAT);
        context.setBlockState(new BlockPos(6, 1, 4), Blocks.GRASS_BLOCK);
        context.setBlockState(new BlockPos(8, 2, 6), Blocks.CRAFTING_TABLE);
        var slabs = new Craft("minecraft:oak_slab", 7, true).start(her.body);
        her.expect(slabs.status() == Outcome.Status.OK, "slabs " + slabs);
        var binCraft = new Craft("minecraft:composter", 1, true).start(her.body);
        her.expect(binCraft.status() == Outcome.Status.OK, "composter " + binCraft);
        var installed = new Compost(field, null, 0).start(her.body);
        her.expect(installed.status() == Outcome.Status.OK && her.count(Items.COMPOSTER) == 0, "install " + installed);
        var at = installed.facts().getAsJsonArray("at");
        var bin = new BlockPos(at.get(0).getAsInt(), at.get(1).getAsInt(), at.get(2).getAsInt());
        her.expect(her.body.getWorld().getBlockState(bin).isOf(Blocks.COMPOSTER), "no bin");
        her.run(new Compost(field, bin, 40), test -> {
            var report = test.outcome.facts();
            test.expect(test.outcome.status() == Outcome.Status.OK, "cycle " + test.outcome);
            int used = report.get("used").getAsInt(), collected = report.get("boneMeal").getAsInt();
            test.expect(used <= 40 && used >= 7 && test.count(Items.WHEAT_SEEDS) == 64 - used, "inventory");
            test.expect(collected == test.count(Items.BONE_MEAL) && (collected == 1 || used == 40), "no real pickup");
            test.expect(context.getBlockState(new BlockPos(7, 2, 8)).isOf(Blocks.WHEAT), "field damaged");
        });
    }

    @GameTest(structure = YARD, maxTicks = 600, skyAccess = true)
    public void walksFromTheReadyBinAndFeedsHerYoungWheat(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(8, 2, 6)).give(new ItemStack(Items.WHEAT_SEEDS, 19));
        context.setBlockState(new BlockPos(7, 1, 9), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(7, 2, 9), Blocks.WHEAT);
        var field = her.abs(7, 1, 9);
        var bin = her.abs(5, 2, 5);
        context.setBlockState(new BlockPos(5, 2, 5), Blocks.COMPOSTER.getDefaultState().with(net.minecraft.block.ComposterBlock.LEVEL, 8));
        her.run(TestBody.inOrder(new Compost(field, bin, 12), new Farm(field, 4, 0, false, false, true)), test -> {
            var facts = test.outcome.facts();
            test.expect(facts != null && facts.has("boneMealUsed") && facts.get("boneMealUsed").getAsInt() == 1,
                "bin did not supply the field");
            test.expect(test.count(Items.BONE_MEAL) == 0 && test.count(Items.WHEAT_SEEDS) == 19, "inventory mismatch");
            test.expect(test.body.getWorld().getBlockState(bin).get(net.minecraft.block.ComposterBlock.LEVEL) == 0, "bin not emptied");
            test.expect(test.body.getWorld().getBlockState(field.up()).get(net.minecraft.block.CropBlock.AGE) >= 2, "no growth");
        });
    }

    @GameTest(structure = YARD, maxTicks = 500)
    public void followsHerActualCompostDropEvenWhenAnotherItemArrives(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(9, 2, 6)).give(new ItemStack(Items.WHEAT_SEEDS, 22));
        context.setBlockState(new BlockPos(7, 1, 8), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(7, 2, 8), Blocks.WHEAT);
        var field = her.abs(7, 1, 8);
        var bin = her.abs(6, 2, 6);
        var full = Blocks.COMPOSTER.getDefaultState().with(net.minecraft.block.ComposterBlock.LEVEL, 8);
        context.setBlockState(new BlockPos(6, 2, 6), full);
        int[] age = {0};
        var world = context.getWorld();
        context.runAtEveryTick(() -> {
            if (world.getBlockState(bin).get(net.minecraft.block.ComposterBlock.LEVEL) != 0) return;
            if (++age[0] == 1) her.give(new ItemStack(Items.BONE_MEAL));
            if (age[0] == 14) {
                // A bounce after the first approach was chosen.
                for (var item : world.getEntitiesByClass(net.minecraft.entity.ItemEntity.class,
                        new net.minecraft.util.math.Box(bin).expand(3), e -> e.getStack().isOf(Items.BONE_MEAL))) {
                    item.setPosition(bin.getX() - 1.5, bin.getY() + 0.1, bin.getZ() + 1.5);
                    item.setVelocity(0, 0, 0);
                }
            }
        });
        her.run(new Compost(field, bin, 12), test -> {
            test.expect(test.count(Items.BONE_MEAL) == 2, "credited unrelated bone meal");
            test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.facts().get("boneMeal").getAsInt() == 1,
                "missed the bin's own drop");
        });
    }

    @GameTest(structure = YARD, maxTicks = 140)
    public void reachesBoneMealBalancedOnTheOutsideOfTheRim(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8));
        context.setBlockState(new BlockPos(7, 1, 8), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(7, 2, 8), Blocks.WHEAT);
        var field = her.abs(7, 1, 8);
        var bin = her.abs(6, 2, 6);
        context.setBlockState(new BlockPos(6, 2, 6), Blocks.COMPOSTER.getDefaultState()
            .with(net.minecraft.block.ComposterBlock.LEVEL, 8));
        var world = context.getWorld();
        boolean[] onRim = {false};
        context.runAtEveryTick(() -> {
            if (onRim[0]) return;
            for (var item : world.getEntitiesByClass(net.minecraft.entity.ItemEntity.class,
                    new net.minecraft.util.math.Box(bin).expand(2), e -> e.getStack().isOf(Items.BONE_MEAL))) {
                // The centre of the item hangs over the next cell but the
                // edge of its hitbox is still supported by the bin.
                item.setPosition(bin.getX() + 0.5, bin.getY() + 1, bin.getZ() + 1.04);
                item.setVelocity(0, 0, 0);
                onRim[0] = true;
            }
        });
        her.run(new Compost(field, bin, 12), test -> {
            test.expect(onRim[0], "test did not move the ejection onto the rim");
            test.expect(test.count(Items.BONE_MEAL) == 1 && !test.outcome.failed(), "could not step up to the rim");
        });
    }

    @GameTest(structure = YARD, maxTicks = 120)
    public void onlyPicksUpCompostFromTheUnclaimedBin(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(7, 2, 6)).give(new ItemStack(Items.WHEAT_SEEDS, 22));
        context.setBlockState(new BlockPos(7, 1, 8), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(7, 2, 8), Blocks.WHEAT);
        var field = her.abs(7, 1, 8);
        var bin = her.abs(6, 2, 6);
        context.setBlockState(new BlockPos(6, 2, 6), Blocks.COMPOSTER.getDefaultState().with(net.minecraft.block.ComposterBlock.LEVEL, 8));
        OwnerBlocks.placed(bin);
        try {
            her.expect(new Compost(field, bin, 12).start(her.body).failed(), "used owner's bin");
        } finally { OwnerBlocks.removed(bin); }
        her.run(new Compost(field, bin, 12), test -> {
            test.expect(test.count(Items.BONE_MEAL) == 1 && test.count(Items.WHEAT_SEEDS) == 22, "no physical pickup");
            test.expect(test.outcome.facts().get("boneMeal").getAsInt() == 1, "bad receipt");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void dyesMixedWoolFromDandelions(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.DANDELION, 3))
            .give(new ItemStack(Items.BLACK_WOOL)).give(new ItemStack(Items.WHITE_WOOL, 2));
        her.run(new Craft("minecraft:yellow_dye", 3), test -> {
            test.expect(new Craft("minecraft:yellow_wool", 3).start(test.body).status() == Outcome.Status.OK, "no matching wool");
            test.expect(test.count(Items.YELLOW_WOOL) == 3 && test.count(Items.YELLOW_DYE) == 0, "incorrect wool or dye counts");
        });
    }

    @GameTest(structure = YARD, maxTicks = 400, skyAccess = true)
    public void gathersOneCompleteColourForHerBed(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(7, 2, 7)).give(new ItemStack(Items.BLUE_WOOL))
            .give(new ItemStack(Items.GRAY_WOOL)).give(new ItemStack(Items.WHITE_WOOL)).give(new ItemStack(Items.OAK_PLANKS, 3));
        context.setBlockState(new BlockPos(7, 2, 12), Blocks.CRAFTING_TABLE);
        for (int x : new int[] { 3, 6, 8, 9, 11 }) {
            var at = new BlockPos(x, 2, 6);
            context.setBlockState(at.down(), Blocks.GRASS_BLOCK);
            context.setBlockState(at, x == 6 ? Blocks.DANDELION : Blocks.CORNFLOWER);
        }
        var kept = her.abs(3, 2, 6);
        OwnerBlocks.placed(kept);
        var choices = com.google.gson.JsonParser.parseString("""
            [{"blocks":["minecraft:dandelion"],"count":3},{"blocks":["minecraft:cornflower"],"count":2}]
            """).getAsJsonArray();
        // The last pickup can be outside crafting range. Allow the skill to
        // actually walk to the table, just as she does in a survival world.
        context.waitAndRun(5, () -> her.run(TestBody.inOrder(Mine.bedFlowers(her.body, choices, 12),
                new Craft("minecraft:blue_dye", 2), new Craft("minecraft:blue_wool", 2),
                new Craft("minecraft:blue_bed", 1)), test -> {
            OwnerBlocks.removed(kept);
            int spare = 0;
            for (int x : new int[] {8, 9, 11})
                if (context.getBlockState(new BlockPos(x, 2, 6)).isOf(Blocks.CORNFLOWER)) spare++;
            test.expect(spare == 1 && context.getBlockState(new BlockPos(6, 2, 6)).isOf(Blocks.DANDELION)
                && test.count(Items.CORNFLOWER) == 0 && test.count(Items.DANDELION) == 0,
                "mixed or excess flowers " + test.count(Items.CORNFLOWER) + "/" + test.count(Items.DANDELION) + " spare " + spare);
            test.expect(context.getBlockState(new BlockPos(3, 2, 6)).isOf(Blocks.CORNFLOWER), "picked a protected flower");
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.BLUE_BED) == 1
                && test.count(Items.BLUE_WOOL) == 0 && test.count(Items.BLUE_DYE) == 0, "no bed");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 100, skyAccess = true)
    public void skipsIncompleteWildFlowerSetsAndKeepsPlayerGardens(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(7, 2, 7));
        for (int x : new int[] { 5, 6, 11 }) {
            var at = new BlockPos(x, 2, 6);
            context.setBlockState(at.down(), Blocks.GRASS_BLOCK);
            context.setBlockState(at, Blocks.POPPY);
        }
        var kept = her.abs(5, 2, 6);
        OwnerBlocks.placed(kept);
        var groups = com.google.gson.JsonParser.parseString("""
            [{"blocks":["minecraft:poppy","minecraft:red_tulip"],"count":2}]
            """).getAsJsonArray();
        var task = Mine.bedFlowers(her.body, groups, 8);
        her.run(task, test -> {
            OwnerBlocks.removed(kept);
            test.expect(test.outcome.failed() && "none_nearby".equals(test.outcome.reason()), "searched past the wild set");
            for (int x : new int[] { 5, 6, 11 })
                test.expect(context.getBlockState(new BlockPos(x, 2, 6)).isOf(Blocks.POPPY), "picked a flower");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void dyesAFullBedFromMixedWoolAndCocoa(TestContext context) {
        // 1104715406, one black and two white wool at the jungle hut.
        context.setBlockState(new BlockPos(7, 2, 6), Blocks.CRAFTING_TABLE);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.COCOA_BEANS, 3))
            .give(new ItemStack(Items.BLACK_WOOL)).give(new ItemStack(Items.WHITE_WOOL, 2))
            .give(new ItemStack(Items.OAK_PLANKS, 3));
        her.run(TestBody.inOrder(new Craft("minecraft:brown_dye", 3), new Craft("minecraft:brown_wool", 3),
                new Craft("minecraft:brown_bed", 1)), test -> {
            test.expect(!test.outcome.failed() && test.count(Items.BROWN_BED) == 1, "no cocoa bed " + test.outcome);
            for (var used : new net.minecraft.item.Item[]{Items.COCOA_BEANS, Items.BROWN_DYE, Items.WHITE_WOOL,
                    Items.BLACK_WOOL, Items.BROWN_WOOL, Items.OAK_PLANKS})
                test.expect(test.count(used) == 0, "unused bed material " + used);
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void matchesBedWoolWithBoneDye(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.BONE))
            .give(new ItemStack(Items.LIGHT_GRAY_WOOL, 2)).give(new ItemStack(Items.WHITE_WOOL));
        her.run(new Craft("minecraft:bone_meal", 3), test -> {
            test.expect(new Craft("minecraft:white_dye", 2).start(test.body).status() == Outcome.Status.OK, "no dye");
            test.expect(new Craft("minecraft:white_wool", 2).start(test.body).status() == Outcome.Status.OK, "no matching wool");
            test.expect(test.count(Items.WHITE_WOOL) == 3 && test.count(Items.LIGHT_GRAY_WOOL) == 0, "incorrect wool counts");
            test.expect(test.count(Items.BONE_MEAL) == 1 && test.count(Items.WHITE_DYE) == 0, "wasted dye");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void makesWhiteWoolFromStringByHand(TestContext context) {
        // Four string, a two-by-two recipe: the wool for a bed where sheep are few. The light gray wool she carries
        // must not be dyed or used up.
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.STRING, 5)).give(new ItemStack(Items.LIGHT_GRAY_WOOL, 1));
        her.run(new Craft("minecraft:white_wool", 1), test -> {
            test.expect(test.count(Items.WHITE_WOOL) == 1, "white wool " + test.count(Items.WHITE_WOOL));
            test.expect(test.count(Items.STRING) == 1, "string left " + test.count(Items.STRING));
            test.expect(test.count(Items.LIGHT_GRAY_WOOL) == 1, "light gray wool " + test.count(Items.LIGHT_GRAY_WOOL));
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void shelteredCraftNeverLeavesToUseADistantTable(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3)).give(new ItemStack(Items.WHEAT, 3));
        context.setBlockState(new BlockPos(10, 2, 9), Blocks.CRAFTING_TABLE);
        Outcome far = new Craft("minecraft:bread", 1, true).start(her.body);
        if (!far.failed() || her.count(Items.WHEAT) != 3) throw context.createError("walked or used a remote table");
        context.setBlockState(new BlockPos(4, 2, 3), Blocks.CRAFTING_TABLE);
        her.run(new Craft("minecraft:bread", 1, true), test -> {
            test.expect(test.count(Items.BREAD) == 1 && test.count(Items.WHEAT) == 0, "did not bake in place");
            test.expect(test.body.getBlockPos().equals(test.abs(3, 2, 3)), "left shelter to bake");
        });
    }

    @GameTest(structure = YARD, maxTicks = 200)
    public void needsATableForAPickaxeThenWalksToOne(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 2)).give(new ItemStack(Items.OAK_PLANKS, 3)).give(new ItemStack(Items.STICK, 2));
        // Tests stand about 41 blocks apart and she looks 24 blocks for a table: a neighbouring test's table
        // can be in reach (1 run in 8), and then "no table near" is not what is being tested.
        boolean neighbourTable = !dev.deskpet.minecraft.life.Things.find(her.body.getWorld(), her.body.getBlockPos(), 24, 8, 8,
            state -> state.isOf(Blocks.CRAFTING_TABLE), pos -> true, 1).isEmpty();
        if (!neighbourTable) {
            Outcome first = new Craft("minecraft:wooden_pickaxe", 1).start(her.body);
            if (!(first.failed() && "material".equals(first.kind()))) throw context.createError("crafted without a table: " + first.toJson());
        }
        context.setBlockState(new BlockPos(9, 2, 9), Blocks.CRAFTING_TABLE);
        her.run(new Craft("minecraft:wooden_pickaxe", 1), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not craft at the table");
            test.expect(test.count(Items.WOODEN_PICKAXE) == 1 && test.count(Items.OAK_PLANKS) == 0 && test.count(Items.STICK) == 0, "wrong inventory");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void namesTheMissingIngredient(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6)).give(new ItemStack(Items.OAK_PLANKS, 1));
        her.run(new Craft("minecraft:stick", 4), test -> {
            test.expect(test.outcome.failed() && "material".equals(test.outcome.kind()), "should be missing material");
            test.expect(test.outcome.facts().get("need").getAsString().equals("#minecraft:planks"), "named " + test.outcome.facts());
        });
    }

    @GameTest(structure = ARENA, maxTicks = 200, skyAccess = true)
    public void coversTheWorkshopCornerFromTheFloorDirectlyUnderneath(TestContext context) {
        // 1975788054: two exposed eaves meet above the last walkable cell.
        var feet = new BlockPos(12, 5, 12);
        context.setBlockState(feet.down(), Blocks.BIRCH_PLANKS);
        context.setBlockState(feet.up(2).north(), Blocks.BIRCH_PLANKS);
        context.setBlockState(feet.up(2).east(), Blocks.COBBLESTONE);
        var her = TestBody.spawn(context, feet).give(new ItemStack(Items.COBBLESTONE));
        her.run(new Place(stack -> stack.isOf(Items.COBBLESTONE), "minecraft:cobblestone", her.abs(12, 7, 12)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.COBBLESTONE) == 0
                && context.getBlockState(feet.up(2)).isOf(Blocks.COBBLESTONE), "did not close the eaves " + test.outcome);
            test.expect(context.getBlockState(feet.up()).isAir() && test.body.getHealth() == 20, "blocked headroom");
        });
    }

    @GameTest(structure = YARD, maxTicks = 200)
    public void placesABlockWhereAsked(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 2)).give(new ItemStack(Items.CRAFTING_TABLE));
        her.run(new Place(stack -> stack.isOf(Items.CRAFTING_TABLE), "minecraft:crafting_table", her.abs(8, 2, 8)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not place");
            test.expect(context.getBlockState(new BlockPos(8, 2, 8)).isOf(Blocks.CRAFTING_TABLE), "no table at the spot");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 400, skyAccess = true)
    public void closesTheLastEaveAboveAPostFromTheGround(TestContext context) {
        // The next missing cell on 1975788054 is above the post itself.
        // The centre of each side is hidden but an upper corner is visible.
        var cell = new BlockPos(13, 5, 11);
        for (int y = 1; y <= 3; y++) context.setBlockState(cell.down(y), Blocks.BIRCH_LOG);
        context.setBlockState(cell.north(), Blocks.COBBLESTONE);
        context.setBlockState(cell.east(), Blocks.COBBLESTONE);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.COBBLESTONE));
        her.run(new Place(stack -> stack.isOf(Items.COBBLESTONE), "minecraft:cobblestone", her.abs(13, 5, 11)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.COBBLESTONE) == 0
                && context.getBlockState(cell).isOf(Blocks.COBBLESTONE), "could not reach the last corner " + test.outcome);
            test.expect(context.getBlockState(cell.down()).isOf(Blocks.BIRCH_LOG) && test.body.getHealth() == 20, "damaged post");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 240, skyAccess = true)
    public void placesAPorchTorchFromTheAdjacentLowerStep(TestContext context) {
        var lamp = new BlockPos(12, 5, 12);
        context.setBlockState(lamp.down(), Blocks.COBBLESTONE);
        context.setBlockState(lamp.west().down(2), Blocks.COBBLESTONE);
        var her = TestBody.spawn(context, lamp.west().down()).give(new ItemStack(Items.TORCH));
        her.run(new Place(stack -> stack.isOf(Items.TORCH), "minecraft:torch", her.abs(12, 5, 12)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.TORCH) == 0
                && context.getBlockState(lamp).isOf(Blocks.TORCH), "missed the doorstep lamp " + test.outcome);
        });
    }

    @GameTest(structure = YARD, maxTicks = 200)
    public void placesIntoGrassByReplacingIt(TestContext context) {
        context.setBlockState(new BlockPos(8, 2, 8), Blocks.SHORT_GRASS);
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3)).give(new ItemStack(Items.CRAFTING_TABLE));
        her.run(new Place(stack -> stack.isOf(Items.CRAFTING_TABLE), "minecraft:crafting_table", her.abs(8, 2, 8)), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not place");
            test.expect(context.getBlockState(new BlockPos(8, 2, 8)).isOf(Blocks.CRAFTING_TABLE), "grass still there");
        });
    }

    @GameTest(structure = YARD, maxTicks = 60)
    public void shelteredPantryCannotStartAWalk(TestContext context) {
        BlockPos pantry = new BlockPos(7, 2, 6);
        context.setBlockState(pantry, Blocks.CHEST);
        context.setBlockState(new BlockPos(10, 2, 10), Blocks.CHEST);
        var chest = context.getBlockEntity(pantry, ChestBlockEntity.class);
        chest.setStack(0, new ItemStack(Items.BREAD, 3));
        var her = TestBody.spawn(context, new BlockPos(5, 2, 6));
        var far = new ChestSkill(her.abs(10, 2, 10), true, stack -> stack.isOf(Items.BREAD), 2, true);
        her.expect(far.start(her.body).failed() && !her.body.navigator.active(), "started an outdoor trip for food");
        her.run(new ChestSkill(her.abs(7, 2, 6), true, stack -> stack.isOf(Items.BREAD), 2, true), test -> {
            test.expect(test.outcome.progress() && test.count(Items.BREAD) == 2 && chest.getStack(0).getCount() == 1, "bad transfer");
            test.expect(!test.body.navigator.active() && test.body.getBlockPos().equals(test.abs(5, 2, 6)), "left shelter");
        });
    }

    @GameTest(structure = YARD, maxTicks = 300)
    public void storesAndTakesFromAChest(TestContext context) {
        context.setBlockState(new BlockPos(8, 2, 8), Blocks.CHEST.getDefaultState());
        var her = TestBody.spawn(context, new BlockPos(2, 2, 2)).give(new ItemStack(Items.COBBLESTONE, 20)).give(new ItemStack(Items.BREAD, 3));
        her.run(new ChestSkill(her.abs(8, 2, 8), false, stack -> stack.isOf(Items.COBBLESTONE), 64), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not store");
            test.expect(test.count(Items.COBBLESTONE) == 0 && test.count(Items.BREAD) == 3, "stored the wrong things");
            var chest = context.getBlockEntity(new BlockPos(8, 2, 8), ChestBlockEntity.class);
            int inChest = 0;
            for (int slot = 0; slot < chest.size(); slot++) if (chest.getStack(slot).isOf(Items.COBBLESTONE)) inChest += chest.getStack(slot).getCount();
            test.expect(inChest == 20, "chest has " + inChest);
            var take = new ChestSkill(test.abs(8, 2, 8), true, stack -> stack.isOf(Items.COBBLESTONE), 64);
            test.expect(take.start(test.body).status() == Outcome.Status.OK && test.count(Items.COBBLESTONE) == 20, "did not take back");
        });
    }

    @GameTest(structure = YARD, maxTicks = 300)
    public void storesOneLogFromFourteen(TestContext context) {
        var pos = new BlockPos(8, 2, 8);
        context.setBlockState(pos, Blocks.CHEST.getDefaultState());
        var chest = context.getBlockEntity(pos, ChestBlockEntity.class);
        chest.setStack(0, new ItemStack(Items.OAK_LOG, 14));
        var her = TestBody.spawn(context, new BlockPos(2, 2, 2)).give(new ItemStack(Items.OAK_LOG, 14));
        her.run(new ChestSkill(her.abs(8, 2, 8), false, stack -> stack.isOf(Items.OAK_LOG), 1), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not store");
            test.expect(test.count(Items.OAK_LOG) == 13 && chest.getStack(0).getCount() == 15, "stored more than requested");
            test.expect(test.body.currentScreenHandler.getCursorStack().isEmpty(), "left something on the cursor");
        });
    }

    @GameTest(structure = YARD, maxTicks = 100)
    public void handsOnlyRequestedLogsToANearbyPlayerWithoutDroppingSurplus(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 4)).give(new ItemStack(Items.OAK_LOG, 14));
        var player = TestBody.spawn(context, new BlockPos(6, 2, 4)).give(new ItemStack(Items.OAK_LOG, 63));
        context.addInstantFinalTask(() -> {
            try {
                int handed = her.body.hands.handOver(player.body, stack -> stack.isOf(Items.OAK_LOG), 3);
                her.expect(handed == 3 && her.count(Items.OAK_LOG) == 11 && player.count(Items.OAK_LOG) == 66,
                    "did not split the handover across slots");
                for (int n = 0; n < 36; n++) player.body.getInventory().setStack(n, new ItemStack(Items.COBBLESTONE, 64));
                int full = her.body.hands.handOver(player.body, stack -> stack.isOf(Items.OAK_LOG), 3);
                her.expect(full == 0 && her.count(Items.OAK_LOG) == 11 && player.count(Items.COBBLESTONE) == 36 * 64,
                    "a full backpack lost items");
                player.body.getInventory().clear();
                context.setBlockState(new BlockPos(5, 3, 4), Blocks.STONE);
                int hidden = her.body.hands.handOver(player.body, stack -> stack.isOf(Items.OAK_LOG), 3);
                her.expect(hidden == 0 && her.count(Items.OAK_LOG) == 11 && player.count(Items.OAK_LOG) == 0,
                    "passed logs through a wall");
            } finally {
                if (!player.body.isRemoved()) dev.deskpet.minecraft.life.HerPresence.leave(player.body);
                if (!her.body.isRemoved()) dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            }
        });
    }

    @GameTest(structure = YARD, maxTicks = 300)
    public void plantsOneRequestedPlotWithoutHarvestingOtherRows(TestContext context) {
        context.setBlockState(new BlockPos(6, 1, 5), Blocks.WATER);
        for (int x = 5; x <= 7; x++) context.setBlockState(new BlockPos(x, 1, 6), Blocks.FARMLAND);
        var ripe = new BlockPos(7, 2, 6);
        context.setBlockState(ripe, ((CropBlock) Blocks.WHEAT).withAge(7));
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8)).give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 6));
        her.run(new Farm(her.abs(6, 1, 6), 3, 1, true), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && test.count(Items.WHEAT_SEEDS) == 5, "expected one seed to be used");
            test.expect(context.getBlockState(ripe).equals(((CropBlock) Blocks.WHEAT).withAge(7)), "existing crop harvested");
            int sown = 0;
            for (int x = 5; x <= 6; x++) if (context.getBlockState(new BlockPos(x, 2, 6)).isOf(Blocks.WHEAT)) sown++;
            test.expect(sown == 1, "new crops " + sown);
        });
    }

    // In reach across a low wall but the top of the row is hidden. Walk around the
    // obstacle, leave the player's blocks intact and use exactly one seed for this job.
    @GameTest(structure = ARENA, maxTicks = 240)
    public void changesFootingToSowTheFarSideOfARow(TestContext context) {
        context.setBlockState(new BlockPos(12, 1, 13), Blocks.WATER);
        context.setBlockState(new BlockPos(12, 1, 12), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(10, 2, 12), Blocks.STONE);
        context.setBlockState(new BlockPos(10, 3, 12), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 12)).give(new ItemStack(Items.WHEAT_SEEDS, 2));
        her.run(new Farm(her.abs(12, 1, 12), 2, 1, true), test -> {
            test.expect(context.getBlockState(new BlockPos(12, 2, 12)).isOf(Blocks.WHEAT), "unplanted row");
            test.expect(context.getBlockState(new BlockPos(10, 2, 12)).isOf(Blocks.STONE)
                && context.getBlockState(new BlockPos(10, 3, 12)).isOf(Blocks.STONE), "broke the wall");
            test.expect(test.count(Items.WHEAT_SEEDS) == 1, "wrong number of seeds");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 240)
    public void movesToSeeTheTopBeforeTilling(TestContext context) {
        context.setBlockState(new BlockPos(12, 1, 13), Blocks.WATER);
        context.setBlockState(new BlockPos(12, 1, 12), Blocks.GRASS_BLOCK);
        context.setBlockState(new BlockPos(10, 2, 12), Blocks.STONE);
        context.setBlockState(new BlockPos(10, 3, 12), Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 12))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 2));
        her.run(new Farm(her.abs(12, 1, 12), 2, 1, true), test -> {
            test.expect(context.getBlockState(new BlockPos(12, 1, 12)).isOf(Blocks.FARMLAND), "untouched grass");
            test.expect(context.getBlockState(new BlockPos(12, 2, 12)).isOf(Blocks.WHEAT), "tilled without sowing");
            test.expect(test.count(Items.WHEAT_SEEDS) == 1, "wrong number of seeds");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 500)
    public void leavesWheatStandingAndFillsTheGap(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 10)).give(new ItemStack(Items.WHEAT_SEEDS, 4));
        var plot = new BlockPos(12, 1, 12);
        for (var soil : List.of(plot, plot.east())) context.setBlockState(soil, Blocks.FARMLAND);
        var ripe = ((CropBlock) Blocks.WHEAT).withAge(7);
        context.setBlockState(plot.up(), ripe);
        her.run(new Farm(context.getAbsolutePos(plot), 4, 0, false, false, false, true), test -> {
            var facts = test.outcome.facts();
            test.expect(test.count(Items.WHEAT) == 0 && facts.get("harvested").getAsInt() == 0
                && context.getBlockState(plot.up()) == ripe, "wasted a ripe crop " + facts);
            test.expect(test.count(Items.WHEAT_SEEDS) == 3 && context.getBlockState(plot.east().up()).isOf(Blocks.WHEAT)
                && facts.get("sown").getAsInt() == 1 && facts.get("growing").getAsInt() == 2, "missed the gap " + facts);
        });
    }

    @GameTest(structure = ARENA, maxTicks = 500)
    public void resowsDryWheatBeforeWalkingAfterTheDrops(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 10)).give(new ItemStack(Items.WHEAT_SEEDS));
        var plot = new BlockPos(12, 1, 12);
        var wheat = (CropBlock) Blocks.WHEAT;
        context.setBlockState(plot, Blocks.FARMLAND);
        context.setBlockState(plot.up(), wheat.withAge(7));
        // Model the dry farmland random tick while the grain is still in pickup delay.
        context.waitAndRun(3, () -> {
            if (context.getBlockState(plot.up()).isAir()) context.setBlockState(plot, Blocks.DIRT);
        });
        her.run(new Farm(context.getAbsolutePos(plot), 4, 0), test -> {
            var facts = test.outcome.facts();
            test.expect(test.count(Items.WHEAT) == 1 && facts.get("harvested").getAsInt() == 1, "missing the harvest");
            test.expect(context.getBlockState(plot.up()).isOf(wheat) && facts.get("sown").getAsInt() == 1
                && facts.get("growing").getAsInt() == 1, "dry soil reverted before the second sowing");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 500)
    public void feedsOnlyHerWheatAndActuallyHarvestsTheGrain(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 10))
            .give(new ItemStack(Items.BONE_MEAL, 4)).give(new ItemStack(Items.WHEAT_SEEDS, 2));
        var plot = new BlockPos(12, 1, 12);
        var other = plot.west(4);
        var wheat = (CropBlock) Blocks.WHEAT;
        for (var soil : List.of(plot, other)) {
            context.setBlockState(soil, Blocks.FARMLAND);
            context.setBlockState(soil.up(), wheat.withAge(6));
        }
        var protectedWheat = context.getAbsolutePos(other.up());
        OwnerBlocks.placed(protectedWheat);
        her.run(new Farm(context.getAbsolutePos(plot), 4, 0, false, false, true), test -> {
            OwnerBlocks.removed(protectedWheat);
            var facts = test.outcome.facts();
            test.expect(test.count(Items.BONE_MEAL) == 3 && facts.get("boneMealUsed").getAsInt() == 1, "did not use one dose");
            test.expect(test.count(Items.WHEAT) == 1 && facts.get("harvested").getAsInt() == 1, "missing grain");
            test.expect(context.getBlockState(other.up()).isOf(wheat), "touched protected wheat");
            test.expect(context.getBlockState(plot.up()).isOf(wheat) && facts.get("growing").getAsInt() == 1
                && facts.has("cropAge"), "did not replant and survey");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900)
    public void harvestsRipeWheatAndSowsAgain(TestContext context) {
        context.setBlockState(new BlockPos(12, 1, 12), Blocks.WATER);
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) {
            if (x == 12 && z == 12) continue;
            context.setBlockState(new BlockPos(x, 1, z), Blocks.FARMLAND);
            context.setBlockState(new BlockPos(x, 2, z), ((CropBlock) Blocks.WHEAT).withAge(7));
        }
        var her = TestBody.spawn(context, new BlockPos(4, 2, 4));
        her.run(new Farm(her.abs(12, 1, 12), 3, 0), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not farm");
            test.expect(test.count(Items.WHEAT) >= 20, "wheat " + test.count(Items.WHEAT));
            int sown = 0;
            for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) if (context.getBlockState(new BlockPos(x, 2, z)).isOf(Blocks.WHEAT)) sown++;
            test.expect(sown >= 20, "sown " + sown);
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true)
    public void startsHerFieldByWaterBeyondTheHut(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3, 2, 12))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 6));
        context.setBlockState(new BlockPos(10, 1, 12), Blocks.WATER);
        context.setBlockState(new BlockPos(19, 1, 12), Blocks.WATER);
        var protectedPlot = her.abs(9, 1, 12);
        dev.deskpet.minecraft.life.OwnerBlocks.placed(protectedPlot);
        her.run(new Farm(her.abs(3, 1, 12), 6, 4, false, true), test -> {
            dev.deskpet.minecraft.life.OwnerBlocks.removed(protectedPlot);
            var facts = test.outcome.facts();
            test.expect(test.outcome.progress() && facts.get("sown").getAsInt() == 4, "no new field by the bank");
            var first = facts.getAsJsonArray("firstSown");
            var soil = new BlockPos(first.get(0).getAsInt(), first.get(1).getAsInt(), first.get(2).getAsInt());
            test.expect(soil.getX() >= her.abs(16, 1, 12).getX(), "chose the owner's bank");
            test.expect(test.body.getWorld().getBlockState(soil.up()).isOf(Blocks.WHEAT), "wrong crop coordinate");
            test.expect(!test.body.getWorld().getBlockState(protectedPlot).isOf(Blocks.FARMLAND), "tilled the owner's land");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true)
    public void prefersEnoughIrrigatedSoilOverASingleNearerBlock(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 4));
        for (int x = 2; x <= 21; x++) for (int z = 2; z <= 21; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.TERRACOTTA);
        var lone = new BlockPos(8, 1, 12);
        context.setBlockState(lone, Blocks.DIRT);
        context.setBlockState(lone.east(), Blocks.WATER);
        context.setBlockState(new BlockPos(17, 1, 12), Blocks.WATER);
        for (int x = 15; x <= 16; x++) for (int z = 11; z <= 12; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.GRASS_BLOCK);
        her.run(new Farm(her.abs(4, 1, 12), 6, 8, false, true), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.get("sown").getAsInt() == 4 && !facts.has("dryPlot"), "missed the larger bank");
            test.expect(context.getBlockState(lone).isOf(Blocks.DIRT), "tilled isolated soil");
            for (int x = 15; x <= 16; x++) for (int z = 11; z <= 12; z++)
                test.expect(context.getBlockState(new BlockPos(x, 2, z)).isOf(Blocks.WHEAT), "missing plant");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 850, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void fetchesOnlySticksFromWildBushesAndComesBack(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(10, 2, 12))
            .give(new ItemStack(Items.OAK_LOG, 2)).give(new ItemStack(Items.OAK_PLANKS, 2));
        for (int x : new int[]{6, 16, 18, 20}) {
            context.setBlockState(new BlockPos(x, 1, 12), Blocks.RED_SAND);
            context.setBlockState(new BlockPos(x, 2, 12), Blocks.DEAD_BUSH);
        }
        var kept = her.abs(6, 2, 12);
        OwnerBlocks.placed(kept);
        context.waitAndRun(3, () -> her.run(Mine.kindling(), test -> {
            OwnerBlocks.removed(kept);
            int removed = 0;
            for (int x : new int[]{16, 18, 20}) if (context.getBlockState(new BlockPos(x, 2, 12)).isAir()) removed++;
            test.expect(removed >= 1 && removed <= 2 && test.body.getWorld().getBlockState(kept).isOf(Blocks.DEAD_BUSH),
                "wrong bushes " + removed);
            test.expect(test.body.getBlockPos().equals(her.abs(10, 2, 12)), "did not come home");
            test.expect(test.count(Items.OAK_LOG) == 2 && test.count(Items.OAK_PLANKS) == 2, "spent bed materials");
            // Vanilla bushes can drop zero sticks. Only real pickups count.
            test.expect(test.outcome.facts().get("gained").getAsInt() == test.count(Items.STICK)
                && test.outcome.progress() == (test.count(Items.STICK) > 0), "reported phantom sticks");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void carriesRealDirtToPlantOnAStonySnowfield(TestContext context) {
        raisedPlot(context, true, true);
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void carriesRealDirtToPlantOnRedSand(TestContext context) {
        raisedPlot(context, false, true);
    }

    @GameTest(structure = ARENA, maxTicks = 1800, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void aFirstFarmResortsToCarriedDirtWhenTheWholeRidgeIsStone(TestContext context) {
        raisedPlot(context, true, false);
    }

    // Separate batch so concurrent farms and composters do not evict one another from the eight saved homes.
    @GameTest(structure = ARENA, maxTicks = 2000, skyAccess = true, environment = "deskpet-gametest:garden_trip")
    public void plantsTheLastSeedOnTheRidgeAndComesBack(TestContext context) {
        // Keep the surrounding flat world's grass below this ridge, including
        // the unmarked grass just beyond the edge of the test structure.
        for (int x = 1; x <= 21; x++) for (int z = 1; z <= 21; z++)
            context.setBlockState(new BlockPos(x, 9, z), x >= 13 && x <= 16 && z >= 11 && z <= 14 ? Blocks.DIRT : Blocks.STONE);
        var her = TestBody.spawn(context, new BlockPos(4, 10, 12)).give(new ItemStack(Items.WOODEN_HOE))
            .give(new ItemStack(Items.WHEAT_SEEDS));
        var home = her.abs(4, 10, 12);
        OwnerBlocks.builtHome(her.abs(2, 9, 10), her.abs(6, 13, 14));
        her.body.setHealth(1);
        her.body.getHungerManager().setFoodLevel(6);
        context.waitAndRun(4, () -> {
            her.expect(new GardenFarm(home, home.down(12), false, false).start(her.body).failed(), "visited a ravine");
            her.expect(new GardenFarm(home, home.east(10).down(), true, false).start(her.body).failed(), "moved the anchor");
            her.run(new GardenFarm(home, home.down(), true, false), test -> {
                var facts = test.outcome.facts();
                test.expect(!test.outcome.failed() && test.body.getBlockPos().equals(home) && test.body.getHealth() == 1,
                    "did not return safely " + test.body.getBlockPos() + " hp=" + test.body.getHealth() + " " + test.outcome);
                test.expect(facts.has("returned") && facts.get("sown").getAsInt() == 1 && facts.get("growing").getAsInt() == 1
                    && test.count(Items.WHEAT_SEEDS) == 0, "failed to use one seed " + facts);
                test.expect(BlockPos.stream(her.abs(13, 10, 11), her.abs(16, 10, 14))
                    .anyMatch(p -> context.getWorld().getBlockState(p).isOf(Blocks.WHEAT)), "no real crop");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 2100, skyAccess = true, environment = "deskpet-gametest:garden_trip")
    public void starvingFarmerCanReturnAboveAnIsolatedRockLedge(TestContext context) {
        var low = new BlockPos(5, 7, 12);
        context.setBlockState(low.down(), Blocks.ORANGE_TERRACOTTA);
        for (int x = 1; x <= 21; x++) for (int z = 5; z <= 19; z++) {
            context.setBlockState(new BlockPos(x, 13, z), Blocks.TERRACOTTA);
            context.setBlockState(new BlockPos(x, 16, z), Blocks.DIRT);
        }
        var mob = context.spawnMob(net.minecraft.entity.EntityType.CREEPER, low.up());
        mob.setAiDisabled(false);
        var her = TestBody.spawn(context, new BlockPos(6, 17, 12)).give(new ItemStack(Items.WOODEN_HOE));
        OwnerBlocks.builtHome(her.abs(4, 16, 10), her.abs(8, 20, 14));
        var home = her.abs(6, 17, 12);
        context.setBlockState(new BlockPos(15, 16, 12), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(15, 17, 12), Blocks.WHEAT.getDefaultState().with(net.minecraft.block.CropBlock.AGE, 7));
        her.body.setHealth(1);
        her.body.getHungerManager().setFoodLevel(0);
        java.util.function.BooleanSupplier isolated = () -> dev.deskpet.minecraft.life.LifeChannel.observe(context.getWorld().getServer(), her.body)
            .getAsJsonArray("threats").asList().stream().map(v -> v.getAsJsonObject())
            .anyMatch(t -> t.get("at").equals(Things.pos(mob.getBlockPos())) && t.has("ledgeBelow") && !t.has("confined"));
        context.waitAndRun(14, () -> {
            her.expect(mob.isOnGround() && mob.getBlockPos().equals(context.getAbsolutePos(low)), "mob missed the shelf");
            her.expect(isolated.getAsBoolean(), "the cliff stopped a trip to the ripe wheat");
            var plot = her.abs(15, 16, 12);
            var wheat = new BlockPos(15, 17, 12);
            var ripe = context.getBlockState(wheat);
            context.setBlockState(wheat, Blocks.WHEAT);
            her.expect(new GardenFarm(home, plot, false, false).start(her.body).failed(), "went out for an unripe crop");
            context.setBlockState(wheat, ripe);
            var first = new GardenFarm(home, plot, false, false);
            her.expect(first.start(her.body).running(), "did not start a safe trip");
            var link = low.south().east().down();
            context.setBlockState(link, Blocks.STONE);
            her.expect(!isolated.getAsBoolean(), "missed a diagonal route off the ledge");
            her.expect("garden_unsafe".equals(first.tick(her.body).reason()) && !her.body.navigator.active(),
                "continued walking after the terrain changed");
            her.expect(new GardenFarm(home, her.abs(15, 16, 12), false, false).start(her.body).failed(), "ignored a changed path");
            context.setBlockState(link, Blocks.AIR);
            mob.setTarget(her.body);
            her.expect(!isolated.getAsBoolean(), "ignored a targeting creeper");
            mob.setTarget(null);
            her.run(new GardenFarm(home, her.abs(15, 16, 12), false, false), test -> {
                mob.discard();
                test.expect(!test.outcome.failed() && test.count(Items.WHEAT) == 1 && test.body.getHealth() == 1
                    && test.body.navigator.feet().equals(home), "could not harvest and return safely " + test.outcome);
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 2000, skyAccess = true, environment = "deskpet-gametest:garden_trip")
    public void countsAnIndoorCornerAfterSurveyingAnUnripeField(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3, 2, 13)).give(new ItemStack(Items.WOODEN_HOE));
        OwnerBlocks.builtHome(her.abs(2, 1, 10), her.abs(6, 5, 14));
        var home = her.abs(4, 2, 12);
        context.setBlockState(new BlockPos(4, 2, 12), Blocks.CRAFTING_TABLE);
        context.setBlockState(new BlockPos(14, 1, 12), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(14, 2, 12), Blocks.WHEAT.getDefaultState().with(net.minecraft.block.CropBlock.AGE, 4));
        context.waitAndRun(4, () -> her.run(new GardenFarm(home, her.abs(14, 1, 12), false, false), test -> {
            var facts = test.outcome.facts();
            test.expect(!test.outcome.failed() && facts.has("returned") && facts.get("returned").getAsBoolean()
                && facts.get("growing").getAsInt() == 1 && facts.get("harvested").getAsInt() == 0,
                "forgot observed crop while standing inside " + test.outcome);
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 2000, skyAccess = true, environment = "deskpet-gametest:garden_trip")
    public void keepsHarvestFactsWhenTheWayBackIsBlocked(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(5, 2, 12)).give(new ItemStack(Items.WOODEN_HOE));
        OwnerBlocks.builtHome(her.abs(2, 1, 10), her.abs(6, 5, 14));
        var home = her.abs(4, 2, 12);
        context.setBlockState(new BlockPos(4, 2, 12), Blocks.CRAFTING_TABLE);
        context.setBlockState(new BlockPos(14, 1, 12), Blocks.FARMLAND);
        context.setBlockState(new BlockPos(14, 2, 12), Blocks.WHEAT.getDefaultState().with(net.minecraft.block.CropBlock.AGE, 7));
        context.waitAndRun(4, () -> her.run(new GardenFarm(home, her.abs(14, 1, 12), false, false), test -> {
            var facts = test.outcome.facts();
            test.expect(test.outcome.failed() && "garden_return".equals(test.outcome.reason()) && facts.has("returned")
                && !facts.get("returned").getAsBoolean() && facts.get("harvested").getAsInt() == 1
                && test.count(Items.WHEAT) == 1 && test.body.navigator.feet().getSquaredDistance(home) > 2,
                "lost field work or counted a failed return as safe " + test.outcome);
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 2000, skyAccess = true, environment = "deskpet-gametest:garden_trip")
    public void bringsRipeWheatBackWithoutLeavingTheRidge(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12)).give(new ItemStack(Items.WOODEN_HOE));
        OwnerBlocks.builtHome(her.abs(2, 1, 10), her.abs(6, 5, 14));
        var home = her.abs(4, 2, 12);
        var soil = new BlockPos(14, 1, 12);
        context.setBlockState(soil, Blocks.FARMLAND);
        context.setBlockState(soil.up(), Blocks.WHEAT.getDefaultState().with(net.minecraft.block.CropBlock.AGE, 7));
        her.body.setHealth(1);
        her.body.getHungerManager().setFoodLevel(6);
        context.waitAndRun(4, () -> her.run(new GardenFarm(home, her.abs(14, 1, 12), false, false), test -> {
            var facts = test.outcome.facts();
            test.expect(!test.outcome.failed() && test.body.getBlockPos().equals(home) && facts.has("returned"),
                "did not return " + test.outcome);
            test.expect(facts.get("harvested").getAsInt() == 1 && test.count(Items.WHEAT) == 1, "no harvested wheat " + facts);
        }));
    }

    private void raisedPlot(TestContext context, boolean snow, boolean replacing) {
        int height = replacing ? 9 : 24; // Put other tests' riverbanks outside the initial shore search.
        for (int x = 1; x <= 21; x++) for (int z = 2; z <= 21; z++) {
            var base = new BlockPos(x, height, z);
            context.setBlockState(base.down(), Blocks.STONE);
            context.setBlockState(base, snow ? Blocks.STONE : Blocks.RED_SAND);
            if (snow && x >= 9) context.setBlockState(base.up(), Blocks.SNOW);
        }
        var her = TestBody.spawn(context, new BlockPos(5, height + 1, 12)).give(new ItemStack(Items.WOODEN_HOE))
            .give(new ItemStack(Items.WHEAT_SEEDS, 5)).give(new ItemStack(Items.DIRT, 7));
        OwnerBlocks.builtHome(her.abs(1, height - 1, 2), her.abs(7, height + 3, 21));
        var owned = her.abs(12, height, 12);
        OwnerBlocks.placed(owned);
        var home = her.abs(5, height, 12);
        context.waitAndRun(3, () -> her.run(replacing ? Farm.atHome(home, 6) : new Farm(home, 6, 8, false, true), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.has("dirtPlaced") && facts.get("dirtPlaced").getAsInt() == 3
                && facts.get("sown").getAsInt() == 3 && facts.get("growing").getAsInt() == 3, "no raised field " + facts);
            test.expect(test.count(Items.WHEAT_SEEDS) == 2 && test.count(Items.DIRT) == 4, "reserve or seed count changed");
            int living = 0;
            var world = test.body.getWorld();
            for (int x = 1; x <= 21; x++) for (int z = 2; z <= 21; z++) {
                var pos = test.abs(x, height + 1, z);
                if (world.getBlockState(pos).isOf(Blocks.FARMLAND) && world.getBlockState(pos.up()).isOf(Blocks.WHEAT)) {
                    test.expect(!OwnerBlocks.nearPlacement(pos) && !OwnerBlocks.nearHome(pos, 4), "planted on protected land");
                    living++;
                }
            }
            test.expect(living == 3 && !world.getBlockState(owned.up()).isOf(Blocks.FARMLAND), "physical crop mismatch");
            OwnerBlocks.removed(owned);
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1200, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void keepsTheLastSeedsWhenTheOnlySoilIsDownhill(TestContext context) {
        for (int x = 1; x <= 19; x++) for (int z = 2; z <= 22; z++) {
            int height = 10 - Math.max(0, x - 11);
            for (int y = 2; y <= height; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        }
        context.setBlockState(new BlockPos(20, 1, 12), Blocks.GRASS_BLOCK);
        context.setBlockState(new BlockPos(21, 1, 12), Blocks.WATER);
        var her = TestBody.spawn(context, new BlockPos(5, 11, 12)).give(new ItemStack(Items.WOODEN_HOE))
            .give(new ItemStack(Items.WHEAT_SEEDS, 2));
        OwnerBlocks.builtHome(her.abs(3, 9, 10), her.abs(6, 13, 14));
        context.waitAndRun(3, () -> her.run(Farm.atHome(her.abs(5, 10, 12), 4), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.get("sown").getAsInt() == 0 && test.count(Items.WHEAT_SEEDS) == 2,
                "abandoned the ridge for a distant patch " + facts);
            test.expect(test.body.getBlockPos().equals(test.abs(5, 11, 12)), "took a walk without a nearby plot");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 900, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void plantsASmallRecoveryPlotOnlyOnHerOwnRidge(TestContext context) {
        for (int x = 2; x <= 17; x++) for (int z = 6; z <= 18; z++) {
            context.setBlockState(new BlockPos(x, 8, z), x < 9 ? Blocks.STONE : Blocks.DIRT);
        }
        var her = TestBody.spawn(context, new BlockPos(5, 9, 12)).give(new ItemStack(Items.WOODEN_HOE))
            .give(new ItemStack(Items.WHEAT_SEEDS, 3));
        OwnerBlocks.builtHome(her.abs(3, 7, 10), her.abs(6, 11, 14));
        her.body.setHealth(1);
        her.body.getHungerManager().setFoodLevel(6);
        context.waitAndRun(3, () -> her.run(Farm.atHome(her.abs(5, 8, 12), 4), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.has("dryPlot") && facts.get("sown").getAsInt() == 3
                && facts.get("growing").getAsInt() == 3 && test.count(Items.WHEAT_SEEDS) == 0,
                "recovery plot missing " + facts);
            test.expect(facts.getAsJsonArray("firstSown").get(1).getAsInt() == test.abs(5, 8, 12).getY()
                && test.body.getHealth() == 1, "changed height or health");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1600, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void growsBesideHerHilltopInsteadOfDescendingToTheRiverEveryMorning(TestContext context) {
        // The bank below a long staircase is technically accessible. Prefer
        // the patch she can keep visiting without leaving the ridge (1553755893).
        for (int x = 2; x <= 19; x++) for (int z = 6; z <= 18; z++) {
            int height = 10 - Math.max(0, x - 11);
            for (int y = 2; y < height; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
            context.setBlockState(new BlockPos(x, height, z), x <= 11 ? Blocks.GRASS_BLOCK : Blocks.STONE);
        }
        context.setBlockState(new BlockPos(21, 1, 12), Blocks.WATER);
        var her = TestBody.spawn(context, new BlockPos(5, 11, 12)).give(new ItemStack(Items.WOODEN_HOE))
            .give(new ItemStack(Items.WHEAT_SEEDS, 4));
        OwnerBlocks.builtHome(her.abs(3, 9, 10), her.abs(6, 13, 14));
        context.waitAndRun(3, () -> her.run(new Farm(her.abs(5, 10, 12), 6, 4, false, true), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.has("dryPlot") && facts.get("sown").getAsInt() == 4, "chose the river " + facts);
            test.expect(facts.getAsJsonArray("firstSown").get(1).getAsInt() == test.abs(5, 10, 12).getY(), "left the ridge");
            test.expect(test.body.getHealth() == 20 && test.count(Items.WHEAT_SEEDS) == 0, "unsafe or incomplete sowing");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 600, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void restoresAPlotThatHasDriedBackToGrass(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(11, 2, 10))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 8));
        for (int x = 5; x <= 19; x++) for (int z = 5; z <= 19; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.TERRACOTTA);
        for (int x = 10; x <= 13; x++) context.setBlockState(new BlockPos(x, 1, 12), Blocks.GRASS_BLOCK);
        var anchor = her.abs(12, 1, 12);
        her.run(new Farm(anchor, 4, 4), test -> {
            var facts = test.outcome.facts();
            test.expect(facts.get("tilled").getAsInt() == 4 && facts.get("growing").getAsInt() == 4, "empty plot " + facts);
            test.expect(test.count(Items.WHEAT_SEEDS) == 4, "replanting seed bill");
            for (int x = 10; x <= 13; x++) test.expect(context.getBlockState(new BlockPos(x, 2, 12)).isOf(Blocks.WHEAT), "row missing");
        });
    }

    // A single harvest from the two dry rows in 575133519 cannot make even one loaf.
    @GameTest(structure = ARENA, maxTicks = 600, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void expandsSparseDryRowsWithSurplusSeeds(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(11, 2, 10))
            .give(new ItemStack(Items.STONE_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 7));
        for (int x = 6; x <= 18; x++) for (int z = 6; z <= 18; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.TERRACOTTA);
        for (int x = 12; x <= 13; x++) {
            context.setBlockState(new BlockPos(x, 1, 12), Blocks.FARMLAND);
            context.setBlockState(new BlockPos(x, 2, 12), Blocks.WHEAT);
        }
        for (int x = 10; x <= 13; x++) context.setBlockState(new BlockPos(x, 1, 13), Blocks.DIRT);
        context.setBlockState(new BlockPos(12, 1, 10), Blocks.DIRT);
        context.setBlockState(new BlockPos(12, 1, 9), Blocks.DIRT);
        var owner = her.abs(12, 1, 9);
        OwnerBlocks.placed(owner);
        her.run(new Farm(her.abs(12, 1, 12), 4, 8), test -> {
            OwnerBlocks.removed(owner);
            var facts = test.outcome.facts();
            test.expect(facts.get("sown").getAsInt() == 4 && facts.get("growing").getAsInt() == 6, "sparse field " + facts);
            test.expect(test.count(Items.WHEAT_SEEDS) == 3, "unexpected seed consumption");
            for (int z = 9; z <= 10; z++) test.expect(context.getBlockState(new BlockPos(12, 1, z)).isOf(Blocks.DIRT), "owner margin");
            for (int x = 10; x <= 13; x++) test.expect(context.getBlockState(new BlockPos(x, 2, 13)).isOf(Blocks.WHEAT), "missing new crop");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 850, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void sowsEmptyRowsBeforeExpandingAnEstablishedDryField(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(11, 2, 10))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 16));
        for (int x = 8; x <= 16; x++) for (int z = 8; z <= 16; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.DIRT);
        for (int x = 11; x <= 13; x++) for (int z = 12; z <= 13; z++) {
            context.setBlockState(new BlockPos(x, 1, z), Blocks.FARMLAND);
            if (x != 12 || z != 13) context.setBlockState(new BlockPos(x, 2, z), Blocks.WHEAT);
        }
        var protectedSoil = new BlockPos(12, 1, 11);
        var owner = her.abs(12, 1, 11);
        OwnerBlocks.placed(owner);
        her.run(new Farm(her.abs(12, 1, 12), 4, 12), test -> {
            OwnerBlocks.removed(owner);
            var facts = test.outcome.facts();
            test.expect(context.getBlockState(new BlockPos(12, 2, 13)).isOf(Blocks.WHEAT), "bare row");
            test.expect(context.getBlockState(protectedSoil).isOf(Blocks.DIRT), "owner soil");
            test.expect(facts.get("growing").getAsInt() == 12 && facts.get("sown").getAsInt() == 7
                && facts.get("tilled").getAsInt() == 6 && test.count(Items.WHEAT_SEEDS) == 9, "dry reserve " + facts);
        });
    }

    @GameTest(structure = ARENA, maxTicks = 550, skyAccess = true)
    public void uncoversThinSnowOverHerOwnSparseField(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(11, 2, 10))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 4));
        var row = new BlockPos(12, 1, 12);
        for (int x = 6; x <= 18; x++) for (int z = 6; z <= 18; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.STONE);
        context.setBlockState(row, Blocks.FARMLAND);
        context.setBlockState(row.up(), Blocks.WHEAT);
        for (int x : List.of(9, 10, 11, 16)) {
            context.setBlockState(new BlockPos(x, 1, 12), Blocks.GRASS_BLOCK);
            context.setBlockState(new BlockPos(x, 2, 12), Blocks.SNOW);
        }
        context.setBlockState(row.north(), Blocks.DIRT);
        context.setBlockState(row.north().up(), Blocks.SNOW_BLOCK);
        var kept = her.abs(16, 2, 12);
        OwnerBlocks.placed(kept);
        her.run(new Farm(her.abs(12, 1, 12), 4, 4), test -> {
            OwnerBlocks.removed(kept);
            var facts = test.outcome.facts();
            test.expect(facts.get("sown").getAsInt() == 3 && facts.get("harvested").getAsInt() == 0
                && facts.get("snowCleared").getAsInt() == 3, "wrong snow or crop counts " + facts);
            test.expect(test.count(Items.WHEAT_SEEDS) == 1, "seed accounting");
            for (int x = 9; x <= 11; x++) test.expect(context.getBlockState(new BlockPos(x, 2, 12)).isOf(Blocks.WHEAT), "bare soil");
            test.expect(context.getBlockState(new BlockPos(16, 2, 12)).isOf(Blocks.SNOW), "cleared player snow");
            test.expect(context.getBlockState(row.north().up()).isOf(Blocks.SNOW_BLOCK), "dug a snow block");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 1100, skyAccess = true)
    public void expandsADryPlotThroughCappedSnowWithoutTouchingBareOrPlayerSnow(TestContext context) {
        // 753289885: the only row is surrounded by a full snow block and a layer on top.
        var her = TestBody.spawn(context, new BlockPos(11, 2, 10))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 6));
        var row = new BlockPos(12, 1, 12);
        for (int x = 6; x <= 18; x++) for (int z = 6; z <= 18; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.STONE);
        context.setBlockState(row, Blocks.FARMLAND);
        context.setBlockState(row.up(), Blocks.WHEAT);
        for (int x : List.of(9, 10, 11, 16)) {
            context.setBlockState(new BlockPos(x, 1, 12), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 2, 12), Blocks.SNOW_BLOCK);
            context.setBlockState(new BlockPos(x, 3, 12), Blocks.SNOW);
        }
        context.setBlockState(row.north(), Blocks.DIRT);
        context.setBlockState(row.north().up(), Blocks.SNOW_BLOCK);
        var kept = her.abs(16, 2, 12);
        OwnerBlocks.placed(kept);
        her.run(new Farm(her.abs(12, 1, 12), 4, 4), test -> {
            OwnerBlocks.removed(kept);
            var facts = test.outcome.facts();
            test.expect(facts.get("sown").getAsInt() == 3 && facts.get("harvested").getAsInt() == 0
                && facts.get("snowCleared").getAsInt() == 6, "did not open three rows " + facts);
            test.expect(test.count(Items.WHEAT_SEEDS) == 3, "seed accounting");
            for (int x = 9; x <= 11; x++) test.expect(context.getBlockState(new BlockPos(x, 2, 12)).isOf(Blocks.WHEAT), "bare soil");
            test.expect(context.getBlockState(new BlockPos(16, 3, 12)).isOf(Blocks.SNOW), "cleared player snow");
            test.expect(context.getBlockState(row.north().up()).isOf(Blocks.SNOW_BLOCK), "dug bare snow");
        });
    }

    // 575133519: the nearest plain grass was fourteen blocks uphill.
    @GameTest(structure = ARENA, maxTicks = 800, skyAccess = true, environment = "deskpet-gametest:high_field")
    public void followsAClimbableSlopeToTheFirstGrassAboveTheMesa(TestContext context) {
        // Shore scouting reaches 56 blocks into neighbouring test arenas.
        // Keep their irrigated rows below its 20-block vertical window.
        final int floor = 34;
        for (int x = 0; x <= 23; x++) for (int z = 0; z <= 23; z++) {
            context.setBlockState(new BlockPos(x, floor, z), Blocks.TERRACOTTA);
            if (z < 9 || z > 15) continue;
            for (int y = floor + 1; y <= floor + Math.min(14, x - 4); y++)
                context.setBlockState(new BlockPos(x, y, z), Blocks.TERRACOTTA);
        }
        var her = TestBody.spawn(context, new BlockPos(2, floor + 1, 12))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS));
        var ridge = new BlockPos(20, floor + 14, 12);
        context.setBlockState(ridge, Blocks.GRASS_BLOCK);
        her.body.setHealth(7);
        her.body.getHungerManager().setFoodLevel(12);
        var mob = context.spawnMob(net.minecraft.entity.EntityType.ZOMBIE, new BlockPos(21, floor + 15, 11));
        mob.setAiDisabled(true);
        context.waitAndRun(5, () -> {
            var refused = new Farm(her.abs(2, floor, 12), 6, 8, false, true).start(her.body);
            var location = mob.getBlockPos();
            mob.discard();
            her.expect("field_guarded".equals(refused.reason()) && !her.body.navigator.active(),
                "missed the guard on the high plot " + location + " from " + her.body.getBlockPos() + " " + refused);
            her.run(new Farm(her.abs(2, floor, 12), 6, 8, false, true), test -> {
                test.expect(test.outcome.facts().get("sown").getAsInt() == 1 && test.count(Items.WHEAT_SEEDS) == 0
                    && context.getBlockState(ridge.up()).isOf(Blocks.WHEAT), "ignored the uphill plot");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 640, skyAccess = true, environment = "deskpet-gametest:coarse_field")
    public void hoesCoarseDirtTwiceBeforeCountingOneSownPlant(TestContext context) {
        for (int x = 0; x <= 23; x++) for (int z = 0; z <= 23; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.TERRACOTTA);
        var her = TestBody.spawn(context, new BlockPos(3, 2, 12))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS));
        var row = new BlockPos(17, 1, 12);
        var saved = new BlockPos(8, 1, 12);
        context.setBlockState(row, Blocks.COARSE_DIRT);
        context.setBlockState(saved, Blocks.COARSE_DIRT);
        var owner = context.getAbsolutePos(saved);
        OwnerBlocks.placed(owner);
        her.run(new Farm(her.abs(3, 1, 12), 6, 8, false, true), test -> {
            OwnerBlocks.removed(owner);
            var facts = test.outcome.facts();
            test.expect(facts.get("sown").getAsInt() == 1 && facts.get("tilled").getAsInt() == 1
                && facts.get("coarseLoosened").getAsInt() == 1, "missing the two passes on coarse soil");
            test.expect(context.getBlockState(row).isOf(Blocks.FARMLAND) && context.getBlockState(row.up()).isOf(Blocks.WHEAT)
                && context.getBlockState(saved).isOf(Blocks.COARSE_DIRT) && test.count(Items.WHEAT_SEEDS) == 0,
                "did not plant one real seed on the wild row");
            test.expect(test.body.hands.count(item -> item.isOf(Items.WOODEN_HOE) && item.getDamage() == 2) == 1,
                "should use the hoe twice");
        });
    }

    // Separate environment keeps neighbouring irrigation tests out of the 56-block search.
    // Keep other tests' soil and water outside this test's 56-block survey.
    @GameTest(structure = ARENA, maxTicks = 650, skyAccess = true, environment = "deskpet-gametest:terraces")
    public void findsDrySoilBeyondTheFirstTerracottaRidge(TestContext context) {
        for (int x = 0; x <= 23; x++) for (int z = 0; z <= 23; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.TERRACOTTA);
        var her = TestBody.spawn(context, new BlockPos(2, 2, 12))
            .give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 3));
        for (int z = 10; z <= 12; z++) context.setBlockState(new BlockPos(22, 1, z), Blocks.GRASS_BLOCK);
        var owned = her.abs(8, 1, 12);
        context.setBlockState(new BlockPos(8, 1, 12), Blocks.DIRT);
        OwnerBlocks.placed(owned);
        her.run(new Farm(her.abs(2, 1, 12), 6, 6, false, true), test -> {
            OwnerBlocks.removed(owned);
            test.expect(test.outcome.facts().get("sown").getAsInt() == 3
                && test.count(Items.WHEAT_SEEDS) == 0, "missed the distant dry patch " + test.outcome
                    + " from " + test.body.getBlockPos() + ", expected " + her.abs(22, 1, 12));
            for (int z = 10; z <= 12; z++) test.expect(context.getBlockState(new BlockPos(22, 2, z)).isOf(Blocks.WHEAT),
                "reported wheat outside the patch");
            test.expect(context.getBlockState(new BlockPos(8, 1, 12)).isOf(Blocks.DIRT), "tilled the owner's soil");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 600, skyAccess = true, environment = "deskpet-gametest:dry_field")
    public void startsADryFieldWithoutTouchingPlayerSoil(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12))
            .give(new ItemStack(Items.STONE_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 4));
        // A bank in sight, but on a ledge well above every approach.
        var ledge = new BlockPos(12, 8, 19);
        context.setBlockState(ledge.down(), Blocks.STONE);
        for (var side : Direction.Type.HORIZONTAL) context.setBlockState(ledge.offset(side), Blocks.STONE);
        context.setBlockState(ledge.east(), Blocks.DIRT);
        context.setBlockState(ledge, Blocks.WATER);
        // A lone patch is closer than the contiguous rows beyond it.
        for (int x = 3; x <= 21; x++) for (int z = 3; z <= 21; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.TERRACOTTA);
        for (int x = 4; x <= 7; x++) context.setBlockState(new BlockPos(x, 1, 12), Blocks.DIRT);
        context.setBlockState(new BlockPos(16, 1, 12), Blocks.DIRT);
        context.setBlockState(new BlockPos(12, 1, 12), Blocks.DIRT);
        var owner = her.abs(12, 1, 12);
        OwnerBlocks.placed(owner);
        her.run(new Farm(owner, 6, 8, false, true), test -> {
            OwnerBlocks.removed(owner);
            var facts = test.outcome.facts();
            test.expect(facts.has("dryPlot") && facts.get("sown").getAsInt() == 4, "dry sowing " + facts);
            test.expect(test.count(Items.WHEAT_SEEDS) == 0, "unused seeds");
            test.expect(context.getBlockState(new BlockPos(16, 1, 12)).isOf(Blocks.DIRT), "chose isolated soil");
            for (int x = 9; x <= 15; x++) for (int z = 9; z <= 15; z++)
                test.expect(!context.getBlockState(new BlockPos(x, 1, z)).isOf(Blocks.FARMLAND), "tilled near owner");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 600)
    public void tillsGroundNearWaterAndSows(TestContext context) {
        context.setBlockState(new BlockPos(12, 1, 12), Blocks.WATER);
        var her = TestBody.spawn(context, new BlockPos(9, 2, 9)).give(new ItemStack(Items.WOODEN_HOE)).give(new ItemStack(Items.WHEAT_SEEDS, 6));
        her.run(new Farm(her.abs(12, 1, 12), 2, 6), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not farm");
            int fields = 0;
            for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++)
                if (context.getBlockState(new BlockPos(x, 1, z)).isOf(Blocks.FARMLAND) && context.getBlockState(new BlockPos(x, 2, z)).isOf(Blocks.WHEAT)) fields++;
            test.expect(fields >= 5, "sown fields " + fields);
        });
    }

    @GameTest(structure = YARD, maxTicks = 300)
    public void gathersThreadWithoutDivertingToUnrelatedDrops(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(6, 2, 6));
        context.spawnItem(Items.STRING, new Vec3d(9.5, 2.2, 6.5));
        context.spawnItem(Items.APPLE, new Vec3d(2.5, 2.2, 8.5));
        her.expect(Collect.looseFibres(her.body), "thread missing from local survey");
        her.run(Collect.forFibres(), test -> {
            test.expect(test.outcome.progress() && test.count(Items.STRING) == 1, "thread not collected");
            test.expect(test.count(Items.APPLE) == 0, "chased unrelated drops");
        });
    }

    @GameTest(structure = YARD, maxTicks = 300)
    public void picksUpItemsLyingAround(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(2, 2, 2));
        for (Vec3d at : List.of(new Vec3d(8.5, 2.2, 8.5), new Vec3d(9.5, 2.2, 3.5), new Vec3d(4.5, 2.2, 9.5)))
            context.spawnItem(Items.APPLE, at);
        her.run(new Collect(12), test -> test.expect(test.count(Items.APPLE) == 3, "apples " + test.count(Items.APPLE)));
    }

    @GameTest(structure = YARD, maxTicks = 40)
    public void treatsOnlyLivingTreesAsTrees(TestContext context) {
        // A log post with leaves the owner placed (persistent) is not a tree.
        context.setBlockState(new BlockPos(6, 1, 6), Blocks.DIRT);
        context.setBlockState(new BlockPos(6, 2, 6), Blocks.OAK_LOG);
        context.setBlockState(new BlockPos(6, 3, 6), Blocks.OAK_LEAVES.getDefaultState().with(LeavesBlock.PERSISTENT, true));
        if (Things.naturalTreeBase(context.getWorld(), context.getAbsolutePos(new BlockPos(6, 2, 6)))) throw context.createError("took a post for a tree");
        WorkTests.tree(context, new BlockPos(3, 2, 3), 4);
        if (!Things.naturalTreeBase(context.getWorld(), context.getAbsolutePos(new BlockPos(3, 2, 3)))) throw context.createError("missed a tree");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 120)
    public void doesNotSealHerOnlyExitFromUnderTheFloor(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.OAK_PLANKS, 64))
            .give(new ItemStack(Items.OAK_PLANKS, 32)).give(new ItemStack(Items.OAK_DOOR));
        OwnerBlocks.builtHome(her.abs(10, 3, 10), her.abs(14, 7, 16));
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++)
            if (x != 12 || z != 12) context.setBlockState(new BlockPos(x, 4, z), Blocks.DIRT);
        var check = new BuildHut(her.abs(12, 4, 14), Direction.SOUTH).start(her.body);
        her.expect(check.failed() && "under_floor".equals(check.reason()) && !her.body.navigator.active(),
            "tried to patch a hole while underneath " + check);
        her.expect(context.getBlockState(new BlockPos(12, 4, 12)).isAir(), "sealed in");
        context.complete();
    }

    @GameTest(structure = ARENA, maxTicks = 4000)
    public void buildsAHutWithADoorAndABed(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20)).give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 20))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED)).give(new ItemStack(Items.CHEST))
            .give(new ItemStack(Items.CRAFTING_TABLE)).give(new ItemStack(Items.FURNACE));
        // Door wall centre at (12, 1, 14), facing south toward where she stands.
        her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "hut not finished");
            var door = context.getBlockState(new BlockPos(12, 2, 14));
            test.expect(door.isIn(BlockTags.WOODEN_DOORS) && door.get(DoorBlock.FACING) == Direction.SOUTH, "door " + door);
            // Local x grows to the door's right looking out (south), i.e. toward -x; the bed is at local x=1.
            test.expect(context.getBlockState(new BlockPos(13, 2, 12)).isIn(BlockTags.BEDS), "no bed");
            test.expect(context.getBlockState(new BlockPos(12, 4, 12)).isOf(Blocks.OAK_PLANKS), "roof centre missing");
            test.expect(context.getBlockState(new BlockPos(12, 2, 12)).isAir(), "pillar left inside");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 4000)
    public void namesAFreeSpotForTheFurnaceWhenHerTableStandsInIts(TestContext context) {
        // She set her crafting table down first and built the hut around it, right where the furnace would go.
        context.setBlockState(new BlockPos(11, 2, 13), Blocks.CRAFTING_TABLE);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20)).give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 20))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED)).give(new ItemStack(Items.CHEST));
        her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "hut not finished: " + test.outcome);
            var facts = test.outcome.facts();
            test.expect(facts.get("hasTable").getAsBoolean(), "did not see her table: " + facts);
            test.expect(!facts.get("hasFurnace").getAsBoolean(), "claims a furnace: " + facts);
            var furnace = facts.getAsJsonArray("furnace");
            BlockPos spot = new BlockPos(furnace.get(0).getAsInt(), furnace.get(1).getAsInt(), furnace.get(2).getAsInt());
            test.expect(context.getWorld().getBlockState(spot).isReplaceable(), "furnace spot is taken: " + spot + " " + context.getWorld().getBlockState(spot));
            test.expect(!spot.equals(test.abs(12, 2, 13)) && !spot.equals(test.abs(12, 2, 12)), "furnace spot blocks her way in: " + spot);
        });
    }

    @GameTest(structure = ARENA, maxTicks = 4000)
    public void hangsHerDoorWhenTheFloorInsideIsAPath(TestContext context) {
        // A village path runs through where the hut goes: path blocks stay in the floor, a sixteenth lower than the rest.
        for (BlockPos path : List.of(new BlockPos(13, 1, 12), new BlockPos(13, 1, 13), new BlockPos(12, 1, 13), new BlockPos(11, 1, 13)))
            context.setBlockState(path, Blocks.DIRT_PATH);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20)).give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 20))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED)).give(new ItemStack(Items.CHEST));
        context.waitAndRun(5, () -> her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "hut not finished");
            test.expect(context.getBlockState(new BlockPos(12, 2, 14)).isIn(BlockTags.WOODEN_DOORS), "no door");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 4000)
    public void hangsHerDoorFromOutsideWhenTheDoorwayInsideIsTaken(TestContext context) {
        // Her crafting table stands just inside the doorway, where she would stand to hang the door.
        context.setBlockState(new BlockPos(12, 2, 13), Blocks.CRAFTING_TABLE);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20)).give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 20))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED));
        her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(context.getBlockState(new BlockPos(12, 2, 14)).isIn(BlockTags.WOODEN_DOORS), "no door");
            test.expect(test.outcome.status() == Outcome.Status.OK, "hut not finished");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 4000)
    public void putsBackTheGroundInFrontOfHerDoor(TestContext context) {
        // The ground just outside the door is gone (dug for stone): she lays a doorstep.
        context.setBlockState(new BlockPos(12, 1, 15), Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20)).give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 20))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED));
        her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "hut not finished");
            test.expect(context.getBlockState(new BlockPos(12, 1, 15)).isOf(Blocks.OAK_PLANKS), "no doorstep: " + context.getBlockState(new BlockPos(12, 1, 15)));
            test.expect(OwnerBlocks.inHome(test.abs(12, 1, 15)), "doorstep not kept as part of her home");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 4000)
    public void digsAWayOutWhereTheGroundBeforeHerDoorIsHigher(TestContext context) {
        // A rise just south of the door wall: the ground outside is a block above her floor, and the roof over the
        // doorway leaves no room to jump up onto it. She digs the way out down to her floor.
        for (int x = 4; x <= 20; x++) for (int z = 15; z <= 22; z++) context.setBlockState(new BlockPos(x, 2, z), Blocks.GRASS_BLOCK);
        var her = TestBody.spawn(context, new BlockPos(12, 3, 20)).give(new ItemStack(Items.OAK_PLANKS, 64)).give(new ItemStack(Items.OAK_PLANKS, 20))
            .give(new ItemStack(Items.OAK_DOOR)).give(new ItemStack(Items.RED_BED));
        her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "hut not finished");
            test.expect(context.getBlockState(new BlockPos(12, 2, 14)).isIn(BlockTags.WOODEN_DOORS), "no door");
            for (int y = 2; y <= 4; y++)
                test.expect(!context.getBlockState(new BlockPos(12, y, 15)).isSolidBlock(context.getWorld(), test.abs(12, y, 15)), "way out blocked at y=" + y);
            test.expect(context.getBlockState(new BlockPos(12, 1, 15)).isSolidBlock(context.getWorld(), test.abs(12, 1, 15)), "no ground to step out on");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 3000)
    public void levelsAPathOnlyUnderTheMissingDoor(TestContext context) {
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) {
            context.setBlockState(new BlockPos(x, 1, z), Blocks.DIRT_PATH);
            boolean wall = x == 10 || x == 14 || z == 10 || z == 14;
            if (wall && !(x == 12 && z == 14)) for (int y = 2; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_PLANKS);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.OAK_PLANKS);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 2, 16)).give(new ItemStack(Items.OAK_PLANKS)).give(new ItemStack(Items.OAK_DOOR));
        context.waitAndRun(5, () -> her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "path repair failed " + test.outcome);
            test.expect(context.getBlockState(new BlockPos(12, 1, 14)).isOf(Blocks.OAK_PLANKS), "no door support");
            test.expect(context.getBlockState(new BlockPos(12, 2, 14)).isIn(BlockTags.WOODEN_DOORS), "no door");
            test.expect(context.getBlockState(new BlockPos(12, 1, 13)).isOf(Blocks.DIRT_PATH), "changed adjacent path");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1600, environment = "deskpet-gametest:home_guard")
    public void finishesTheRearCornerBeforeClosingBothApproaches(TestContext context) {
        // A rise along two outside faces. The last upper corner can only be built
        // from the room through one of the two remaining wall openings.
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) {
            if ((x == 10 || x == 14 || z == 10 || z == 14) && !(x == 12 && z == 14)) {
                context.setBlockState(new BlockPos(x, 2, z), Blocks.OAK_PLANKS);
                if (x + z > 21) context.setBlockState(new BlockPos(x, 3, z), Blocks.OAK_PLANKS);
            }
            context.setBlockState(new BlockPos(x, 4, z), Blocks.OAK_PLANKS);
        }
        for (int y = 2; y <= 4; y++) {
            context.setBlockState(new BlockPos(9, y, 10), Blocks.STONE);
            context.setBlockState(new BlockPos(10, y, 9), Blocks.STONE);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12))
            .give(new ItemStack(Items.OAK_PLANKS, 3)).give(new ItemStack(Items.OAK_DOOR));
        context.waitAndRun(5, () -> her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(!test.outcome.failed() && test.outcome.facts().get("remaining").getAsInt() == 0
                && context.getBlockState(new BlockPos(10, 3, 10)).isOf(Blocks.OAK_PLANKS)
                && test.count(Items.OAK_PLANKS) == 0, "closed the corner too early " + test.outcome.facts().get("problems"));
            test.expect(context.getBlockState(new BlockPos(9, 3, 10)).isOf(Blocks.STONE)
                && context.getBlockState(new BlockPos(10, 3, 9)).isOf(Blocks.STONE), "dug through the ridge");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 3000)
    public void mendsTheFrontCornerUnderAnOakCanopy(TestContext context) {
        oakCorner(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 3000)
    public void keepsOwnersLeavesEvenIfTheyBlockTheOnlyAccessToTheCorner(TestContext context) {
        oakCorner(context, true);
    }

    private void oakCorner(TestContext context, boolean protectedAccess) {
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) {
            boolean wall = x == 10 || x == 14 || z == 10 || z == 14;
            if (wall && !(x == 12 && z == 14)) for (int y = 2; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_PLANKS);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.OAK_PLANKS);
        }
        var leaves = Blocks.OAK_LEAVES.getDefaultState().with(LeavesBlock.PERSISTENT, false).with(LeavesBlock.DISTANCE, 1);
        for (int y = 2; y <= 3; y++) {
            context.setBlockState(new BlockPos(15, y, 14), Blocks.OAK_LOG);
            context.setBlockState(new BlockPos(14, y, 14), leaves);
            for (int x = 13; x <= 15; x++) for (int z = 15; z <= 16; z++) context.setBlockState(new BlockPos(x, y, z), leaves);
        }
        var owned = new BlockPos(13, 3, 15);
        if (protectedAccess) {
            OwnerBlocks.placed(context.getAbsolutePos(owned));
            OwnerBlocks.placed(context.getAbsolutePos(owned.down()));
        }
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.OAK_PLANKS, 8)).give(new ItemStack(Items.OAK_DOOR));
        context.waitAndRun(5, () -> her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            if (protectedAccess) {
                OwnerBlocks.removed(context.getAbsolutePos(owned));
                OwnerBlocks.removed(context.getAbsolutePos(owned.down()));
                test.expect(context.getBlockState(owned).isOf(Blocks.OAK_LEAVES)
                    && context.getBlockState(owned.down()).isOf(Blocks.OAK_LEAVES), "pruned the owner's blocks");
                test.expect(test.outcome.failed() && test.outcome.facts().get("holes").getAsInt() == 2,
                    "inaccessible corner should remain unfinished: " + test.outcome);
                return;
            }
            test.expect(context.getBlockState(new BlockPos(15, 2, 14)).isOf(Blocks.OAK_LOG), "removed the trunk");
            test.expect(test.outcome.status() == Outcome.Status.OK && test.outcome.facts().get("holes").getAsInt() == 0,
                "corner not repaired: " + test.outcome);
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 1600)
    public void opensOneGrassBlockToMendABuriedCorner(TestContext context) {
        buriedCorner(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 1600)
    public void leavesAProtectedBankAroundABuriedCornerIntact(TestContext context) {
        buriedCorner(context, true);
    }

    private void buriedCorner(TestContext context, boolean protectedBank) {
        // Seed 1192887649: a lower rear corner with no exposed face on either side.
        var hole = new BlockPos(10, 2, 10);
        for (int x = 10; x <= 14; x++) for (int z = 10; z <= 14; z++) {
            context.setBlockState(new BlockPos(x, 1, z), Blocks.OAK_PLANKS);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.OAK_PLANKS);
            if ((x == 10 || x == 14 || z == 10 || z == 14) && !(x == 12 && z == 14)) {
                for (int y = 2; y <= 3; y++) {
                    var cell = new BlockPos(x, y, z);
                    if (!cell.equals(hole)) context.setBlockState(cell, Blocks.OAK_PLANKS);
                }
            }
        }
        var door = Blocks.OAK_DOOR.getDefaultState().with(DoorBlock.FACING, Direction.SOUTH);
        context.setBlockState(new BlockPos(12, 2, 14), door.with(DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.LOWER));
        context.setBlockState(new BlockPos(12, 3, 14), door.with(DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        for (var block : List.of(hole.west(), hole.north())) {
            context.setBlockState(block, Blocks.GRASS_BLOCK);
            if (protectedBank) OwnerBlocks.placed(context.getAbsolutePos(block));
        }
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.OAK_PLANKS, 2));
        context.waitAndRun(5, () -> her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            int opened = 0;
            for (var block : List.of(hole.west(), hole.north())) {
                if (protectedBank) OwnerBlocks.removed(context.getAbsolutePos(block));
                if (!context.getBlockState(block).isOf(Blocks.GRASS_BLOCK)) opened++;
            }
            test.expect(opened == (protectedBank ? 0 : 1), "wrong number of blocks opened: " + test.outcome);
            test.expect(context.getBlockState(hole).isOf(protectedBank ? Blocks.AIR : Blocks.OAK_PLANKS), "corner: " + test.outcome);
            test.expect(test.outcome.facts().get("holes").getAsInt() == (protectedBank ? 1 : 0), "misreported corner");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 3000)
    public void mendsAHutACreeperBlewOpen(TestContext context) {
        // A finished hut (door wall centre at (12, 1, 14), facing south; local x grows toward -x) with a bed inside.
        for (int lx = 0; lx <= 4; lx++) for (int lz = 0; lz <= 4; lz++) {
            int x = 12 - (lx - 2), z = 14 - lz;
            context.setBlockState(new BlockPos(x, 1, z), Blocks.OAK_PLANKS);
            boolean wall = lx == 0 || lx == 4 || lz == 0 || lz == 4;
            if (wall && !(lx == 2 && lz == 0)) for (int y = 2; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_PLANKS);
            context.setBlockState(new BlockPos(x, 4, z), Blocks.OAK_PLANKS);
        }
        var bed = Blocks.RED_BED.getDefaultState().with(net.minecraft.block.BedBlock.FACING, Direction.NORTH);
        context.setBlockState(new BlockPos(13, 2, 12), bed.with(net.minecraft.block.BedBlock.PART, net.minecraft.block.enums.BedPart.FOOT));
        context.setBlockState(new BlockPos(13, 2, 11), bed.with(net.minecraft.block.BedBlock.PART, net.minecraft.block.enums.BedPart.HEAD));
        // The blast: the door and the wall either side of it gone, and a crater in the floor just inside.
        for (int x = 11; x <= 13; x++) for (int y = 2; y <= 3; y++) context.setBlockState(new BlockPos(x, y, 14), Blocks.AIR);
        for (BlockPos crater : List.of(new BlockPos(12, 1, 14), new BlockPos(12, 1, 13), new BlockPos(11, 1, 13), new BlockPos(12, 0, 13)))
            context.setBlockState(crater, Blocks.AIR);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 19)).give(new ItemStack(Items.OAK_PLANKS, 20)).give(new ItemStack(Items.OAK_DOOR));
        context.waitAndRun(5, () -> her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "hut not mended");
            test.expect(test.outcome.progress(), "mending counted as nothing done");
            test.expect(context.getBlockState(new BlockPos(12, 2, 14)).isIn(BlockTags.WOODEN_DOORS), "no door");
            for (int x : new int[]{11, 13}) for (int y = 2; y <= 3; y++)
                test.expect(context.getBlockState(new BlockPos(x, y, 14)).isOf(Blocks.OAK_PLANKS), "wall still open at " + x + "," + y);
            test.expect(context.getBlockState(new BlockPos(12, 1, 13)).isOf(Blocks.OAK_PLANKS), "floor still has a hole");
            test.expect(context.getBlockState(new BlockPos(13, 2, 12)).isIn(BlockTags.BEDS), "her bed is gone");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 40)
    public void countsBuildingBlocksBeforeStarting(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(12, 2, 20)).give(new ItemStack(Items.OAK_PLANKS, 10)).give(new ItemStack(Items.OAK_DOOR));
        her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.failed() && "material".equals(test.outcome.kind()), "started without enough planks");
            test.expect(test.outcome.facts().get("count").getAsInt() >= 50, "needs " + test.outcome.facts());
        });
    }

    static boolean chestIs(net.minecraft.block.BlockState state) { return state.getBlock() instanceof ChestBlock; }
    static boolean planks(ItemStack stack) { return stack.isIn(ItemTags.PLANKS); }

    @GameTest(structure = "deskpet-gametest:arena", maxTicks = 1800, skyAccess = true)
    public void digsAStaircaseDownToStoneWhenNoneShows(TestContext context) {
        // Stone buried under three blocks of dirt and grass: nothing to mine from the surface.
        for (int x = 4; x <= 20; x++) for (int z = 4; z <= 20; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
            for (int y = 4; y <= 5; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, 6, z), Blocks.GRASS_BLOCK);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 7, 12)).give(new net.minecraft.item.ItemStack(net.minecraft.item.Items.WOODEN_PICKAXE));
        context.waitAndRun(5, () -> her.run(new Mine(state -> state.isOf(Blocks.STONE), "stone", 3, 8), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "did not mine");
            test.expect(test.count(net.minecraft.item.Items.COBBLESTONE) >= 3, "carries " + test.count(net.minecraft.item.Items.COBBLESTONE) + " cobblestone");
            test.expect(dev.deskpet.minecraft.life.skills.DigOut.free(test.body), "left down a hole at " + test.body.getBlockPos());
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 3500, skyAccess = true, environment = "deskpet-gametest:day")
    public void bringsStoneHomeFromALowerClayBench(TestContext context) {
        clayBench(context, false);
    }

    @GameTest(structure = ARENA, maxTicks = 2300, skyAccess = true, environment = "deskpet-gametest:day")
    public void abandonsAHollowClayBenchWithoutOpeningIt(TestContext context) {
        clayBench(context, true);
    }

    private void clayBench(TestContext context, boolean hollow) {
        // The hut is over twenty layers above the stone. A dry, reversible
        // surface walk reaches a lower exposed bench with seven layers of clay.
        for (int x = 0; x <= 23; x++) for (int z = 0; z <= 23; z++) {
            int ground = Math.max(11, Math.min(26, 29 - x));
            for (int y = 1; y <= ground; y++)
                context.setBlockState(new BlockPos(x, y, z), hollow && y == 7 ? Blocks.AIR
                    : y <= 4 ? Blocks.STONE : Blocks.TERRACOTTA);
        }
        var her = TestBody.spawn(context, new BlockPos(3, 27, 12)).give(new ItemStack(Items.WOODEN_PICKAXE));
        var home = her.abs(3, 27, 12);
        OwnerBlocks.builtHome(home.add(-2, -2, -2), home.add(2, 3, 2));
        var cave = new BlockPos(3, 16, 12);
        context.setBlockState(cave, Blocks.AIR);
        context.setBlockState(cave.up(), Blocks.AIR);
        var guard = context.spawnMob(net.minecraft.entity.EntityType.SKELETON, cave);
        guard.setAiDisabled(true);
        context.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.skills.StoneQuarry(home), test -> {
            guard.discard();
            int carried = test.count(Items.COBBLESTONE);
            var facts = test.outcome.facts();
            test.expect(facts.has("returned") && facts.get("returned").getAsBoolean() && facts.get("stairs").getAsInt() <= 12,
                "left the permitted flight of stairs");
            if (hollow) {
                test.expect(test.outcome.failed() && carried == 0 && facts.get("gained").getAsInt() == 0, "false stone yield");
                for (int x = 0; x <= 23; x++) for (int z = 0; z <= 23; z++)
                    test.expect(context.getBlockState(new BlockPos(x, 8, z)).isOf(Blocks.TERRACOTTA), "opened the cavity");
            } else test.expect(!test.outcome.failed() && carried >= 3 && facts.get("gained").getAsInt() == carried,
                "did not reach the lower stone " + test.body.getBlockPos());
            test.expect(test.body.getBlockPos().equals(home), "stayed below the hut");
            test.expect(context.getBlockState(new BlockPos(3, 26, 12)).isOf(Blocks.TERRACOTTA), "damaged the return landing");
        }));
    }

    private void shallowQuarry(TestContext context, boolean deep) {
        int yTop = deep ? 10 : 6;
        for (int x = 2; x <= 22; x++) for (int z = 2; z <= 22; z++) {
            for (int y = 1; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
            for (int y = 4; y < yTop; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.DIRT);
            context.setBlockState(new BlockPos(x, yTop, z), Blocks.GRASS_BLOCK);
        }
        var her = TestBody.spawn(context, new BlockPos(12, yTop + 1, 12))
            .give(new net.minecraft.item.ItemStack(net.minecraft.item.Items.WOODEN_PICKAXE));
        var departure = her.abs(12, yTop + 1, 12);
        var low = new int[]{departure.getY()};
        context.runAtEveryTick(() -> low[0] = Math.min(low[0], her.body.getBlockY()));
        context.waitAndRun(5, () -> her.run(new Mine(state -> state.isOf(Blocks.STONE), "stone", 24, 8, true), test -> {
            test.expect(low[0] >= departure.getY() - 6, "left the shallow layer");
            test.expect(test.body.getBlockPos().equals(departure), "did not return to the surface");
            int obtained = test.count(net.minecraft.item.Items.COBBLESTONE);
            test.expect(test.outcome.facts().get("gained").getAsInt() == obtained, "counted soil as stone");
            if (deep) test.expect(test.outcome.failed() && obtained == 0, "mined through thick overburden");
            else test.expect(!test.outcome.failed() && obtained >= 3, "no shallow stone");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 2400, skyAccess = true)
    public void returnsEmptyHandedIfBuildingStoneIsTooDeep(TestContext context) { shallowQuarry(context, true); }

    @GameTest(structure = ARENA, maxTicks = 2400, skyAccess = true)
    public void aShallowQuarryCannotTurnBackUnderItsOnlyWayOut(TestContext context) {
        // 1904769886. A narrow diggable strip at the edge of the beach.
        // Three blocked headings used to let the next step take out the
        // floor of the previous landing and leave her six blocks down.
        for (int x = 8; x <= 16; x++) for (int z = 8; z <= 16; z++) {
            boolean strip = x == 12 && z >= 12 && z <= 14;
            for (int y = 1; y <= 10; y++) context.setBlockState(new BlockPos(x, y, z),
                !strip ? Blocks.BEDROCK : y == 10 ? Blocks.RED_SAND : Blocks.TERRACOTTA);
        }
        var her = TestBody.spawn(context, new BlockPos(12, 11, 12)).give(new net.minecraft.item.ItemStack(net.minecraft.item.Items.WOODEN_PICKAXE));
        var top = her.abs(12, 11, 12);
        context.waitAndRun(5, () -> her.run(new Mine(s -> s.isOf(Blocks.STONE), "stone", 5, 8, true), test -> {
            test.expect(context.getBlockState(new BlockPos(12, 9, 14)).isAir(), "did not actually descend two steps");
            test.expect(context.getBlockState(new BlockPos(12, 9, 13)).isOf(Blocks.TERRACOTTA), "dug out a previous stair");
            test.expect(context.getBlockState(new BlockPos(12, 10, 12)).isOf(Blocks.RED_SAND), "cut the landing out");
            test.expect(test.body.getBlockPos().equals(top), "trapped in a shaft " + test.body.getBlockPos());
            test.expect(test.outcome.failed() && "none_dug".equals(test.outcome.reason()), "false stone yield " + test.outcome);
            test.expect(test.count(net.minecraft.item.Items.COBBLESTONE) == 0, "terracotta became stone");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 2400, skyAccess = true)
    public void returnsWithShallowStoneEvenWhenTheOrderIsLarger(TestContext context) { shallowQuarry(context, false); }

    @GameTest(structure = ARENA, maxTicks = 1200)
    public void finishesARoofWithAGapWithoutAPillar(TestContext context) {
        // A finished hut (door wall centre at (12, 1, 14), facing south; local x grows toward -x) missing one roof corner.
        for (int lx = 0; lx <= 4; lx++) for (int lz = 0; lz <= 4; lz++) {
            int x = 12 - (lx - 2), z = 14 - lz;
            context.setBlockState(new BlockPos(x, 1, z), Blocks.OAK_PLANKS);
            boolean wall = lx == 0 || lx == 4 || lz == 0 || lz == 4;
            if (wall && !(lx == 2 && lz == 0)) for (int y = 2; y <= 3; y++) context.setBlockState(new BlockPos(x, y, z), Blocks.OAK_PLANKS);
            if (!(lx == 0 && lz == 0)) context.setBlockState(new BlockPos(x, 4, z), Blocks.OAK_PLANKS);
        }
        var door = Blocks.OAK_DOOR.getDefaultState().with(DoorBlock.FACING, Direction.SOUTH);
        context.setBlockState(new BlockPos(12, 2, 14), door.with(DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.LOWER));
        context.setBlockState(new BlockPos(12, 3, 14), door.with(DoorBlock.HALF, net.minecraft.block.enums.DoubleBlockHalf.UPPER));
        var bed = Blocks.RED_BED.getDefaultState().with(net.minecraft.block.BedBlock.FACING, Direction.NORTH);
        context.setBlockState(new BlockPos(13, 2, 12), bed.with(net.minecraft.block.BedBlock.PART, net.minecraft.block.enums.BedPart.FOOT));
        context.setBlockState(new BlockPos(13, 2, 11), bed.with(net.minecraft.block.BedBlock.PART, net.minecraft.block.enums.BedPart.HEAD));
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12)).give(new ItemStack(Items.OAK_PLANKS, 6));
        context.waitAndRun(5, () -> her.run(new BuildHut(her.abs(12, 1, 14), Direction.SOUTH), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "roof not finished");
            test.expect(context.getBlockState(new BlockPos(14, 4, 14)).isOf(Blocks.OAK_PLANKS), "corner still open");
            test.expect(context.getBlockState(new BlockPos(13, 2, 12)).isIn(BlockTags.BEDS), "her bed is gone");
            test.expect(context.getBlockState(new BlockPos(12, 2, 12)).isAir() && context.getBlockState(new BlockPos(12, 3, 12)).isAir(), "left a pillar inside");
        }));
    }

    @GameTest(structure = ARENA, maxTicks = 500, skyAccess = true, environment = "deskpet-gametest:day")
    public void daylightSearchDoesNotPursueOreExposedOnlyInsideACave(TestContext context) {
        // "Exposed to air" also describes a wall of a cave.
        for (int x = 9; x <= 17; x++) for (int z = 7; z <= 17; z++)
            context.setBlockState(new BlockPos(x, 6, z), Blocks.STONE);
        var ore = new BlockPos(13, 2, 12);
        context.setBlockState(ore, Blocks.IRON_ORE);
        var her = TestBody.spawn(context, new BlockPos(7, 2, 12)).give(new ItemStack(Items.STONE_PICKAXE));
        her.run(new Mine(state -> state.isOf(Blocks.IRON_ORE), "iron_ore", 1, 16), test -> {
            test.expect(test.outcome.failed() && test.outcome.reason().equals("none_nearby"), "entered the cave");
            test.expect(context.getBlockState(ore).isOf(Blocks.IRON_ORE) && test.count(Items.RAW_IRON) == 0, "mined underground");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 500, skyAccess = true, environment = "deskpet-gametest:day")
    public void rejectsTheLastUseOfAPickBeforeSettingOff(TestContext context) {
        var ore = new BlockPos(10, 2, 12);
        context.setBlockState(ore, Blocks.IRON_ORE);
        ItemStack pick = new ItemStack(Items.STONE_PICKAXE);
        pick.setDamage(pick.getMaxDamage() - 1);
        var her = TestBody.spawn(context, new BlockPos(7, 2, 12)).give(pick);
        her.run(new Mine(state -> state.isOf(Blocks.IRON_ORE), "iron_ore", 1, 16), test -> {
            test.expect(test.outcome.failed() && "needs_tool".equals(test.outcome.reason()), "planned with a spent tool");
            test.expect(context.getBlockState(ore).isOf(Blocks.IRON_ORE), "wasted ore");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 120, skyAccess = true, environment = "deskpet-gametest:day")
    public void neverStartsForStringWithoutAnOpenLandingAndAClearApproach(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12)).give(new ItemStack(Items.STONE_SWORD));
        var web = new BlockPos(16, 3, 12);
        context.setBlockState(web, Blocks.COBWEB);
        context.setBlockState(web.down(2), Blocks.WATER);
        boolean pond = Hunt.fibres(her.body).has("web");
        context.setBlockState(web.down(2), Blocks.STONE);
        var mob = context.spawnMob(net.minecraft.entity.EntityType.SKELETON, new BlockPos(21, 2, 12));
        var first = new GatherString().start(her.body);
        mob.discard();
        her.expect(!pond && first.failed() && !her.body.navigator.active(), "unsafe collection route");
        her.body.setHealth(12);
        her.run(new GatherString(), test -> {
            test.expect(test.outcome.failed() && context.getBlockState(web).isOf(Blocks.COBWEB)
                && her.body.getBlockPos().equals(her.abs(4, 2, 12)), "left for string while hurt");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 360, skyAccess = true, environment = "deskpet-gametest:day")
    public void leavesStringAloneIfSomeoneBuildsNextToItDuringTheWalk(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(4, 2, 12)).give(new ItemStack(Items.STONE_SWORD));
        var web = new BlockPos(18, 2, 12);
        context.setBlockState(web, Blocks.COBWEB);
        var marker = her.abs(17, 2, 13);
        context.waitAndRun(6, () -> OwnerBlocks.placed(marker));
        her.run(new GatherString(), test -> {
            OwnerBlocks.removed(marker);
            test.expect("web_protected".equals(test.outcome.reason()), "missed ownership change");
            test.expect(context.getBlockState(web).isOf(Blocks.COBWEB) && test.count(Items.STRING) == 0,
                "changed protected material");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 520, skyAccess = true, environment = "deskpet-gametest:day")
    public void picksUpOneStringAtAnOpenEdgeEvenWhenCarryingShears(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3, 2, 12))
            .give(new ItemStack(Items.SHEARS)).give(new ItemStack(Items.STONE_SWORD)).give(new ItemStack(Items.STRING, 3));
        var web = new BlockPos(17, 3, 12);
        context.setBlockState(web, Blocks.COBWEB);
        context.setBlockState(new BlockPos(18, 3, 12), Blocks.COBWEB);
        her.run(new GatherString(), test -> {
            test.expect(test.outcome.progress() && test.count(Items.STRING) == 4 && test.count(Items.COBWEB) == 0,
                "the web did not become carried string");
            test.expect(test.outcome.facts().get("string").getAsInt() == 1 && context.getBlockState(web).isAir()
                && context.getBlockState(web.east()).isOf(Blocks.COBWEB), "wrong web or more than one");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 360, skyAccess = true, environment = "deskpet-gametest:day")
    public void followsStringThatBouncedPastTheLanding(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(5, 2, 12)).give(new ItemStack(Items.STONE_SWORD));
        context.setBlockState(new BlockPos(15, 3, 12), Blocks.COBWEB);
        var landing = her.abs(15, 2, 12);
        boolean[] rolled = { false };
        context.runAtEveryTick(() -> {
            if (rolled[0]) return;
            for (var drop : context.getWorld().getEntitiesByClass(net.minecraft.entity.ItemEntity.class,
                    new net.minecraft.util.math.Box(landing).expand(2), e -> e.getStack().isOf(Items.STRING))) {
                drop.setPosition(landing.getX() + 0.5, landing.getY() + 0.1, landing.getZ() + 2.1);
                drop.setVelocity(Vec3d.ZERO);
                rolled[0] = true;
            }
        });
        her.run(new GatherString(), t -> t.expect(rolled[0] && t.outcome.progress()
            && t.count(Items.STRING) == 1, "stopped at the empty landing"));
    }

    @GameTest(structure = ARENA, maxTicks = 160, skyAccess = true, environment = "deskpet-gametest:web")
    public void noticesOnlyExposedUnclaimedStringInSight(TestContext context) {
        var her = TestBody.spawn(context, new BlockPos(3, 2, 12)).give(new ItemStack(Items.STONE_SWORD));
        var web = new BlockPos(17, 3, 12);
        context.setBlockState(web, Blocks.COBWEB);
        var marker = her.abs(17, 2, 14);
        OwnerBlocks.placed(marker);
        boolean claimed = Hunt.fibres(her.body).has("web");
        OwnerBlocks.removed(marker);
        for (int x = 13; x < 21; x++) for (int z = 9; z < 16; z++)
            context.setBlockState(new BlockPos(x, 7, z), Blocks.STONE);
        boolean cave = Hunt.fibres(her.body).has("web");
        for (int x = 13; x < 21; x++) for (int z = 9; z < 16; z++)
            context.setBlockState(new BlockPos(x, 7, z), Blocks.AIR);
        for (int y = 2; y < 7; y++) context.setBlockState(new BlockPos(10, y, 12), Blocks.STONE);
        boolean wall = Hunt.fibres(her.body).has("web");
        for (int y = 2; y < 7; y++) context.setBlockState(new BlockPos(10, y, 12), Blocks.AIR);
        // Give skylight time to propagate after removing the temporary roof.
        context.waitAndRun(10, () -> {
            boolean open = Hunt.fibres(her.body).has("web");
            her.run(new Collect(2), test -> {
                test.expect(!claimed, "reported a protected web");
                test.expect(!wall, "saw a web through a wall");
                test.expect(!cave, "reported a web inside a cave");
                test.expect(open, "missed a visible source of string");
                test.expect(context.getBlockState(web).isOf(Blocks.COBWEB), "survey changed a block");
            });
        });
    }

    @GameTest(structure = ARENA, maxTicks = 150, skyAccess = true, environment = "deskpet-gametest:day")
    public void surveysAnEmptyWorkshopWithoutMovingOrLevellingTheGround(TestContext context) {
        for (int x = 1; x <= 22; x++) for (int z = 1; z <= 22; z++)
            context.setBlockState(new BlockPos(x, 1, z), Blocks.GRASS_BLOCK);
        var her = TestBody.spawn(context, new BlockPos(12, 2, 12));
        var owner = her.abs(18, 1, 12);
        OwnerBlocks.placed(owner);
        var home = her.abs(12, 2, 12);
        her.run(new StationSurvey(home, true), test -> {
            OwnerBlocks.removed(owner);
            test.expect(test.outcome.progress(), "no site on open ground");
            var a = test.outcome.facts().getAsJsonArray("chest");
            var base = new BlockPos(a.get(0).getAsInt(), a.get(1).getAsInt(), a.get(2).getAsInt());
            test.expect(base.getSquaredDistance(home) >= 49 && base.isWithinDistance(home, 20), "next to the bed or too far");
            for (var pos : BlockPos.iterate(base.add(-1,-1,-1), base.add(2,4,3))) {
                test.expect(pos.getSquaredDistance(owner) > 9, "too close to owner material");
                test.expect(pos.getY() < base.getY() ? context.getWorld().getBlockState(pos).isOf(Blocks.GRASS_BLOCK)
                    : context.getWorld().getBlockState(pos).isAir(), "changed the site");
            }
            test.expect(test.body.getBlockPos().equals(home), "moved during survey");
        });
    }
}
