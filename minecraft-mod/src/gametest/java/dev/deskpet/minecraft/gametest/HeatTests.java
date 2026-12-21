package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.HerPresence;
import dev.deskpet.minecraft.life.LifeChannel;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.skills.Fight;
import dev.deskpet.minecraft.life.skills.Rest;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.entity.EntityType;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;

public final class HeatTests {
    private static final String YARD = "deskpet-gametest:yard";

    @GameTest(structure = YARD, maxTicks = 60)
    public void lavaInterruptsRest(TestContext context) {
        escape(context, new Rest(100));
    }

    @GameTest(structure = YARD, maxTicks = 60)
    public void lavaInterruptsFight(TestContext context) {
        var zombie = context.spawnMob(EntityType.ZOMBIE, new BlockPos(13, 2, 6));
        zombie.setAiDisabled(true);
        zombie.setPersistent();
        escape(context, new Fight(16, 4));
    }

    private void escape(TestContext context, Skill skill) {
        var at = new BlockPos(6, 2, 6);
        var her = TestBody.spawn(context, at);
        var body = her.body;
        her.expect(skill.start(body).running(), "skill must be active");
        for (int x = -2; x <= 0; x++) for (int z = -2; z <= 2; z++)
            context.setBlockState(at.add(x, 0, z), Blocks.LAVA);
        for (int z = -3; z <= 3; z++) context.setBlockState(at.add(1, 0, z), Blocks.STONE);
        boolean[] stopped = {false};
        context.addInstantFinalTask(() -> {
            her.expect(body.isAlive(), "died before landing");
            if (!stopped[0] && !body.isInLava()) throw context.createError("waiting for lava contact");
            boolean busy = body.heat.tick(body, () -> {
                if (!stopped[0]) {
                    her.expect(LifeChannel.observe(context.getWorld().getServer(), body).get("inLava").getAsBoolean(), "missing lava");
                    skill.stop(body);
                    stopped[0] = true;
                }
            });
            if (busy) throw context.createError("escaping at " + body.getPos());
            her.expect(stopped[0] && !body.isInLava() && body.isOnGround()
                && body.getBlockX() >= her.abs(7, 2, 6).getX(), "not on the bank");
            HerPresence.leave(body);
        });
    }

    @GameTest(structure = YARD, maxTicks = 50)
    public void burningStepsIntoWater(TestContext context) {
        var at = new BlockPos(6, 2, 6);
        var her = TestBody.spawn(context, at);
        var body = her.body;
        context.setBlockState(at.east(), Blocks.WATER);
        body.setFireTicks(200);
        boolean[] moved = {false};
        context.addInstantFinalTask(() -> {
            her.expect(body.isAlive(), "died before reaching water");
            if (body.heat.tick(body, () -> moved[0] = true) || body.isOnFire())
                throw context.createError("still burning at " + body.getPos());
            her.expect(moved[0] && body.isTouchingWater(), "did not enter water");
            HerPresence.leave(body);
        });
    }

    /** No water within reach: she empties her bucket at her feet, and once the fire is out scoops it back up. */
    @GameTest(structure = YARD, maxTicks = 80)
    public void burningPoursHerBucketAndTakesItBack(TestContext context) {
        var at = new BlockPos(6, 2, 6);
        var her = TestBody.spawn(context, at).give(new net.minecraft.item.ItemStack(net.minecraft.item.Items.WATER_BUCKET));
        var body = her.body;
        body.setFireTicks(200);
        boolean[] poured = {false};
        context.addInstantFinalTask(() -> {
            her.expect(body.isAlive(), "died burning");
            body.heat.tick(body, () -> poured[0] = true);
            if (body.isOnFire()) throw context.createError("still burning at " + body.getPos());
            var feet = her.abs(6, 2, 6);
            if (!context.getWorld().getFluidState(feet).isEmpty()) throw context.createError("water left at her feet");
            her.expect(poured[0], "fire went out without pouring");
            her.expect(her.count(net.minecraft.item.Items.WATER_BUCKET) == 1, "bucket not refilled");
            for (var p : BlockPos.iterate(feet.add(-2, -1, -2), feet.add(2, 1, 2)))
                her.expect(context.getWorld().getFluidState(p).isEmpty(), "stream left at " + p);
            HerPresence.leave(body);
        });
    }
}
