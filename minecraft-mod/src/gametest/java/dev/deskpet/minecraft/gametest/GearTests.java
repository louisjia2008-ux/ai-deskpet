package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.HerPresence;
import dev.deskpet.minecraft.life.Wardrobe;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;

public final class GearTests {
    private static final String YARD = "deskpet-gametest:arena";

    private TestBody floor(TestContext c) {
        for (int x = 4; x <= 8; x++) for (int z = 4; z <= 8; z++) c.setBlockState(new BlockPos(x, 1, z), Blocks.STONE);
        return TestBody.spawn(c, new BlockPos(6, 2, 6));
    }

    @GameTest(structure = YARD, maxTicks = 20)
    public void wearsBetterArmour(TestContext c) {
        var her = floor(c);
        her.give(new ItemStack(Items.LEATHER_HELMET)).give(new ItemStack(Items.IRON_CHESTPLATE)).give(new ItemStack(Items.IRON_BOOTS));
        her.body.equipStack(EquipmentSlot.HEAD, new ItemStack(Items.IRON_HELMET));
        int changed = Wardrobe.wearBest(her.body);
        her.expect(changed == 2, "changed " + changed);
        her.expect(her.body.getEquippedStack(EquipmentSlot.CHEST).isOf(Items.IRON_CHESTPLATE), "no chestplate");
        her.expect(her.body.getEquippedStack(EquipmentSlot.FEET).isOf(Items.IRON_BOOTS), "no boots");
        her.expect(her.body.getEquippedStack(EquipmentSlot.HEAD).isOf(Items.IRON_HELMET), "swapped a better helmet off");
        her.expect(her.count(Items.LEATHER_HELMET) == 1 && her.count(Items.IRON_CHESTPLATE) == 1, "lost a piece");
        her.expect(Wardrobe.wearBest(her.body) == 0, "not idempotent");
        c.runAtTick(5, () -> {
            her.expect(her.body.getArmor() >= 6 + 2 + 2, "armour " + her.body.getArmor());
            HerPresence.leave(her.body);
            c.complete();
        });
    }

    @GameTest(structure = YARD, maxTicks = 20)
    public void holdsHardestSword(TestContext c) {
        var her = floor(c);
        her.give(new ItemStack(Items.IRON_AXE)).give(new ItemStack(Items.STONE_SWORD)).give(new ItemStack(Items.IRON_SWORD));
        her.body.hands.holdWeapon();
        her.expect(her.body.getMainHandStack().isOf(Items.IRON_SWORD), "holding " + her.body.getMainHandStack());
        HerPresence.leave(her.body);
        c.complete();
    }

    @GameTest(structure = YARD, maxTicks = 20)
    public void axeOnlyWithoutSword(TestContext c) {
        var her = floor(c);
        her.give(new ItemStack(Items.WOODEN_AXE)).give(new ItemStack(Items.STONE_AXE));
        her.body.hands.holdWeapon();
        her.expect(her.body.getMainHandStack().isOf(Items.STONE_AXE), "holding " + her.body.getMainHandStack());
        HerPresence.leave(her.body);
        c.complete();
    }

