package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.god.GodWorldService;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import net.minecraft.block.DoorBlock;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.entity.mob.PillagerEntity;
import net.minecraft.entity.mob.SkeletonEntity;
import net.minecraft.entity.mob.ZombieEntity;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.world.GameMode;
import net.minecraft.world.World;

/** An escape from a prolonged blockade. The front door stays shut. Only the
 * central pair of planks in her registered hut may be replaced with a door. */
public final class RearExit implements Skill {
    private final BlockPos front, rear, watchAt;
    private final Direction facing;
    private final boolean install;
    private BlockPos destination;
    private boolean working, walking, installed;
    private int ticks;

    public RearExit(BlockPos front, Direction facing, boolean install) {
        this(front, facing, install, null);
    }

    public RearExit(BlockPos front, Direction facing, boolean install, BlockPos watchAt) {
        this.front = front.toImmutable();
        this.watchAt = watchAt == null ? null : watchAt.toImmutable();
        this.facing = facing;
        this.install = install;
        this.rear = facing == null ? front : front.offset(facing, -4);
    }

    @Override public String name() { return "rear_exit"; }

    static boolean doorway(ServerWorld world, BlockPos base, Direction facing) {
        var lower = world.getBlockState(base);
        var upper = world.getBlockState(base.up());
        return lower.isIn(BlockTags.WOODEN_DOORS) && upper.isOf(lower.getBlock())
            && lower.get(DoorBlock.HALF) == DoubleBlockHalf.LOWER && upper.get(DoorBlock.HALF) == DoubleBlockHalf.UPPER
            && lower.get(DoorBlock.FACING).getAxis() == facing.getAxis()
            && lower.get(DoorBlock.FACING) == upper.get(DoorBlock.FACING)
            && !OwnerBlocks.isOwners(base) && !OwnerBlocks.isOwners(base.up());
    }

    private boolean closed(ServerWorld world, BlockPos door) {
        return doorway(world, door, facing) && !world.getBlockState(door).get(DoorBlock.OPEN)
            && !world.getBlockState(door).get(DoorBlock.POWERED);
    }

    /** Check the actual barrier from the hut centre on this tick. A mob
     * hidden by some other block, or merely in the doorway, does not count. */
    public static boolean separated(HerBody body, net.minecraft.entity.Entity threat) {
        if (!(threat instanceof SkeletonEntity mob) || Things.targeting(mob, body) || mob.canSee(body)) return false;
        var world = body.getWorld();
        var feet = body.getBlockPos();
        var base = mob.getBlockPos();
        if (!world.getRegistryKey().equals(World.OVERWORLD) || !OwnerBlocks.inHome(feet)
            || !OwnerBlocks.inHome(base) || feet.getY() != base.getY() || feet.getSquaredDistance(base) != 4) return false;
        var axis = feet.getX() == base.getX() ? Direction.NORTH : Direction.EAST;
        if (!doorway(world, base, axis)) return false;
        for (var pos : new BlockPos[]{base, base.up()}) {
            var state = world.getBlockState(pos);
            if (state.get(DoorBlock.OPEN) || state.get(DoorBlock.POWERED)) return false;
        }
        var hit = world.raycast(new net.minecraft.world.RaycastContext(body.getEyePos(), mob.getEyePos(),
            net.minecraft.world.RaycastContext.ShapeType.COLLIDER, net.minecraft.world.RaycastContext.FluidHandling.NONE, body));
        return hit.getType() == net.minecraft.util.hit.HitResult.Type.BLOCK && hit.getBlockPos().equals(base.up());
    }

