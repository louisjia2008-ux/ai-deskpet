package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.List;
import net.minecraft.block.Block;
import net.minecraft.block.Blocks;
import net.minecraft.block.HopperBlock;
import net.minecraft.item.Items;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.World;

/** Two inlet hoppers, a furnace and an outlet over a chest. The two south steps give real reach to the top. */
public final class AutoSmelter implements Skill {
    private record Placement(BlockPos feet, BlockPos target, Block block, Direction face) {
        boolean matches(ServerWorld world) {
            var state = world.getBlockState(target);
            return state.isOf(block) && (block != Blocks.HOPPER ||
                (state.get(HopperBlock.FACING) == face.getOpposite() && state.get(HopperBlock.ENABLED)));
        }
    }

    private final BlockPos base;
    private final List<Placement> plan;
    private int index, wait;
    private boolean walking;

    public AutoSmelter(BlockPos chest) {
        base = chest.toImmutable();
        var low = base.south(2);
        var high = base.south();
        plan = List.of(
            new Placement(base.west(), base, Blocks.CHEST, Direction.UP),
            new Placement(base.west(), base.up(), Blocks.HOPPER, Direction.UP),
            new Placement(low.west(), low, Blocks.COBBLESTONE, Direction.UP),
            new Placement(high.west(), high, Blocks.COBBLESTONE, Direction.UP),
            new Placement(high.west(), high.up(), Blocks.COBBLESTONE, Direction.UP),
            new Placement(low.up(), base.up(2), Blocks.FURNACE, Direction.UP),
            new Placement(high.up(2), base.up(3), Blocks.HOPPER, Direction.UP),
            new Placement(base.east(2), base.east().up(2), Blocks.HOPPER, Direction.EAST));
    }

    @Override public String name() { return "auto_smelter"; }

    @Override public Outcome start(HerBody body) {
        var world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD || !base.isWithinDistance(body.getBlockPos(), 32))
            return Outcome.fail("target", "station_out_of_range");
        for (var pos : BlockPos.iterate(base.add(-1,-1,-1), base.add(2,4,3))) {
            if (world.isOutOfHeightLimit(pos) || !world.getWorldBorder().contains(pos) ||
                !world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4))
                return Outcome.fail("target", "station_out_of_range");
            var state = world.getBlockState(pos);
            if (OwnerBlocks.isKept(pos) || state.hasBlockEntity() || state.emitsRedstonePower() || world.isReceivingRedstonePower(pos))
                return Outcome.fail("target", "station_near_building");
            if (pos.getY() == base.getY() - 1) {
                if (!state.isSideSolidFullSquare(world, pos, Direction.UP)) return Outcome.fail("target", "station_ground");
            } else if (!state.isAir()) return Outcome.fail("target", "station_occupied");
        }
        if (body.hands.count(Items.HOPPER) < 3 || body.hands.count(Items.FURNACE) < 1 ||
            body.hands.count(Items.CHEST) < 1 || body.hands.count(Items.COBBLESTONE) < 3)
            return Outcome.fail("material", "smelter_parts");
        return Outcome.RUNNING;
    }

    @Override public Outcome tick(HerBody body) {
        var world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD || !base.isWithinDistance(body.getBlockPos(), 36))
            return Outcome.fail("target", "station_out_of_range");
        if (walking) {
            var move = body.navigator.tick();
            if (move.running() || move.failed()) return move;
            walking = false;
            wait = 3;
        }
        if (wait-- > 0) return Outcome.RUNNING;
        for (int i = 0; i < index; i++) {
            var step = plan.get(i);
            if (!step.matches(world) || OwnerBlocks.isKept(step.target())) return Outcome.fail("target", "station_changed");
        }
        if (index == plan.size()) {
            var facts = new JsonObject();
            facts.add("chest", Things.pos(base));
            facts.add("input", Things.pos(base.up(3)));
            facts.add("fuel", Things.pos(base.east().up(2)));
            return Outcome.ok(true, facts);
        }
        var next = plan.get(index);
        if (!body.getBlockPos().equals(next.feet())) {
            var move = body.navigator.start(next.feet(), 0);
            if (move.failed()) return move;
            walking = move.running();
            if (walking) return Outcome.RUNNING;
        }
        var cell = next.target();
        var support = cell.offset(next.face().getOpposite());
        if (OwnerBlocks.isKept(cell) || OwnerBlocks.isKept(support) || !world.isAir(cell)
            || world.isReceivingRedstonePower(cell)) return Outcome.fail("target", "station_changed");
        if (!body.hands.useItemOn(support, next.face(), stack -> stack.isOf(next.block().asItem())) || !next.matches(world))
            return Outcome.fail("target", "station_place").withFact("phase", index);
        index++;
        wait = 4;
        return Outcome.RUNNING;
    }
}
