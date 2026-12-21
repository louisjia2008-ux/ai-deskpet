package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.skills.DigOut;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;

public final class EscapeTests {
    private static final String YARD = "deskpet-gametest:arena";

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 500)
    public void stepUpToDescend(TestContext c) {
        var at = new BlockPos(10,9,10);
        for (int x = 2; x <= 20; x++) for (int z = 8; z <= 12; z++)
            c.setBlockState(new BlockPos(x,1,z), Blocks.STONE);
        c.setBlockState(at.down(), Blocks.BEDROCK);
        for (int y = 2; y <= 10; y++) c.setBlockState(new BlockPos(11,y,10), Blocks.DIRT);
        c.setBlockState(at.east(), Blocks.BEDROCK);
        for (int x = 12; x <= 21; x++) for (int z = 8; z <= 12; z++)
            c.setBlockState(new BlockPos(x,9,z), Blocks.STONE);
        var her = TestBody.spawn(c, at).give(new ItemStack(Items.IRON_SHOVEL));
        c.waitAndRun(5, () -> her.run(new DigOut(null), t ->
            t.expect(!t.outcome.failed() && DigOut.free(t.body), "stranded beside a way down")));
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 500)
    public void pillarThroughRoof(TestContext c) {
        var at = new BlockPos(11,2,11);
        c.setBlockState(at.down(), Blocks.STONE);
        for (int x = 1; x <= 21; x++) for (int z = 1; z <= 21; z++)
            c.setBlockState(new BlockPos(x,5,z), Blocks.BEDROCK);
        for (var side : net.minecraft.util.math.Direction.Type.HORIZONTAL)
            for (int y = 0; y <= 2; y++) c.setBlockState(at.offset(side).up(y), Blocks.BEDROCK);
        c.setBlockState(at.up(2), Blocks.DIRT);
        c.setBlockState(at.up(3), Blocks.DIRT);
        var her = TestBody.spawn(c, at).give(new ItemStack(Items.DIRT,8)).give(new ItemStack(Items.IRON_SHOVEL));
        c.waitAndRun(5, () -> her.run(new DigOut(null), t ->
            t.expect(!t.outcome.failed() && DigOut.free(t.body), "stopped under diggable ceiling")));
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 160)
    public void sealedShaft(TestContext c) {
        var at = new BlockPos(11,2,11);
        c.setBlockState(at.down(), Blocks.BEDROCK);
        for (var side : net.minecraft.util.math.Direction.Type.HORIZONTAL)
            for (int y = 0; y <= 2; y++) c.setBlockState(at.offset(side).up(y), Blocks.BEDROCK);
        c.setBlockState(at.up(2), Blocks.BEDROCK);
        var her = TestBody.spawn(c, at);
        c.waitAndRun(5, () -> her.run(new DigOut(null), t ->
            t.expect("no_safe_dig".equals(t.outcome.reason()), "no stop reason")));
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 900)
    public void deepShaftWithSupplies(TestContext c) {
        var at = new BlockPos(11,2,11);
        for (var side : net.minecraft.util.math.Direction.Type.HORIZONTAL)
            for (int y = 0; y < 16; y++) c.setBlockState(at.offset(side).up(y), Blocks.BEDROCK);
        for (int x = 2; x <= 21; x++) for (int z = 2; z <= 21; z++)
            if (x != 11 || z != 11) c.setBlockState(new BlockPos(x,17,z), Blocks.BEDROCK);
        var her = TestBody.spawn(c, at).give(new ItemStack(Items.DIRT,20));
        c.waitAndRun(5, () -> her.run(new DigOut(null), t ->
            t.expect(!t.outcome.failed() && DigOut.free(t.body), "stopped with blocks left")));
    }

    @GameTest(structure = YARD, skyAccess = true, maxTicks = 200)
    public void floodedWithoutBlocks(TestContext c) {
        var at = new BlockPos(11,2,11);
        for (var side : net.minecraft.util.math.Direction.Type.HORIZONTAL)
            for (int y = 0; y <= 5; y++) c.setBlockState(at.offset(side).up(y), Blocks.BEDROCK);
        for (int y = 0; y <= 3; y++) c.setBlockState(at.up(y), Blocks.WATER);
        var her = TestBody.spawn(c, at);
        c.waitAndRun(10, () -> her.run(new DigOut(null), t ->
            t.expect("water_no_support".equals(t.outcome.reason()), "no water stop reason")));
    }
}