    /** One ore beside the stair belongs to a seam going into the wall. She opens a short pocket to follow it. */
    @GameTest(structure = YARD, maxTicks = 1600, skyAccess = true, environment = "deskpet-gametest:day")
    public void followsASeamOffTheStair(TestContext c) {
        for (int x = 2; x <= 21; x++) for (int z = 10; z <= 16; z++) for (int y = 3; y <= 7; y++)
            c.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        for (int z = 13; z <= 15; z++) c.setBlockState(new BlockPos(17, 7, z), Blocks.IRON_ORE);
        var her = TestBody.spawn(c, new BlockPos(4, 8, 12)).give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.TORCH, 8));
        var trail = new com.google.gson.JsonArray();
        trail.add(dev.deskpet.minecraft.life.Things.pos(her.abs(16, 8, 12)));
        var home = her.abs(4, 8, 12);
        c.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.skills.ProspectIron(home, trail, 4, 0), t -> {
            t.expect(t.count(Items.RAW_IRON) >= 3, "followed only " + t.count(Items.RAW_IRON));
            t.expect(t.outcome.facts().get("returned").getAsBoolean() && t.body.getBlockPos().isWithinDistance(home, 5), "did not return");
        }));
    }

    /** A shield in the free off hand; she raises it walking up to an archer and lowers it only to strike. */
    @GameTest(structure = YARD, maxTicks = 700)
    public void raisesShieldAgainstSkeleton(TestContext c) {
        for (int x = 2; x <= 20; x++) for (int z = 4; z <= 8; z++) c.setBlockState(new BlockPos(x, 1, z), Blocks.STONE);
        var her = TestBody.spawn(c, new BlockPos(4, 2, 6)).give(new ItemStack(Items.IRON_SWORD)).give(new ItemStack(Items.SHIELD));
        her.expect(Wardrobe.wearBest(her.body) == 1 && her.body.getOffHandStack().isOf(Items.SHIELD), "shield not in off hand");
        var skeleton = c.spawnMob(net.minecraft.entity.EntityType.SKELETON, new BlockPos(13, 2, 6));
        skeleton.equipStack(EquipmentSlot.HEAD, new ItemStack(Items.LEATHER_HELMET));
        skeleton.setPersistent();
        boolean[] blocked = { false };
        c.runAtEveryTick(() -> { if (!her.body.isRemoved() && her.body.isBlocking()) blocked[0] = true; });
        her.run(new dev.deskpet.minecraft.life.skills.Fight(12, 4), t -> {
            t.expect(blocked[0], "never raised the shield");
            t.expect(!skeleton.isAlive() && t.body.isAlive(), "fight lost: health " + t.body.getHealth());
            t.expect(!t.body.isUsingItem(), "left the shield up");
        });
    }

    /** Three falling strikes of an iron sword fell a (helmeted, so not burning) zombie that takes four standing ones. */
    @GameTest(structure = YARD, maxTicks = 400)
    public void strikesWhileFalling(TestContext c) {
        var her = floor(c).give(new ItemStack(Items.IRON_SWORD));
        var zombie = c.spawnMob(net.minecraft.entity.EntityType.ZOMBIE, new BlockPos(6, 2, 8));
        zombie.equipStack(EquipmentSlot.HEAD, new ItemStack(Items.LEATHER_HELMET));
        zombie.setAiDisabled(true);
        zombie.setPersistent();
        her.run(new dev.deskpet.minecraft.life.skills.Fight(8, 4), t -> {
            t.expect(!zombie.isAlive(), "zombie survived");
            t.expect(t.outcome.facts().get("hits").getAsInt() <= 3, "no critical hits: " + t.outcome.facts());
        });
    }

    /** A zombie in a sealed cave beside the stair, out of sight, does not end the shift; she still brings the iron home. */
    @GameTest(structure = YARD, maxTicks = 1600, skyAccess = true, environment = "deskpet-gametest:day")
    public void keepsDiggingPastAnUnseenCaveToTheSide(TestContext c) {
        for (int x = 2; x <= 21; x++) for (int z = 6; z <= 16; z++) for (int y = 2; y <= 7; y++)
            c.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        for (int y = 3; y <= 4; y++) c.setBlockState(new BlockPos(17, y, 15), Blocks.AIR);
        var zombie = c.spawnMob(net.minecraft.entity.EntityType.ZOMBIE, new BlockPos(17, 3, 15));
        zombie.setAiDisabled(true);
        zombie.setPersistent();
        c.setBlockState(new BlockPos(18, 6, 12), Blocks.IRON_ORE);
        var her = TestBody.spawn(c, new BlockPos(4, 8, 12)).give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.TORCH, 8));
        var trail = new com.google.gson.JsonArray();
        trail.add(dev.deskpet.minecraft.life.Things.pos(her.abs(16, 8, 12)));
        var home = her.abs(4, 8, 12);
        c.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.skills.ProspectIron(home, trail, 1, 0), t -> {
            var why = t.outcome.facts().get("why").getAsString();
            t.expect(!"danger".equals(why) && t.count(Items.RAW_IRON) >= 1, "gave up for an unseen cave: " + why);
        }));
    }

    /** A zombie heard in a sealed cave straight ahead: she turns the gallery aside and keeps working, never breaking in. */
    @GameTest(structure = YARD, maxTicks = 1600, skyAccess = true, environment = "deskpet-gametest:day")
    public void turnsTheGalleryAwayFromACaveAhead(TestContext c) {
        for (int x = 2; x <= 22; x++) for (int y = 2; y <= 9; y++) for (int z = 2; z <= 22; z++)
            c.setBlockState(new BlockPos(x, y, z), Blocks.STONE);
        var trail = new com.google.gson.JsonArray();
        for (int n = 0; n < 3; n++) {
            var p = new BlockPos(14 + n, 10 - n, 12);
            trail.add(dev.deskpet.minecraft.life.Things.pos(c.getAbsolutePos(p)));
            for (int h = 0; h < 3; h++) c.setBlockState(p.up(h), Blocks.AIR);
        }
        for (int y = 7; y <= 8; y++) c.setBlockState(new BlockPos(20, y, 12), Blocks.AIR);
        var zombie = c.spawnMob(net.minecraft.entity.EntityType.ZOMBIE, new BlockPos(20, 7, 12));
        zombie.setAiDisabled(true);
        zombie.setPersistent();
        var her = TestBody.spawn(c, new BlockPos(4, 10, 12)).give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.TORCH, 12));
        var home = her.abs(4, 10, 12);
        c.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.skills.ProspectIron(home, trail, 1, 0), t -> {
            var facts = t.outcome.facts();
            t.expect(!"danger".equals(facts.get("why").getAsString()) && facts.getAsJsonArray("trail").size() > 5,
                "gave up instead of turning: " + facts.get("why") + " trail " + facts.getAsJsonArray("trail").size());
            t.expect(c.getBlockState(new BlockPos(19, 7, 12)).isOf(Blocks.STONE) && c.getBlockState(new BlockPos(19, 8, 12)).isOf(Blocks.STONE),
                "broke into the cave");
        }));
    }

    /** An empty bucket and a pond a few blocks off: she walks to the bank and fills it without wading in. */
    @GameTest(structure = YARD, maxTicks = 400)
    public void fillsBucketFromAPond(TestContext c) {
        for (int x = 2; x <= 14; x++) for (int z = 4; z <= 8; z++) {
            c.setBlockState(new BlockPos(x, 0, z), Blocks.STONE);
            c.setBlockState(new BlockPos(x, 1, z), Blocks.STONE);
        }
        c.setBlockState(new BlockPos(12, 1, 6), Blocks.WATER);
        var her = TestBody.spawn(c, new BlockPos(4, 2, 6)).give(new ItemStack(Items.BUCKET));
        c.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.skills.FillBucket(16), t -> {
            t.expect(t.outcome.status() == dev.deskpet.minecraft.life.Outcome.Status.OK, "not filled; pond at " + t.abs(12, 1, 6) + " she at " + t.body.getBlockPos());
            t.expect(t.count(Items.WATER_BUCKET) == 1 && t.count(Items.BUCKET) == 0, "bucket " + t.count(Items.WATER_BUCKET));
            t.expect(!t.body.isTouchingWater(), "waded in");
        }));
    }

    /** A house on a hill and the river 75 blocks above it, up a stair that winds round the arena:
     * past the old 56-block search, without building over the arenas next to this one. */
    @GameTest(structure = YARD, maxTicks = 2400, skyAccess = true, environment = "deskpet-gametest:far_bank")
    public void climbsToAFarRiver(TestContext c) {
        int base = 11;
        var ring = new java.util.ArrayList<BlockPos>();
        for (int x = 2; x < 21; x++) ring.add(new BlockPos(x, 0, 2));
        for (int z = 2; z < 21; z++) ring.add(new BlockPos(21, 0, z));
        for (int x = 21; x > 2; x--) ring.add(new BlockPos(x, 0, 21));
        for (int z = 21; z > 2; z--) ring.add(new BlockPos(2, 0, z));
        for (int i = 0; i < ring.size(); i++) {
            var cell = ring.get(i);
            for (int y = base - 1; y < base + i; y++) c.setBlockState(cell.withY(y), Blocks.STONE);
        }
        var last = ring.getLast().withY(base + ring.size() - 1);
        var river = last.west().down();
        for (var side : java.util.List.of(river.west(), river.north(), river.south(), river.down())) c.setBlockState(side, Blocks.STONE);
        c.setBlockState(river, Blocks.WATER);
        var her = TestBody.spawn(c, new BlockPos(2, base, 2)).give(new ItemStack(Items.BUCKET));
        c.waitAndRun(5, () -> her.run(new dev.deskpet.minecraft.life.skills.FillBucket(24, true), t -> {
            // The stair stands far above the arena, where the next batch may be placed. Take it down first.
            for (int i = 0; i < ring.size(); i++) for (int y = base - 1; y < base + i; y++) c.setBlockState(ring.get(i).withY(y), Blocks.AIR);
            for (var side : java.util.List.of(river, river.west(), river.north(), river.south(), river.down())) c.setBlockState(side, Blocks.AIR);
            t.expect(t.outcome.status() == dev.deskpet.minecraft.life.Outcome.Status.OK,
                "not filled: " + t.outcome.reason() + " " + t.outcome.facts() + " she at " + t.body.getBlockPos());
            t.expect(t.count(Items.WATER_BUCKET) == 1, "bucket " + t.count(Items.WATER_BUCKET));
            t.expect(!t.body.isTouchingWater(), "waded in");
        }));
    }

    @GameTest(structure = YARD, maxTicks = 40)
    public void noWaterNoBucketTrip(TestContext c) {
        var her = floor(c).give(new ItemStack(Items.BUCKET));
        her.run(new dev.deskpet.minecraft.life.skills.FillBucket(16), t -> {
            t.expect(t.outcome.failed() && "no_reachable_water".equals(t.outcome.reason()), "expected no water");
        });
    }
}
