package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.OwnerBlocks;
import net.minecraft.block.DoorBlock;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.entity.player.PlayerEntity;
import net.minecraft.util.math.Box;

/** Stay put for a while, glancing at whoever is near: waiting out the rain or keeping someone company. */
public final class Rest implements Skill {
    private final int duration;
    private final BlockPos door;
    private int ticks;

    public Rest(int duration) {
        this(duration, null);
    }

    public Rest(int duration, BlockPos door) {
        this.door = door;
        this.duration = Math.max(1, Math.min(20 * 60 * 10, duration));
    }

    @Override public String name() { return "rest"; }

    @Override
    public Outcome start(HerBody body) {
        body.stopMovement();
        shutDoor(body, door);
        return Outcome.RUNNING;
    }

    // An interrupted walk, or somebody passing through, can leave an already-open door untracked.
    static void shutDoor(HerBody body, BlockPos door) {
        if (door == null || !OwnerBlocks.inHome(door) || !OwnerBlocks.inHome(body.getBlockPos())) return;
        shut(body, door);
        var world = body.getWorld();
        var front = world.getBlockState(door);
        if (!front.isIn(BlockTags.WOODEN_DOORS)) return;
        var axis = front.get(DoorBlock.FACING);
        for (int sign : new int[]{-1, 1}) {
            BlockPos rear = door.offset(axis, sign * 4);
            if (OwnerBlocks.inHome(rear) && door.offset(axis, sign * 2).isWithinDistance(body.getBlockPos(), 1.5)
                && RearExit.doorway(world, rear, axis)) shut(body, rear);
        }
    }

    private static void shut(HerBody body, BlockPos door) {
        if (!door.isWithinDistance(body.getBlockPos(), 4) || OwnerBlocks.isOwners(door) || OwnerBlocks.isOwners(door.up())) return;
        var world = body.getWorld();
        var state = world.getBlockState(door);
        if (!state.isIn(BlockTags.WOODEN_DOORS) || !state.get(DoorBlock.OPEN) || state.get(DoorBlock.POWERED)) return;
        if (!world.getOtherEntities(null, new Box(door).stretch(0, 1, 0), e -> e instanceof PlayerEntity).isEmpty()) return;
        // Either half swings the same door. A chest or a step can hide
        // the handle on the lower half from inside the room.
        if (!body.hands.use(door) && world.getBlockState(door).get(DoorBlock.OPEN)
                && world.getBlockState(door.up()).isOf(state.getBlock())) body.hands.use(door.up());
    }

    @Override
    public Outcome tick(HerBody body) {
        if (++ticks >= duration) return Outcome.ok(false);
        if (ticks % 20 == 0) {
            shutDoor(body, door);
            var near = body.getWorld().getEntitiesByClass(PlayerEntity.class, new Box(body.getBlockPos()).expand(8), player -> player != body);
            if (!near.isEmpty()) body.hands.aimAt(near.get(0).getEyePos());
        }
        return Outcome.RUNNING;
    }
}