    private boolean occupiedFront(HerBody body) {
        var world = body.getWorld();
        var threats = Things.threats(body, 16);
        if (threats.isEmpty() || !(threats.getFirst() instanceof net.minecraft.entity.mob.MobEntity guard)
            || guard.canSee(body)) return false;
        if (watchAt != null) {
            // A stale or moved mob cannot grant permission to alter the wall.
            int forward = (watchAt.getX() - front.getX()) * facing.getOffsetX()
                + (watchAt.getZ() - front.getZ()) * facing.getOffsetZ();
            return threats.size() == 1 && Things.isCreeper(guard) && !Things.targeting(guard, body)
                && watchAt.equals(guard.getBlockPos()) && guard.squaredDistanceTo(body) >= 14 * 14
                && Math.abs(watchAt.getY() - front.getY()) <= 2 && watchAt.getSquaredDistance(front) >= 12 * 12
                && forward >= 8 && watchAt.getSquaredDistance(rear) >= 16 * 16;
        }
        if (!guard.getBlockPos().equals(front)) return false;
        if (guard instanceof PillagerEntity) return threats.size() == 1;
        if (!(guard instanceof SkeletonEntity) || Things.targeting(guard, body)) return false;
        // An occupied front is never an invitation to open it. Other mobs must
        // be in a distant cave screened from both the room and the rear sill.
        for (var other : threats) {
            if (other == guard) continue;
            if (!(other instanceof net.minecraft.entity.mob.MobEntity mob) || mob.canSee(body)
                || Things.targeting(mob, body) || mob.squaredDistanceTo(body) < 144
                || front.getY() - mob.getBlockY() < 8
                || !(mob instanceof ZombieEntity || mob instanceof SkeletonEntity
                    || Things.isCreeper(mob) && mob.isOnGround() && Things.enclosedPit(world, mob.getBlockPos()))
                || !Things.terrainScreen(world, mob.getEyePos(), body.getBlockPos())
                || !Things.terrainScreen(world, mob.getEyePos(), rear)) return false;
        }
        return true;
    }

    private boolean canWork(HerBody body) {
        var world = body.getWorld();
        if (facing == null || !facing.getAxis().isHorizontal() || !world.getRegistryKey().equals(World.OVERWORLD)
            || body.interactionManager.getGameMode() != GameMode.SURVIVAL || GodWorldService.owner(world.getServer()) != null
            || !body.isOnGround() || body.isTouchingWater() || body.getHealth() < 16 || body.getHungerManager().getFoodLevel() < 14
            || !world.isDay() || world.isRaining() || world.isThundering() || !front.offset(facing, -2).isWithinDistance(body.getBlockPos(), 1.5)
            || !OwnerBlocks.coversHome(front.down(2).offset(facing, 2).offset(facing.rotateYClockwise(), 2),
                rear.up(2).offset(facing.rotateYCounterclockwise(), 2))
            || !closed(world, front) || OwnerBlocks.nearPlacement(rear) || OwnerBlocks.nearPlacement(rear.up())) return false;
        var outside = PlanService.gatheringArea(body);
        for (var pos : new BlockPos[]{rear, rear.up()}) {
            if (!outside.test(pos) || !world.getWorldBorder().contains(pos) || !world.canEntityModifyAt(body, pos)
                || !world.getFluidState(pos).isEmpty() || world.getBlockState(pos).hasBlockEntity() || Things.couldFlood(world, pos))
                return false;
        }
        if (!occupiedFront(body)) return false;
        if (!world.getBlockState(rear.down()).isFullCube(world, rear.down()) || !world.getBlockState(rear.up(2)).isFullCube(world, rear.up(2))
            || !world.getOtherEntities(body, new Box(rear).stretch(0, 1, 0), e -> e instanceof net.minecraft.entity.LivingEntity).isEmpty())
            return false;
        // Check each step in both directions, before making even a single hole.
        // Keep the entire exit lane clear of water, drops and other creatures.
        BlockPos last = rear;
        int dx = -facing.getOffsetX(), dz = -facing.getOffsetZ();
        for (int i = 1; i <= 8; i++) {
            BlockPos next = i == 1 ? rear.offset(facing, -1) : Navigator.step(world, last, dx, dz);
            if (next == null || !Navigator.loaded(world, next) || !Navigator.canStand(world, next)
                || watchAt != null && next.getSquaredDistance(watchAt) < 16 * 16
                || !world.getFluidState(next).isEmpty() || !world.getFluidState(next.down()).isEmpty()
                || Math.abs(next.getY() - rear.getY()) > 2 || !outside.test(next)
                || i > 1 && !last.equals(Navigator.step(world, next, -dx, -dz))
                || OwnerBlocks.nearPlacement(next) || !world.getOtherEntities(body, new Box(next).stretch(0, 1, 0).expand(1),
                    e -> e instanceof net.minecraft.entity.LivingEntity).isEmpty()) return false;
            last = next;
        }
        destination = last;
        return true;
    }

