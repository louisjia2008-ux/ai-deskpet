package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.skills.Fight;
import dev.deskpet.minecraft.life.skills.Hunt;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.entity.EntityType;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;

public final class CliffTests {
    private static final String YARD = "deskpet-gametest:arena";

    private TestBody ledge(TestContext c) {
        for (int x = 2; x <= 10; x++) for (int z = 5; z <= 15; z++)
            c.setBlockState(new BlockPos(x, 21, z), Blocks.STONE);
        return TestBody.spawn(c, new BlockPos(6, 22, 10));
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 460)
    public void sheepBelowCliff(TestContext c) {
        var her = ledge(c);
        c.setBlockState(new BlockPos(13,1,10), Blocks.STONE);
        var sheep = c.spawnMob(EntityType.SHEEP, new BlockPos(13, 2, 10));
        sheep.setAiDisabled(true);
        her.run(new Hunt(type -> type == EntityType.SHEEP, 1, 14), t ->
            t.expect(t.outcome.failed() && t.body.getY() >= t.abs(6,22,10).getY(), "chased down"));
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 650)
    public void fightAcrossCliff(TestContext c) {
        var her = ledge(c);
        c.setBlockState(new BlockPos(13, 21, 10), Blocks.STONE);
        var mob = c.spawnMob(EntityType.ZOMBIE, new BlockPos(13, 22, 10));
        mob.setAiDisabled(true);
        mob.setPersistent();
        her.run(new Fight(10, 4), t -> t.expect(t.body.isAlive()
            && t.body.getY() >= t.abs(6,22,10).getY(), "fell in combat"));
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 100)
    public void runningOverEdge(TestContext c) {
        var her = ledge(c);
        her.body.look(-90, 0);
        her.body.setMovement(1, 0, false, false, true);
        c.runAtTick(40, () -> {
            her.expect(her.body.isAlive() && her.body.getY() >= her.abs(6,22,10).getY()
                && her.body.getBlockX() >= her.abs(9,22,10).getX(), "ran off cliff " + her.body.getPos());
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            c.complete();
        });
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 100)
    public void hurtWithoutKnockback(TestContext c) {
        var her = ledge(c);
        her.body.look(-90, 0);
        her.body.setMovement(1, 0, false, false, true);
        c.runAtTick(15, () -> {
            her.body.damage(c.getWorld(), c.getWorld().getDamageSources().generic(), 1);
            her.expect(her.body.hurtTime > 0, "injury missing");
        });
        c.runAtTick(40, () -> {
            her.expect(her.body.isAlive() && her.body.getY() >= her.abs(6,22,10).getY()
                && her.body.getBlockX() >= her.abs(9,22,10).getX(), "injury disabled the brake " + her.body.getPos());
            dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            c.complete();
        });
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 460)
    public void huntAcrossRavine(TestContext c) {
        var her = ledge(c);
        c.setBlockState(new BlockPos(15,21,10), Blocks.STONE);
        var sheep = c.spawnMob(EntityType.SHEEP, new BlockPos(15,22,10));
        sheep.setAiDisabled(true);
        var hunt = new Hunt(type -> type == EntityType.SHEEP, 1, 14);
        c.waitAndRun(4, () -> {
            her.expect(hunt.start(her.body).running(), "did not acquire sheep");
            c.addInstantFinalTask(() -> {
                if (hunt.tick(her.body).running()) throw c.createError("chasing");
                her.expect(her.body.isAlive() && her.body.getY() >= her.abs(6,22,10).getY()
                    && sheep.isAlive(), "chased over edge");
                dev.deskpet.minecraft.life.HerPresence.leave(her.body);
            });
        });
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 100)
    public void lostSheepIsNotAKill(TestContext c) {
        var her = TestBody.spawn(c, new BlockPos(8,2,10));
        var sheep = c.spawnMob(EntityType.SHEEP, new BlockPos(15,2,10));
        sheep.setAiDisabled(true);
        c.waitAndRun(2, sheep::discard);
        her.run(new Hunt(type -> type == EntityType.SHEEP, 1, 14), t ->
            t.expect(t.outcome.failed(), "counted a vanished sheep"));
    }
}
