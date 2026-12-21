package dev.deskpet.minecraft.gametest;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.MineFixture;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.life.skills.Craft;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.block.FluidBlock;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;

public final class MineTests {
    private static final String YARD = "deskpet-gametest:arena";
    private static final String DAY = "deskpet-gametest:day";

    private static void hill(TestContext c) {
        for (int x = 1; x <= 22; x++) for (int z = 1; z <= 22; z++) for (int y = 1; y <= 9; y++)
            c.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
    }

    private static TestBody miner(TestContext c) {
        return TestBody.spawn(c, new BlockPos(4, 10, 12))
            .give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.TORCH, 12));
    }

    @GameTest(structure = YARD, maxTicks = 1800, skyAccess = true, environment = DAY)
    public void freshStairAfterFourDeadEnds(TestContext c) {
        hill(c);
        var her = miner(c);
        var old = new JsonArray();
        // Four surveyed mouths. Short blind flights end at unbreakable walls.
        for (int z : new int[]{9, 11, 13, 15}) {
            old.add(Things.pos(her.abs(16, 10, z)));
            c.setBlockState(new BlockPos(17, 9, z), Blocks.AIR);
            c.setBlockState(new BlockPos(18, 8, z), Blocks.BEDROCK);
        }
        var args = new JsonObject();
        args.addProperty("rotation", 4);
        args.add("avoid", old);
        args.add("trail", new JsonArray());
        var home = her.abs(4, 10, 12);
        c.waitAndRun(5, () -> her.run(MineFixture.decode(her.body, home, args), t -> {
            var facts = t.outcome.facts();
            t.expect(!t.outcome.failed() && facts.get("returned").getAsBoolean(), "did not walk home");
            var trail = facts.getAsJsonArray("trail");
            t.expect(trail.size() >= 3 && trail.get(2).getAsJsonArray().get(1).getAsInt() < home.getY(), "no new flight");
            for (int z : new int[]{9, 11, 13, 15}) {
                var previous = her.abs(16, 10, z);
                for (var step : trail) {
                    var p = step.getAsJsonArray();
                    var at = new BlockPos(p.get(0).getAsInt(), p.get(1).getAsInt(), p.get(2).getAsInt());
                    t.expect(!at.equals(previous) && !at.equals(previous.east().down()), "reused a dead stair");
                    if (step == trail.get(0)) t.expect(at.getSquaredDistance(previous) >= 36, "mouth too close to the old stairs");
                }
                t.expect(c.getBlockState(new BlockPos(17, 8, z)).isOf(Blocks.STONE), "removed an old step");
            }
        }));
    }

    @GameTest(structure = YARD, maxTicks = 1800, skyAccess = true, environment = DAY)
    public void leavesSpareRubbleInTheGallery(TestContext c) {
        hill(c);
        var her = miner(c).give(new ItemStack(Items.COBBLESTONE, 64)).give(new ItemStack(Items.ANDESITE, 20))
            .give(new ItemStack(Items.DIRT, 30)).give(new ItemStack(Items.RAW_COPPER, 5));
        var args = new JsonObject();
        args.add("trail", new JsonArray());
        c.waitAndRun(5, () -> her.run(MineFixture.decode(her.body, her.abs(4, 10, 12), args), t -> {
            var facts = t.outcome.facts();
            t.expect(!t.outcome.failed() && facts.getAsJsonArray("trail").size() >= 3, "no flight to dig rubble from");
            t.expect(t.count(Items.ANDESITE) == 0 && t.count(Items.DIRT) == 16 && t.count(Items.COBBLESTONE) <= 72,
                "carried spare rubble home: andesite " + t.count(Items.ANDESITE) + " dirt " + t.count(Items.DIRT)
                    + " cobblestone " + t.count(Items.COBBLESTONE));
            t.expect(t.count(Items.RAW_COPPER) == 5 && facts.get("rubble").getAsInt() >= 34, "left finds behind or did not report rubble");
        }));
    }

    static JsonObject deepArgs(TestBody her) {
        var trail = new JsonArray();
        for (int i = 0; i < 3; i++) {
            var step = new BlockPos(14 + i, 10 - i, 12);
            trail.add(Things.pos(her.context.getAbsolutePos(step)));
            for (int y = 0; y < 3; y++) her.context.setBlockState(step.up(y), Blocks.AIR);
        }
        var args = new JsonObject();
        args.add("trail", trail);
        args.addProperty("deep", true);
        args.addProperty("count", 3);
        return args;
    }

    static TestBody equipped(TestContext c) {
        hill(c);
        var her = miner(c).give(new ItemStack(Items.IRON_PICKAXE)).give(new ItemStack(Items.WATER_BUCKET));
        her.body.equipStack(EquipmentSlot.CHEST, new ItemStack(Items.IRON_CHESTPLATE));
        her.body.equipStack(EquipmentSlot.OFFHAND, new ItemStack(Items.SHIELD));
        return her;
    }

    @GameTest(structure = YARD, maxTicks = 60, skyAccess = true, environment = DAY)
    public void requiresWornChestplate(TestContext c) {
        var her = equipped(c);
        her.body.equipStack(EquipmentSlot.CHEST, ItemStack.EMPTY);
        her.give(new ItemStack(Items.IRON_CHESTPLATE));
        var walk = MineFixture.decode(her.body, her.abs(4, 10, 12), deepArgs(her));
        var result = walk.start(her.body);
        her.expect(result.failed() && "deep_equipment".equals(result.reason()), "unworn armour counted as protection");
        dev.deskpet.minecraft.life.HerPresence.leave(her.body);
        c.complete();
    }

    @GameTest(structure = YARD, maxTicks = 800, skyAccess = true, environment = "deskpet-gametest:late_mine")
    public void refusesLateRoundTrip(TestContext c) {
        var her = equipped(c);
        var walk = MineFixture.decode(her.body, her.abs(4, 10, 12), deepArgs(her));
        var result = walk.start(her.body);
        her.expect(result.failed() && "daylight".equals(result.reason()) && !her.body.navigator.active(),
            "started without time to return");
        dev.deskpet.minecraft.life.HerPresence.leave(her.body);
        c.complete();
    }

    @GameTest(structure = YARD, maxTicks = 2900, skyAccess = true, environment = DAY)
    public void keepsDescendingBelowIron(TestContext c) {
        var her = equipped(c);
        var home = her.abs(4, 10, 12);
        var walk = MineFixture.decode(her.body, home, deepArgs(her));
        c.waitAndRun(5, () -> her.run(walk, t -> {
            var facts = t.outcome.facts();
            t.expect(!t.outcome.failed() && facts.get("returned").getAsBoolean(), "did not climb back");
            int y = home.getY();
            for (var step : facts.getAsJsonArray("trail")) {
                int next = step.getAsJsonArray().get(1).getAsInt();
                t.expect(next >= y - 1 && next <= y && next >= -58, "shaft or below the target");
                y = next;
            }
            t.expect(y <= Math.max(home.getY() - 6, -58), "stayed in the iron gallery");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 2500, skyAccess = true, environment = DAY)
    public void visibleDiamondsOnly(TestContext c) {
        var her = equipped(c);
        var walk = MineFixture.decode(her.body, her.abs(4, 10, 12), deepArgs(her));
        for (int z = 13; z <= 15; z++) c.setBlockState(new BlockPos(16, 8, z), Blocks.DEEPSLATE_DIAMOND_ORE);
        var hidden = new BlockPos(16, 8, 10);
        c.setBlockState(hidden, Blocks.DIAMOND_ORE);
        c.waitAndRun(5, () -> her.run(walk, t -> {
            t.expect(t.count(Items.DIAMOND) == 3 && t.outcome.facts().get("returned").getAsBoolean(),
                "failed to follow the exposed seam home");
            t.expect(c.getBlockState(hidden).isOf(Blocks.DIAMOND_ORE) && c.getBlockState(hidden.south()).isOf(Blocks.STONE),
                "dug toward hidden diamonds");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 2600, skyAccess = true, environment = DAY)
    public void refusesLavaUnderTheNextStep(TestContext c) {
        var her = equipped(c);
        var walk = MineFixture.decode(her.body, her.abs(4, 10, 12), deepArgs(her));
        var first = new BlockPos(17, 7, 12);
        // Diagonally under the step, within two blocks but not touching any of the three cuts or the floor's faces.
        c.setBlockState(first.add(1, -1, 1), Blocks.LAVA);
        var beside = new BlockPos(16, 8, 13);
        c.setBlockState(beside, Blocks.DIAMOND_ORE);
        c.setBlockState(beside.south(), Blocks.LAVA);
        boolean[] crossed = {false};
        c.runAtEveryTick(() -> {
            if (her.body.getBlockPos().equals(c.getAbsolutePos(first))) crossed[0] = true;
        });
        c.waitAndRun(5, () -> her.run(walk, t -> {
            t.expect(!crossed[0] && c.getBlockState(first).isOf(Blocks.STONE), "opened or stood over lava");
            t.expect(t.count(Items.DIAMOND) == 0 && c.getBlockState(beside).isOf(Blocks.DIAMOND_ORE), "opened lava behind ore");
            t.expect(t.outcome.facts().get("returned").getAsBoolean(), "did not return");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 1300, skyAccess = true, environment = DAY)
    public void quenchesTheFlowAndRecoversWater(TestContext c) {
        flowing(c, true, false);
    }

    @GameTest(structure = YARD, maxTicks = 3200, skyAccess = true, environment = DAY)
    public void quenchesFlowFromAnOpenNotch(TestContext c) {
        flowing(c, true, true);
    }

    @GameTest(structure = YARD, maxTicks = 1300, skyAccess = true, environment = DAY)
    public void retreatsWhenTheBucketIsLost(TestContext c) {
        flowing(c, false, false);
    }

    private static void flowing(TestContext c, boolean keep, boolean notch) {
        var her = equipped(c);
        var walk = MineFixture.decode(her.body, her.abs(4, 10, 12), deepArgs(her));
        var feet = new BlockPos(16, 8, 12);
        var lava = notch ? feet.south().east() : feet.south();
        boolean[] seen = {false, false};
        c.runAtEveryTick(() -> {
            if (her.body.isRemoved()) return;
            if (!seen[0] && her.body.getBlockPos().equals(c.getAbsolutePos(feet)) && her.body.isOnGround()) {
                seen[0] = true;
                if (!keep) {
                    var bag = her.body.getInventory();
                    for (int i = 0; i < bag.size(); i++) if (bag.getStack(i).isOf(Items.WATER_BUCKET)) bag.removeStack(i);
                }
                if (notch) c.setBlockState(feet.south(), Blocks.AIR);
                c.setBlockState(lava, Blocks.LAVA.getDefaultState().with(FluidBlock.LEVEL, 3));
            }
            if (her.count(Items.BUCKET) > 0 && c.getBlockState(feet).getFluidState().isIn(FluidTags.WATER)) seen[1] = true;
        });
        c.waitAndRun(5, () -> her.run(walk, t -> {
            t.expect(seen[0] && t.body.isAlive() && !t.body.isOnFire(), "never met the flow safely");
            t.expect(!t.outcome.failed() && t.outcome.facts().get("returned").getAsBoolean(), "did not retreat");
            if (keep) {
                t.expect(seen[1] && c.getBlockState(lava).isOf(Blocks.COBBLESTONE), "flow did not turn to cobblestone");
                t.expect(t.count(Items.WATER_BUCKET) == 1 && t.count(Items.BUCKET) == 0
                    && c.getBlockState(feet).getFluidState().isEmpty(), "left water in the mine");
            } else t.expect(!seen[1] && "lava".equals(t.outcome.facts().get("why").getAsString())
                && t.outcome.facts().get("steps").getAsInt() == 0, "continued without water");
        }));
    }

    /** Real walking time on a saved staircase down from sea level, including every corner on the climb. */
    @GameTest(structure = YARD, maxTicks = 5900, skyAccess = true, environment = DAY)
    public void resumesFromSeaLevelAndClimbsBack(TestContext c) {
        int top = 64 - c.getAbsolutePos(BlockPos.ORIGIN).getY();
        for (int x = 1; x <= 15; x++) for (int z = 4; z <= 8; z++)
            c.setBlockState(new BlockPos(x, top - 1, z), Blocks.STONE);
        for (int x = 11; x <= 23; x++) for (int z = 3; z <= 17; z++) for (int y = top - 124; y < top; y++)
            c.setBlockState(new BlockPos(x, y, z), Blocks.DEEPSLATE);
        var trail = new JsonArray();
        var point = new BlockPos(14, top, 6);
        var facing = net.minecraft.util.math.Direction.EAST;
        for (int step = 0; step <= 120; step++) {
            trail.add(Things.pos(c.getAbsolutePos(point)));
            for (int h = 0; h < 3; h++) c.setBlockState(point.up(h), Blocks.AIR);
            if (step > 0 && step % 8 == 0) facing = facing.rotateYClockwise();
            point = point.offset(facing).down();
        }
        // The 121st step is a turn at the end of the saved flight. Two new steps reach -58.
        var bottom = point.offset(facing).down();
        c.setBlockState(bottom.offset(facing.rotateYClockwise()), Blocks.DEEPSLATE_DIAMOND_ORE);
        var her = TestBody.spawn(c, new BlockPos(2, top, 6))
            .give(new ItemStack(Items.IRON_PICKAXE)).give(new ItemStack(Items.WATER_BUCKET)).give(new ItemStack(Items.TORCH, 16));
        her.body.equipStack(EquipmentSlot.CHEST, new ItemStack(Items.IRON_CHESTPLATE));
        her.body.equipStack(EquipmentSlot.OFFHAND, new ItemStack(Items.SHIELD));
        var args = new JsonObject();
        args.add("trail", trail);
        args.addProperty("deep", true);
        args.addProperty("count", 1);
        var home = her.abs(2, top, 6);
        var shift = MineFixture.decode(her.body, home, args);
        c.waitAndRun(5, () -> her.run(shift, t -> {
            var facts = t.outcome.facts();
            t.expect(!t.outcome.failed() && facts.get("returned").getAsBoolean()
                && t.body.getBlockPos().isWithinDistance(home, 6), "did not make the round trip");
            t.expect(facts.getAsJsonArray("trail").contains(Things.pos(c.getAbsolutePos(bottom)))
                && t.count(Items.DIAMOND) == 1 && c.getAbsolutePos(bottom).getY() == -58, "missed the turn or the diamond");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 1700, skyAccess = true, environment = DAY)
    public void resumesPastTheWalkedFork(TestContext c) {
        resumeFork(c, false);
    }

    @GameTest(structure = YARD, maxTicks = 1700, skyAccess = true, environment = DAY)
    public void refusesADamagedFork(TestContext c) {
        resumeFork(c, true);
    }

    private static void resumeFork(TestContext c, boolean breach) {
        hill(c);
        var her = miner(c);
        var args = new JsonObject();
        var trail = new JsonArray();
        // She first walked east, then branched south at step five. The east gallery remains open.
        for (int step = 0; step <= 8; step++) {
            var p = new BlockPos(13 + Math.min(5, step), 10 - Math.min(5, step), 12 + Math.max(0, step - 5));
            trail.add(Things.pos(c.getAbsolutePos(p)));
            for (int h = 0; h < 3; h++) c.setBlockState(p.up(h), Blocks.AIR);
        }
        for (int x = 19; x <= 22; x++) for (int h = 0; h < 3; h++)
            c.setBlockState(new BlockPos(x, 5 + h, 12), Blocks.AIR);
        if (breach) for (int z = 7; z <= 11; z++) for (int h = 0; h < 3; h++)
            c.setBlockState(new BlockPos(19, 5 + h, z), Blocks.AIR);
        c.setBlockState(new BlockPos(18, 5, 16), Blocks.IRON_ORE);
        args.add("trail", trail);
        args.add("links", com.google.gson.JsonParser.parseString("[[5,1,0,0]]"));
        args.addProperty("count", 1);
        var shift = MineFixture.decode(her.body, her.abs(4, 10, 12), args);
        c.waitAndRun(5, () -> her.run(shift, t -> {
            t.expect(!t.outcome.failed() && t.outcome.facts().get("returned").getAsBoolean(), "failed to get home");
            if (breach) t.expect(t.count(Items.RAW_IRON) == 0 && "unsafe".equals(t.outcome.facts().get("why").getAsString()),
                "ignored a breach at an old doorway");
            else t.expect(t.count(Items.RAW_IRON) == 1, "mistook her own walked fork for a cave");
            t.expect(c.getBlockState(new BlockPos(19, 4, 12)).isOf(Blocks.STONE), "cut through the other flight");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 1300, skyAccess = true, environment = DAY)
    public void fillsBelowTheRidge(TestContext c) {
        for (int x = 1; x <= 21; x++) for (int z = 8; z <= 16; z++) {
            int y = Math.max(1, Math.min(9, 14 - x));
            for (int h = 0; h <= y; h++) c.setBlockState(new BlockPos(x, h, z), Blocks.STONE);
        }
        c.setBlockState(new BlockPos(16, 1, 12), Blocks.WATER);
        var her = TestBody.spawn(c, new BlockPos(4, 10, 12)).give(new ItemStack(Items.BUCKET));
        boolean[] wet = {false};
        c.runAtEveryTick(() -> {
            if (her.body.isTouchingWater()) wet[0] = true;
        });
        c.waitAndRun(5, () -> her.run(MineFixture.findBank(her.body), t -> {
            t.expect(!t.outcome.failed() && t.count(Items.WATER_BUCKET) == 1 && !wet[0], "missed the reachable lower bank");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 1300, skyAccess = true, environment = DAY)
    public void savesIronForHarderOres(TestContext c) {
        var her = equipped(c);
        var args = deepArgs(her);
        args.addProperty("deep", false);
        args.addProperty("keepIron", true);
        args.addProperty("count", 1);
        c.setBlockState(new BlockPos(16, 8, 13), Blocks.IRON_ORE);
        var shift = MineFixture.decode(her.body, her.abs(4, 10, 12), args);
        c.waitAndRun(5, () -> her.run(shift, t -> {
            t.expect(t.count(Items.RAW_IRON) == 1, "no iron");
            t.expect(t.body.hands.count(s -> s.isOf(Items.IRON_PICKAXE) && !s.isDamaged()) == 1
                && t.body.hands.count(s -> s.isOf(Items.STONE_PICKAXE) && s.isDamaged()) == 1, "spent the only iron pick on soft rock");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 2500, skyAccess = true, environment = DAY)
    public void bringsMixedDeepOreHome(TestContext c) {
        var her = equipped(c);
        var args = deepArgs(her);
        args.addProperty("keepIron", true);
        c.setBlockState(new BlockPos(16, 8, 13), Blocks.DEEPSLATE_IRON_ORE);
        c.setBlockState(new BlockPos(16, 8, 14), Blocks.DEEPSLATE_GOLD_ORE);
        c.setBlockState(new BlockPos(16, 8, 15), Blocks.DEEPSLATE_REDSTONE_ORE);
        var shift = MineFixture.decode(her.body, her.abs(4, 10, 12), args);
        c.waitAndRun(5, () -> her.run(shift, t -> {
            t.expect(t.count(Items.RAW_IRON) == 1 && t.count(Items.RAW_GOLD) == 1 && t.count(Items.REDSTONE) > 0,
                "left the exposed deep ore behind");
            t.expect(t.outcome.facts().get("returned").getAsBoolean(), "did not bring ore home");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 2300, skyAccess = true, environment = DAY)
    public void craftsWithTheDiamondsSheCarriesHome(TestContext c) {
        var her = equipped(c).give(new ItemStack(Items.STICK, 2));
        var args = deepArgs(her);
        args.addProperty("keepIron", true);
        for (int z = 13; z <= 15; z++) c.setBlockState(new BlockPos(16, 8, z), Blocks.DEEPSLATE_DIAMOND_ORE);
        var home = her.abs(4, 10, 12);
        c.setBlockState(new BlockPos(5, 10, 11), Blocks.CRAFTING_TABLE);
        var shift = MineFixture.decode(her.body, home, args);
        var sequence = TestBody.inOrder(shift, new Craft("minecraft:diamond_pickaxe", 1));
        c.waitAndRun(5, () -> her.run(sequence, t -> {
            t.expect(!t.outcome.failed() && t.body.getBlockPos().isWithinDistance(home, 6), "missed the table at home");
            t.expect(t.count(Items.DIAMOND_PICKAXE) == 1 && t.count(Items.DIAMOND) == 0 && t.count(Items.STICK) == 0,
                "did not turn the haul and two sticks into a pick");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 1300, skyAccess = true, environment = DAY)
    public void stopsMidCutWhenLavaReachesTheOre(TestContext c) {
        var her = equipped(c);
        var shift = MineFixture.decode(her.body, her.abs(4, 10, 12), deepArgs(her));
        var exposed = new BlockPos(16, 8, 13);
        c.setBlockState(exposed, Blocks.DEEPSLATE_DIAMOND_ORE);
        boolean[] digging = {false};
        c.runAtEveryTick(() -> {
            if (digging[0] || !her.body.hands.digging()) return;
            digging[0] = true;
            c.setBlockState(exposed.south(), Blocks.LAVA);
        });
        c.waitAndRun(5, () -> her.run(shift, t -> {
            t.expect(digging[0] && c.getBlockState(exposed).isOf(Blocks.DEEPSLATE_DIAMOND_ORE), "cut into new lava");
            t.expect(!t.outcome.failed() && t.outcome.facts().get("returned").getAsBoolean(), "did not climb back");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 2800, skyAccess = true, environment = DAY)
    public void rechecksTheFloorAsSheStepsForward(TestContext c) {
        var her = equipped(c);
        var shift = MineFixture.decode(her.body, her.abs(4, 10, 12), deepArgs(her));
        var step = new BlockPos(17, 7, 12);
        boolean[] seen = {false, false};
        c.runAtEveryTick(() -> {
            if (her.body.isRemoved()) return;
            var nav = her.body.navigator;
            if (!seen[0] && c.getBlockState(step).isAir() && nav.active() && !nav.searching()) {
                c.setBlockState(step.add(1, -1, 1), Blocks.LAVA);
                seen[0] = true;
            }
            if (her.body.getBlockPos().equals(c.getAbsolutePos(step))) seen[1] = true;
        });
        c.waitAndRun(5, () -> her.run(shift, t -> {
            t.expect(seen[0] && !seen[1], "stepped over new lava after route planning");
            t.expect(!t.outcome.failed() && t.outcome.facts().get("returned").getAsBoolean(), "failed to leave the stair");
        }));
    }
}
