package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.Comparator;
import java.util.HashMap;
import java.util.PriorityQueue;
import net.minecraft.block.DoorBlock;
import net.minecraft.block.Blocks;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.World;

/** Find a short, level footpath to a known front door after ordinary navigation
 * failed. Walk to the outside of the obstruction first. No tunnelling, logging,
 * bridging or changes to the house itself. */
public final class ReopenPath implements Skill {
    private static final int LIMIT = 6;
    private record Path(BlockPos feet, Path previous, int leaves, int length) {
        int cost() { return leaves * 128 + length; }
    }

    private final BlockPos door;
    private final Direction front;
    private final BlockPos inside;
    private Path path;
    private BlockPos cutting;
    private int cleared;
    private int ticks;

    public ReopenPath(BlockPos door, Direction front) {
        this.door = door.toImmutable();
        this.front = front;
        this.inside = front == null ? door : door.offset(front, -2);
    }

    @Override public String name() { return "reopen_path"; }

    private boolean verified(HerBody body) {
        var world = body.getWorld();
        if (front == null || !front.getAxis().isHorizontal() || !world.getRegistryKey().equals(World.OVERWORLD)
            || body.interactionManager.getGameMode() != net.minecraft.world.GameMode.SURVIVAL
            || !door.isWithinDistance(body.getBlockPos(), 80)
            || !world.getChunkManager().isChunkLoaded(door.getX() >> 4, door.getZ() >> 4)
            || !OwnerBlocks.coversHome(door.down(2).offset(front, 2).offset(front.rotateYClockwise(), 2),
                door.up(2).offset(front, -4).offset(front.rotateYCounterclockwise(), 2))) return false;
        var lower = world.getBlockState(door);
        var upper = world.getBlockState(door.up());
        return lower.isIn(BlockTags.WOODEN_DOORS) && upper.isOf(lower.getBlock())
            && lower.get(DoorBlock.HALF) == DoubleBlockHalf.LOWER && upper.get(DoorBlock.HALF) == DoubleBlockHalf.UPPER
            && lower.get(DoorBlock.FACING).getAxis() == front.getAxis() && !OwnerBlocks.isOwners(door)
            && Navigator.canStand(world, inside);
    }

    private boolean leaf(HerBody body, BlockPos pos) {
        var world = body.getWorld();
        return !OwnerBlocks.inHome(pos) && world.getWorldBorder().contains(pos) && world.canEntityModifyAt(body, pos)
            && BuildHut.canPrune(body, pos);
    }

    /** Use only two-cell-high passages over solid ground. Prefer fewer leaves
     * over fewer steps. The radius excludes the rest of the forest. */
    private int obstacles(HerBody body, BlockPos cell) {
        var offset = cell.subtract(door);
        int forward = offset.getX() * front.getOffsetX() + offset.getZ() * front.getOffsetZ();
        int across = offset.getZ() * front.getOffsetX() - offset.getX() * front.getOffsetZ();
        var world = body.getWorld();
        if (forward <= 0 || forward > 8 || Math.abs(across) > 5
            || !world.getChunkManager().isChunkLoaded(cell.getX() >> 4, cell.getZ() >> 4)
            || !world.getWorldBorder().contains(cell) || !world.getBlockState(cell.down()).isFullCube(world, cell.down())
            || !world.getFluidState(cell.down()).isEmpty()) return -1;
        if (Navigator.canStand(world, cell) && world.getFluidState(cell).isEmpty()) return 0;
        int leaves = 0;
        for (var pos : new BlockPos[]{cell, cell.up()}) {
            if (leaf(body, pos)) leaves++;
            else {
                var state = world.getBlockState(pos);
                if (!state.isAir() && !state.isOf(Blocks.LEAF_LITTER) && !state.isOf(Blocks.SHORT_GRASS)
                    && !state.isOf(Blocks.FERN)) return -1;
            }
        }
        return leaves == 0 ? -1 : leaves;
    }

    @Override public Outcome start(HerBody body) {
        if (!verified(body)) return Outcome.fail("target", "unverified_entry");
        var best = new HashMap<BlockPos, Path>();
        var pending = new PriorityQueue<Path>(Comparator.comparingInt(Path::cost));
        pending.add(new Path(door, null, 0, 0));
        while (!pending.isEmpty()) {
            var step = pending.poll();
            if (best.putIfAbsent(step.feet(), step) != null) continue;
            for (Direction side : Direction.Type.HORIZONTAL) {
                if (step.previous() == null && side != front) continue;
                var at = step.feet().offset(side);
                if (best.containsKey(at)) continue;
                int n = obstacles(body, at);
                if (n >= 0 && step.leaves() + n <= LIMIT)
                    pending.add(new Path(at, step, step.leaves() + n, step.length() + 1));
            }
        }
        if (best.values().stream().noneMatch(p -> p.leaves() > 0)) return Outcome.fail("target", "no_leaf_barrier");
        var world = body.getWorld();
        Navigator.nearestLand(world, body.navigator.feet(), 12000, at -> {
            Path candidate = best.get(at);
            if (candidate != null && (path == null || path.cost() > candidate.cost())) path = candidate;
            return path != null && path.leaves() == 0;
        });
        if (path == null) return Outcome.fail("target", "approach_unreachable");
        if (path.leaves() == 0) path = null;
        return advance(body);
    }

    private Outcome advance(HerBody body) {
        while (path != null && path.feet().equals(body.navigator.feet())) path = path.previous();
        var next = path == null ? inside : path.feet();
        if (path == null && inside.equals(body.navigator.feet())) {
            var facts = new JsonObject();
            facts.addProperty("leaves", cleared);
            facts.add("at", Things.pos(inside));
            return Outcome.ok(true, facts);
        }
        if (!Navigator.canStand(body.getWorld(), next)) {
            if (cleared >= LIMIT || obstacles(body, next) <= 0 || !next.isWithinDistance(body.getBlockPos(), 2))
                return Outcome.fail("target", "approach_changed");
            for (var pos : new BlockPos[]{next.up(), next}) {
                if (leaf(body, pos) && body.hands.visible(pos, null) != null && body.hands.startDig(pos)) {
                    cutting = pos;
                    return Outcome.RUNNING;
                }
            }
            return Outcome.fail("target", "approach_hidden");
        }
        var walk = body.navigator.start(next, 0);
        return walk.failed() ? walk : Outcome.RUNNING;
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 1100 || !verified(body)) return Outcome.fail("target", "approach_changed");
        if (cutting != null) {
            if (!body.getWorld().getBlockState(cutting).isAir() && !leaf(body, cutting))
                return Outcome.fail("target", "approach_changed");
            var dig = body.hands.tickDig();
            if (dig.running() || dig.failed()) return dig;
            if (!body.getWorld().getBlockState(cutting).isAir()) return Outcome.fail("target", "approach_changed");
            cleared++;
            cutting = null;
        }
        if (body.navigator.active()) {
            var walk = body.navigator.tick();
            if (walk.running() || walk.failed()) return walk;
        }
        return advance(body);
    }
}
