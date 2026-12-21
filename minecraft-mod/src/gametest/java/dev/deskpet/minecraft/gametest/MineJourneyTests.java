package dev.deskpet.minecraft.gametest;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.MineFixture;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.life.skills.Craft;
import dev.deskpet.minecraft.life.skills.Eat;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/** One body, one inventory. Only the iron stairs exist when the first deep shift starts. */
public final class MineJourneyTests {
    @GameTest(structure = "deskpet-gametest:arena", maxTicks = 3500, skyAccess = true, environment = "deskpet-gametest:day")
    public void takesExposedRoofOreWithoutCuttingTheFloor(TestContext c) {
        var her = MineTests.equipped(c);
        var args = MineTests.deepArgs(her);
        args.addProperty("count", 1);
        var roof = new BlockPos(16, 11, 12);
        var floor = roof.down(4);
        c.setBlockState(roof, Blocks.DEEPSLATE_DIAMOND_ORE);
        c.setBlockState(roof.up(), Blocks.DEEPSLATE);
        c.setBlockState(floor, Blocks.DEEPSLATE_DIAMOND_ORE);
        var shift = MineFixture.decode(her.body, her.abs(4, 10, 12), args);
        c.waitAndRun(5, () -> her.run(shift, t -> {
            t.expect(c.getBlockState(roof).isAir() && t.count(Items.DIAMOND) == 1, "missed a visible diamond overhead");
            t.expect(c.getBlockState(floor).isOf(Blocks.DEEPSLATE_DIAMOND_ORE), "undermined the return stair");
            t.expect(!t.outcome.failed() && t.outcome.facts().get("returned").getAsBoolean(), "did not return with the ore");
        }));
    }

    @GameTest(structure = "deskpet-gametest:arena", maxTicks = 55000, skyAccess = true, environment = "deskpet-gametest:deep_shifts")
    public void digsFromTheIronLandingAcrossShifts(TestContext c) {
        int top = 64 - c.getAbsolutePos(BlockPos.ORIGIN).getY();
        for (int x = 1; x <= 15; x++) for (int z = 4; z <= 8; z++)
            c.setBlockState(new BlockPos(x, top - 1, z), Blocks.STONE);
        for (int x = 11; x <= 23; x++) for (int z = 3; z <= 17; z++) for (int y = top - 124; y < top; y++)
            c.setBlockState(new BlockPos(x, y, z), Blocks.DEEPSLATE);
        var trail = new JsonArray();
        var p = new BlockPos(14, top, 6);
        Direction heading = Direction.EAST;
        for (int i = 0; i <= 48; i++) {
            trail.add(Things.pos(c.getAbsolutePos(p)));
            for (int h = 0; h < 3; h++) c.setBlockState(p.up(h), Blocks.AIR);
            if (i > 0 && i % 8 == 0) heading = heading.rotateYClockwise();
            p = p.offset(heading).down();
        }
        var ore = new BlockPos(15, top - 122, 12);
        for (int x = 0; x < 3; x++) c.setBlockState(ore.east(x), Blocks.DEEPSLATE_DIAMOND_ORE);
        c.setBlockState(new BlockPos(3, top, 5), Blocks.CRAFTING_TABLE);
        var her = TestBody.spawn(c, new BlockPos(2, top, 6))
            .give(new ItemStack(Items.IRON_PICKAXE)).give(new ItemStack(Items.WATER_BUCKET))
            .give(new ItemStack(Items.STONE_PICKAXE)).give(new ItemStack(Items.STONE_PICKAXE))
            .give(new ItemStack(Items.TORCH, 32)).give(new ItemStack(Items.BREAD, 12)).give(new ItemStack(Items.STICK, 2));
        her.body.equipStack(EquipmentSlot.CHEST, new ItemStack(Items.IRON_CHESTPLATE));
        her.body.equipStack(EquipmentSlot.OFFHAND, new ItemStack(Items.SHIELD));
        var home = her.abs(2, top, 6);
        var shifts = new Shifts(home, trail);
        var route = TestBody.inOrder(shifts, new Craft("minecraft:diamond_pickaxe", 1));
        c.waitAndRun(5, () -> her.run(route, t -> {
            boolean seam = shifts.trail.contains(Things.pos(c.getAbsolutePos(ore.west()))) && c.getBlockState(ore).isAir();
            // The column towers over the arena, where a later batch may be placed: a garden there finds no sky.
            for (int x = 1; x <= 23; x++) for (int z = 3; z <= 17; z++) for (int y = Math.max(10, top - 124); y <= top + 2; y++)
                c.setBlockState(new BlockPos(x, y, z), Blocks.AIR);
            t.expect(!t.outcome.failed() && shifts.completed >= 3, "failed to extend the same staircase over several trips");
            t.expect(t.count(Items.DIAMOND_PICKAXE) == 1 && t.body.getBlockPos().isWithinDistance(home, 6),
                "no crafted diamond pick at home");
            t.expect(seam, "missed the seam at -58");
        }));
    }

    /** Drive the next shift only from the last completed report. No teleport, gear refill or path replacement. */
    private static final class Shifts implements Skill {
        private final BlockPos home;
        private JsonArray trail;
        private int completed;
        private Skill active;
        private long morning;

        Shifts(BlockPos home, JsonArray trail) {
            this.home = home;
            this.trail = trail;
        }

        @Override public String name() { return "shifts"; }

        @Override public Outcome start(HerBody body) {
            var args = new JsonObject();
            args.addProperty("deep", true);
            args.addProperty("keepIron", true);
            args.addProperty("count", 3 - body.hands.count(Items.DIAMOND));
            args.add("trail", trail.deepCopy());
            active = MineFixture.decode(body, home, args);
            return active.start(body);
        }

        @Override public Outcome tick(HerBody body) {
            if (active == null) return body.getWorld().getTimeOfDay() < morning ? Outcome.RUNNING : start(body);
            var result = active.tick(body);
            if (result.running()) return result;
            active.stop(body);
            if (result.failed()) return result;
            if (active instanceof Eat) return nextShift(body);
            var facts = result.facts();
            var next = facts.getAsJsonArray("trail");
            if (!facts.get("returned").getAsBoolean() || !body.getBlockPos().isWithinDistance(home, 6))
                return Outcome.fail("target", "lost_return", facts);
            if (next.size() <= trail.size() || next.size() - trail.size() > 32 || next.size() > 160)
                return Outcome.fail("target", "no_new_steps", facts);
            for (int i = 0; i < trail.size(); i++) if (!next.get(i).equals(trail.get(i)))
                return Outcome.fail("target", "rewrote_walked_steps", facts);
            trail = next.deepCopy();
            completed++;
            if (body.hands.count(Items.DIAMOND) == 3) return result;
            if (completed >= 5) return Outcome.fail("target", "missed_vein", facts);
            active = new Eat();
            var meal = active.start(body);
            return meal.running() || meal.failed() ? meal : nextShift(body);
        }

        private Outcome nextShift(HerBody body) {
            if (completed % 2 != 0) return start(body);
            active = null;
            morning = (Math.floorDiv(body.getWorld().getTimeOfDay(), 24000L) + 1) * 24000L + 1000;
            return Outcome.RUNNING;
        }
    }
}
