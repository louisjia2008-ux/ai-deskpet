package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import net.minecraft.block.Block;
import net.minecraft.block.Blocks;
import net.minecraft.block.HopperBlock;
import net.minecraft.block.LeverBlock;
import net.minecraft.item.Item;
import net.minecraft.item.Items;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.World;

/** A downward hopper over a chest. A lever on the adjacent support locks it for maintenance. */
public final class CollectionStation implements Skill {
    private final BlockPos chest;
    private final BlockPos[] cells;
    private static final Block[] BLOCKS = {Blocks.CHEST, Blocks.COBBLESTONE, Blocks.HOPPER, Blocks.LEVER};
    private static final Item[] ITEMS = {Items.CHEST, Items.COBBLESTONE, Items.HOPPER, Items.LEVER};
    private int phase, wait;

    public CollectionStation(BlockPos base) {
        chest = base.toImmutable();
        cells = new BlockPos[]{chest, chest.east(), chest.up(), chest.east().up()};
    }

    @Override public String name() { return "collection_station"; }

    private boolean ready(ServerWorld world, int index) {
        var state = world.getBlockState(cells[index]);
        return state.isOf(BLOCKS[index]) && (index != 2 || state.get(HopperBlock.FACING) == Direction.DOWN);
    }

    private boolean clear(ServerWorld world, int index) {
        var cell = cells[index];
        return !OwnerBlocks.isKept(cell) && world.getBlockState(cell).isAir();
    }

    @Override public Outcome start(HerBody body) {
        var world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD || !chest.isWithinDistance(body.getBlockPos(), 32)) return Outcome.fail("target", "station_out_of_range");
        for (var pos : BlockPos.iterate(chest.add(-1,-1,-1), chest.add(2,2,1))) {
            if (world.isOutOfHeightLimit(pos) || !world.getWorldBorder().contains(pos) ||
                !world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4)) return Outcome.fail("target", "station_out_of_range");
            var s = world.getBlockState(pos);
            if (OwnerBlocks.isKept(pos) || s.emitsRedstonePower() || s.hasBlockEntity()) return Outcome.fail("target", "station_near_building");
        }
        for (int i = 0; i < 4; i++) {
            int j = i;
            if (!clear(world, i) || !world.getBlockState(cells[i].up()).isAir()) return Outcome.fail("target", "station_occupied");
            if (body.hands.count(s -> s.isOf(ITEMS[j])) < 1) return Outcome.material(Things.id(BLOCKS[i]),1,0);
        }
        for (int i = 0; i < 2; i++) if (!world.getBlockState(cells[i].down()).isSideSolidFullSquare(world, cells[i].down(), Direction.UP))
            return Outcome.fail("target", "station_ground");
        for (Direction side : new Direction[]{Direction.SOUTH, Direction.NORTH}) {
            BlockPos stand = chest.offset(side);
            if (!Navigator.canStand(world, stand)) continue;
            Outcome walk = body.navigator.start(stand, 0);
            if (!walk.failed()) return Outcome.RUNNING;
        }
        return Outcome.fail("target", "station_unreachable");
    }

    @Override public Outcome tick(HerBody body) {
        var world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD) return Outcome.fail("target", "station_out_of_range");
        if (body.navigator.active()) {
            var step = body.navigator.tick();
            if (step.running() || step.failed()) return step;
            wait = 3;
        }
        if (wait-- > 0) return Outcome.RUNNING;
        for (int i = 0; i < Math.min(phase,4); i++) if (!ready(world, i) || OwnerBlocks.isKept(cells[i]))
            return Outcome.fail("target", "station_changed");
        wait = 4;
        if (phase < 4) {
            var cell = cells[phase];
            Item item = ITEMS[phase];
            // Click the upper face explicitly so the hopper always feeds the chest directly below.
            if (!clear(world, phase) || !body.hands.useItemOn(cell.down(), Direction.UP, stack -> stack.isOf(item)) || !ready(world, phase))
                return Outcome.fail("target", "station_place").withFact("phase", phase);
            phase++;
            return Outcome.RUNNING;
        }
        var hopper = world.getBlockState(cells[2]);
        var lever = world.getBlockState(cells[3]);
        if (lever.get(LeverBlock.POWERED) != (phase == 5) || hopper.get(HopperBlock.ENABLED) == (phase == 5))
            return Outcome.fail("target", "station_power");
        if (phase < 6) {
            if (!body.hands.use(cells[3])) return Outcome.fail("target", "station_switch");
            phase++;
            return Outcome.RUNNING;
        }
        var facts = new JsonObject();
        facts.add("chest", Things.pos(chest));
        facts.addProperty("tested", true);
        return Outcome.ok(true, facts);
    }
}