    private boolean supplies(HerBody body) {
        return body.hands.count(s -> s.isIn(ItemTags.WOODEN_DOORS)) > 0 && body.hands.count(BuildHut.BUILDING) >= 2;
    }

    @Override public Outcome start(HerBody body) {
        if (!canWork(body)) return Outcome.fail("environment", "unsafe_rear_exit");
        var world = body.getWorld();
        if (closed(world, rear)) return walk(body);
        if (!install || !world.getBlockState(rear).isIn(BlockTags.PLANKS)
            || !world.getBlockState(rear.up()).isIn(BlockTags.PLANKS) || !supplies(body))
            return Outcome.fail("target", "rear_wall_changed");
        working = true;
        return body.hands.startDig(rear.up(), true) ? Outcome.RUNNING : Outcome.fail("target", "rear_wall_unreachable");
    }

    private Outcome walk(HerBody body) {
        if (watchAt != null) body.navigator.rememberBlockade(watchAt);
        walking = true;
        Outcome step = body.navigator.start(destination, 0);
        return step.running() ? step : finish(body, step);
    }

    private Outcome finish(HerBody body, Outcome step) {
        var world = body.getWorld();
        var facts = new JsonObject();
        facts.add("site", Things.pos(front.down()));
        facts.add("houseBlocks", HomeScan.interior(world, front.down(), facing));
        facts.addProperty("installed", installed);
        if (step.failed() || !closed(world, rear) || !closed(world, front) || !body.navigator.feet().equals(destination))
            return Outcome.fail("target", "rear_path_changed", facts);
        facts.add("at", Things.pos(destination));
        return Outcome.ok(true, facts);
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 280) return Outcome.fail("target", "rear_exit_timeout");
        if (walking) {
            if (ticks % 4 == 0 && Things.threats(body, 16).stream().anyMatch(t ->
                t instanceof net.minecraft.entity.LivingEntity living && living.canSee(body)))
                return Outcome.fail("interrupted", "danger");
            Outcome step = body.navigator.tick();
            return step.running() ? step : finish(body, step);
        }
        if (!canWork(body) || !supplies(body)) return Outcome.fail("environment", "unsafe_rear_exit");
        Outcome step = body.hands.tickDig();
        if (step.running() || step.failed()) return step;
        var world = body.getWorld();
        if (!world.getBlockState(rear.up()).isAir()) return Outcome.fail("target", "rear_wall_changed");
        if (!world.getBlockState(rear).isAir()) {
            return world.getBlockState(rear).isIn(BlockTags.PLANKS) && body.hands.startDig(rear, true)
                ? Outcome.RUNNING : Outcome.fail("target", "rear_wall_changed");
        }
        // Place on the sill in the very tick in which the lower plank breaks.
        int before = body.hands.count(s -> s.isIn(ItemTags.WOODEN_DOORS));
        if (!body.hands.placeInto(rear, s -> s.isIn(ItemTags.WOODEN_DOORS), true).isAccepted()
            || !closed(world, rear) || body.hands.count(s -> s.isIn(ItemTags.WOODEN_DOORS)) != before - 1)
            return Outcome.fail("target", "rear_door_failed");
        installed = true;
        working = false;
        return walk(body);
    }

    @Override public void stop(HerBody body) {
        Skill.super.stop(body);
        if (!working || !body.isAlive() || !body.getWorld().getRegistryKey().equals(World.OVERWORLD)
            || body.interactionManager.getGameMode() != GameMode.SURVIVAL) return;
        working = false;
        // Cancellation or a changed site: use actual spare blocks to close
        // only the two cells we were working on, never replace a new block.
        for (var cell : new BlockPos[]{rear, rear.up()}) {
            if (body.getWorld().getBlockState(cell).isAir() && OwnerBlocks.inHome(cell) && !OwnerBlocks.isOwners(cell)
                && body.getWorld().getWorldBorder().contains(cell)
                && PlanService.gatheringArea(body).test(cell) && body.getWorld().canEntityModifyAt(body, cell))
                body.hands.placeInto(cell, BuildHut.BUILDING);
        }
    }
}
