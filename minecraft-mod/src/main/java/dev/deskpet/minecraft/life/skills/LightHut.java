package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import net.minecraft.block.Blocks;
import net.minecraft.item.Items;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.GameMode;
import net.minecraft.world.LightType;
import net.minecraft.world.World;

/** Light the workbench wall of her first hut from inside. Never walk to
 * another building or replace anything to make room for a light. */
public final class LightHut implements Skill {
    private final BlockPos site;
    private final Direction facing;
    private HomeDesign hut;
    private BlockPos lamp;
    private int placed;
    private int ticks;

    public LightHut(BlockPos site, Direction facing) {
        this.site = site.toImmutable();
        this.facing = facing;
    }

    @Override public String name() { return "light_hut"; }

    private boolean allowed(HerBody body) {
        var world = body.getWorld();
        return body.isAlive() && !body.isSleeping() && !body.isTouchingWater()
            && body.interactionManager.getGameMode() == GameMode.SURVIVAL && world.getRegistryKey().equals(World.OVERWORLD)
            && hut.at(2, 1, 2).isWithinDistance(body.getBlockPos(), 2) && Things.threats(body, 12).isEmpty()
            && Renovate.enclosed(world, hut, facing);
    }

    @Override public Outcome start(HerBody body) {
        if (facing == null || !facing.getAxis().isHorizontal()) return Outcome.fail("target", "invalid_hut");
        hut = new HomeDesign(site, facing, "gable", "", 0);
        if (!allowed(body)) return Outcome.fail("target", "unsafe_hut");
        var world = body.getWorld();
        var outside = PlanService.gatheringArea(body);
        for (int z = 1; z <= 3; z++) {
            var pos = hut.at(3, 2, z);
            if (world.getBlockState(pos).isOf(Blocks.WALL_TORCH)) {
                lamp = pos;
                return tick(body);
            }
        }
        int before = body.hands.count(Items.TORCH);
        if (before < 1) return Outcome.material("minecraft:torch", 1, 0);
        Direction face = facing.rotateYCounterclockwise();
        for (int z : new int[] {2, 1, 3}) {
            var wall = hut.at(4, 2, z);
            var cell = hut.at(3, 2, z);
            if (!world.isAir(cell) || !world.getWorldBorder().contains(cell) || !world.canEntityModifyAt(body, cell)
                || !outside.test(cell) || !outside.test(wall) || !body.hands.withinReach(wall)
                || body.hands.visible(wall, face) == null) continue;
            if (!body.hands.useItemOn(wall, face, stack -> stack.isOf(Items.TORCH))
                || body.hands.count(Items.TORCH) != before - 1 || !world.getBlockState(cell).isOf(Blocks.WALL_TORCH))
                return Outcome.fail("target", "lamp_not_placed");
            lamp = cell;
            placed = 1;
            return Outcome.RUNNING;
        }
        return Outcome.fail("target", "no_lamp_space");
    }

    @Override public Outcome tick(HerBody body) {
        var world = body.getWorld();
        if (!allowed(body) || !world.getBlockState(lamp).isOf(Blocks.WALL_TORCH))
            return Outcome.fail("interrupted", "lamp_unverified");
        // Allow the light engine to propagate. Skylight is not evidence of a lit room.
        int minimum = 15, checked = 0;
        for (int x = 1; x <= 3; x++) for (int z = 1; z <= 3; z++) {
            var cell = hut.at(x, 1, z);
            if (world.getBlockState(cell).isSolidBlock(world, cell)) continue;
            minimum = Math.min(minimum, world.getLightLevel(LightType.BLOCK, cell));
            checked++;
        }
        // On a busy server a rebuild can leave the old light section at zero
        // for several seconds. Re-read the same lamp, never place a second one.
        if (minimum == 0 || checked == 0) return ++ticks < 160 ? Outcome.RUNNING : Outcome.fail("target", "room_still_dark");
        var facts = new JsonObject();
        facts.add("site", Things.pos(site));
        facts.addProperty("placed", placed);
        facts.addProperty("minBlockLight", minimum);
        facts.addProperty("checked", checked);
        facts.add("houseBlocks", HomeScan.interior(world, site, facing));
        return Outcome.ok(placed == 1, facts);
    }
}
