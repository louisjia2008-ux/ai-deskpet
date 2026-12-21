package dev.deskpet.minecraft.life;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.function.Predicate;
import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.FallingBlock;
import net.minecraft.block.LeavesBlock;
import net.minecraft.entity.Entity;
import net.minecraft.entity.mob.CreeperEntity;
import net.minecraft.entity.mob.Monster;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.Registries;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.TagKey;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.Identifier;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.world.Heightmap;

/** Item and block matching from names, and bounded scans of the world around her. */
public final class Things {
    private Things() {}

    /** "minecraft:oak_log" matches that item; "#minecraft:logs" matches the item tag. */
    public static Predicate<ItemStack> items(JsonElement names) {
        List<String> list = new ArrayList<>();
        if (names == null) return stack -> false;
        if (names.isJsonArray()) for (JsonElement name : names.getAsJsonArray()) list.add(name.getAsString());
        else list.add(names.getAsString());
        return items(list);
    }

    public static Predicate<ItemStack> items(List<String> names) {
        Predicate<ItemStack> match = stack -> false;
        for (String raw : names) {
            if (raw.length() > 100) continue;
            if (raw.startsWith("#")) {
                var tag = TagKey.of(RegistryKeys.ITEM, Identifier.of(raw.substring(1)));
                match = match.or(stack -> stack.isIn(tag));
            } else {
                Item item = Registries.ITEM.get(Identifier.of(raw));
                match = match.or(stack -> !stack.isEmpty() && stack.isOf(item));
            }
        }
        return match;
    }

    /** Entity types by id, e.g. ["minecraft:cow", "minecraft:sheep"]. */
    public static Predicate<net.minecraft.entity.EntityType<?>> entities(JsonElement names) {
        java.util.Set<net.minecraft.entity.EntityType<?>> types = new java.util.HashSet<>();
        if (names != null) for (JsonElement name : names.isJsonArray() ? names.getAsJsonArray() : new com.google.gson.JsonArray()) {
            Registries.ENTITY_TYPE.getOptionalValue(Identifier.of(name.getAsString())).ifPresent(types::add);
        }
        if (names != null && !names.isJsonArray()) Registries.ENTITY_TYPE.getOptionalValue(Identifier.of(names.getAsString())).ifPresent(types::add);
        return types::contains;
    }

    public static Predicate<BlockState> blocks(JsonElement names) {
        List<String> list = new ArrayList<>();
        if (names == null) return state -> false;
        if (names.isJsonArray()) for (JsonElement name : names.getAsJsonArray()) list.add(name.getAsString());
        else list.add(names.getAsString());
        Predicate<BlockState> match = state -> false;
        for (String raw : list) {
            if (raw.length() > 100) continue;
            if (raw.startsWith("#")) {
                var tag = TagKey.of(RegistryKeys.BLOCK, Identifier.of(raw.substring(1)));
                match = match.or(state -> state.isIn(tag));
            } else {
                Block block = Registries.BLOCK.get(Identifier.of(raw));
                match = match.or(state -> state.isOf(block));
            }
        }
        return match;
    }

    public static String id(Item item) { return Registries.ITEM.getId(item).toString(); }
    public static String id(Block block) { return Registries.BLOCK.getId(block).toString(); }

    /** Matching blocks within a horizontal radius and a vertical band, nearest first, at most {@code limit}. */
    public static List<BlockPos> find(ServerWorld world, BlockPos centre, int radius, int below, int above, Predicate<BlockState> match,
                                      Predicate<BlockPos> extra, int limit) {
        List<BlockPos> found = new ArrayList<>();
        BlockPos.Mutable cursor = new BlockPos.Mutable();
        for (int dx = -radius; dx <= radius; dx++) {
            for (int dz = -radius; dz <= radius; dz++) {
                int x = centre.getX() + dx, z = centre.getZ() + dz;
                if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
                for (int y = centre.getY() - below; y <= centre.getY() + above; y++) {
                    cursor.set(x, y, z);
                    if (world.isOutOfHeightLimit(cursor)) continue;
                    if (match.test(world.getBlockState(cursor)) && extra.test(cursor)) found.add(cursor.toImmutable());
                }
            }
        }
        found.sort(Comparator.comparingDouble(pos -> pos.getSquaredDistance(centre)));
        return found.size() > limit ? new ArrayList<>(found.subList(0, limit)) : found;
    }

    /** A log that belongs to a living tree: natural leaves near its column, and nothing the owner placed. */
    public static boolean naturalTreeBase(ServerWorld world, BlockPos pos) {
        if (!world.getBlockState(pos).isIn(BlockTags.LOGS) || OwnerBlocks.isOwners(pos)) return false;
        BlockState below = world.getBlockState(pos.down());
        boolean rooted = world.getBlockState(pos).isOf(Blocks.MANGROVE_LOG)
            && (below.isOf(Blocks.MANGROVE_ROOTS) || below.isOf(Blocks.MUDDY_MANGROVE_ROOTS));
        if (rooted && (OwnerBlocks.isKept(pos.down()) || OwnerBlocks.nearPlacement(pos))) return false;
        if (below.isIn(BlockTags.LOGS) || !(below.isIn(BlockTags.DIRT) || rooted)) return false;
        // A natural crown can overhang a player-built hedge. A ray to
        // the lower trunk through a gap gives no way to retrieve the logs.
        for (var cell : BlockPos.iterate(pos.add(-1, 0, -1), pos.add(1, 1, 1))) {
            if (!Navigator.loaded(world, cell)) return false;
            var leaves = world.getBlockState(cell);
            if (leaves.isIn(BlockTags.LEAVES) && (OwnerBlocks.isOwners(cell)
                    || leaves.contains(LeavesBlock.PERSISTENT) && leaves.get(LeavesBlock.PERSISTENT))) return false;
        }
        BlockPos top = pos;
        for (int i = 0; i < 24 && world.getBlockState(top.up()).isIn(BlockTags.LOGS); i++) top = top.up();
        for (BlockPos near : BlockPos.iterate(top.add(-2, -1, -2), top.add(2, 2, 2))) {
            BlockState state = world.getBlockState(near);
            if ((!rooted || state.isOf(Blocks.MANGROVE_LEAVES)) && state.isIn(BlockTags.LEAVES) && state.contains(LeavesBlock.PERSISTENT) && !state.get(LeavesBlock.PERSISTENT)) return true;
        }
        return false;
    }

    /** A block with at least one open face she could stand beside and see. */
    public static boolean exposed(ServerWorld world, BlockPos pos) {
        for (Direction side : Direction.values()) {
            BlockState next = world.getBlockState(pos.offset(side));
            if (next.isAir()) return true;
        }
        return false;
    }

    /** Never dig next to water or lava: that is how a careful player avoids floods. */
    public static boolean nearFluid(ServerWorld world, BlockPos pos) {
        for (Direction side : Direction.values()) if (!world.getFluidState(pos.offset(side)).isEmpty()) return true;
        return false;
    }

    /** A dry block may be the last support under a column of sand or gravel.
     * Its collapse can drain a river into the tunnel before the next dig. */
    public static boolean couldFlood(ServerWorld world, BlockPos pos) {
        if (nearFluid(world, pos)) return true;
        for (int dy = 1; dy <= 16; dy++) {
            BlockPos above = pos.up(dy);
            if (!(world.getBlockState(above).getBlock() instanceof FallingBlock)) return false;
            if (nearFluid(world, above)) return true;
        }
        // Choose another face when the load above is too deep to check cheaply.
        return true;
    }

    public static int surfaceY(ServerWorld world, int x, int z) {
        return world.getTopY(Heightmap.Type.MOTION_BLOCKING_NO_LEAVES, x, z);
    }

    public static List<Entity> threats(HerBody body, double radius) {
        var box = new Box(body.getBlockPos()).expand(radius);
        List<Entity> found = new ArrayList<>(body.getWorld().getEntitiesByClass(Entity.class, box,
            entity -> entity.isAlive() && !entity.isSpectator() && entity.squaredDistanceTo(body) <= radius * radius
                && (entity instanceof Monster && hostileTo(entity, body)
                    // Anything else that has turned on her: a polar bear, an angered wolf or golem.
                    || entity instanceof net.minecraft.entity.mob.MobEntity mob && !(entity instanceof net.minecraft.entity.passive.TameableEntity tame && tame.isTamed())
                        && mob.getTarget() == body)));
        // Whoever just hurt her counts even from further off (a skeleton shooting from the dark, a bear).
        if (body.getAttacker() instanceof net.minecraft.entity.mob.MobEntity && body.getAttacker().isAlive() && !found.contains(body.getAttacker())
            && body.getAttacker().squaredDistanceTo(body) <= 32 * 32) found.add(body.getAttacker());
        found.sort(Comparator.comparingDouble(entity -> entity.squaredDistanceTo(body)));
        return found;
    }

    /**
     * Endermen, zombified piglins and spiders by day leave her alone unless provoked: only a threat once
     * they are after her.
     */
    public static boolean hostileTo(Entity entity, HerBody body) {
        boolean neutral = entity instanceof net.minecraft.entity.mob.Angerable
            || entity instanceof net.minecraft.entity.mob.SpiderEntity && body.getWorld().isDay();
        if (!neutral) return true;
        return entity instanceof net.minecraft.entity.mob.MobEntity mob && mob.getTarget() == body;
    }

    /** Whether this monster is after her right now. */
    public static boolean targeting(Entity entity, HerBody body) {
        if (entity instanceof net.minecraft.entity.mob.MobEntity mob && mob.getTarget() == body || body.getAttacker() == entity) return true;
        // Whoever hurt her a moment ago, by an arrow or a thrown potion.
        var recent = body.getRecentDamageSource();
        return recent != null && recent.getAttacker() == entity;
    }

    public static boolean isCreeper(Entity entity) { return entity instanceof CreeperEntity; }

    /** Test the high sight lines to her next few steps, not just to the back of her hut.
     * Only natural, dry, full blocks BELOW her feet count. A closed door or her own
     * wall must never make the exit look clear. No chunk loads or cached clearance. */
    public static boolean terrainScreen(ServerWorld world, net.minecraft.util.math.Vec3d from, BlockPos feet) {
        if (from.y > feet.getY() || from.squaredDistanceTo(feet.toCenterPos()) > 18 * 18) return false;
        for (int dx = -2; dx <= 2; dx += 2) for (int dz = -2; dz <= 2; dz += 2) {
            var high = feet.toBottomCenterPos().add(dx, 2.6, dz);
            boolean blocked = false;
            int samples = (int) Math.ceil(4 * high.distanceTo(from));
            for (int n = 1; n < samples; n++) {
                var cell = BlockPos.ofFloored(from.lerp(high, (double) n / samples));
                if (cell.getY() >= feet.getY()) break;
                if (!world.getChunkManager().isChunkLoaded(cell.getX() >> 4, cell.getZ() >> 4)) return false;
                var block = world.getBlockState(cell);
                if ((block.isIn(BlockTags.DIRT) || block.isIn(BlockTags.BASE_STONE_OVERWORLD)
                    || block.isIn(BlockTags.TERRACOTTA) || block.isIn(BlockTags.SAND) || block.isOf(Blocks.GRAVEL))
                    && full(world, cell) && !OwnerBlocks.isOwners(cell)
                    && (!OwnerBlocks.inHome(cell) || rockBelowPorch(world, cell, block, feet))) {
                    blocked = true;
                    break;
                }
            }
            if (!blocked) return false;
        }
        return true;
    }

    /** The protected box extends one layer below the foundation and two blocks out front.
     * Accept rock along that bottom edge only when it continues into the surrounding hillside.
     * Never rely on a floor, a door, a placed block or a ledge that ends at the house. */
    private static boolean rockBelowPorch(ServerWorld world, BlockPos cell, BlockState rock, BlockPos feet) {
        if (cell.getY() > feet.getY() - 2 || OwnerBlocks.inHome(cell.down())
                || !(rock.isIn(BlockTags.BASE_STONE_OVERWORLD) || rock.isIn(BlockTags.TERRACOTTA))) return false;
        boolean outside = false;
        for (Direction direction : Direction.Type.HORIZONTAL) {
            var side = cell.offset(direction);
            if (!world.isChunkLoaded(side) || OwnerBlocks.isOwners(side)
                    || !world.getBlockState(side).isOf(rock.getBlock()) || !full(world, side)) return false;
            if (!OwnerBlocks.inHome(side)) outside = true;
        }
        return outside;
    }

    /** A shallow cave below the doorstep can run out of sight in either
     * direction. Require two complete 17 by 17 strata above the patrol.
     * This certifies local cover only, never a sealed cave or a safe route. */
    static boolean rockLayers(ServerWorld world, BlockPos below) {
        BlockPos from = below.add(-8, 3, -8), to = below.add(8, 4, 8);
        if (!world.isRegionLoaded(from, to)) return false;
        for (var cell : BlockPos.iterate(from, to)) {
            var state = world.getBlockState(cell);
            if (!(state.isIn(BlockTags.TERRACOTTA) || state.isIn(BlockTags.BASE_STONE_OVERWORLD))
                || !state.isFullCube(world, cell) || !state.getFluidState().isEmpty() || OwnerBlocks.isKept(cell))
                return false;
        }
        return true;
    }

    /** Return the particular door whose outside steps are screened by natural ground.
     * Looking from inside through a closed door alone cannot establish this. */
    public static BlockPos screenedDoor(ServerWorld world, net.minecraft.util.math.Vec3d from, BlockPos feet) {
        return screenedDoor(world, from, feet, false);
    }

    static BlockPos screenedDoor(ServerWorld world, net.minecraft.util.math.Vec3d from, BlockPos feet, boolean rockLayers) {
        if (!OwnerBlocks.inHome(feet) || feet.getY() - from.y < 4) return null;
        for (Direction out : Direction.Type.HORIZONTAL) {
            boolean ahead = (from.x - feet.getX() - 0.5) * out.getOffsetX() + (from.z - feet.getZ() - 0.5) * out.getOffsetZ() > 0;
            if (ahead && !rockLayers) continue;
            for (int i = 1; i <= 3; i++) {
                var door = feet.offset(out, i);
                if (!world.isChunkLoaded(door) || !OwnerBlocks.inHome(door)) break;
                // Judge the column beneath the middle of the hut against
                // the door, even if she woke up a step behind the centre.
                if (ahead && (Math.floor(from.x) - door.getX()) * out.getOffsetX()
                    + (Math.floor(from.z) - door.getZ()) * out.getOffsetZ() > -2) continue;
                var state = world.getBlockState(door);
                if (!state.isIn(BlockTags.WOODEN_DOORS)
                    || state.get(net.minecraft.block.DoorBlock.HALF) != net.minecraft.block.enums.DoubleBlockHalf.LOWER
                    || state.get(net.minecraft.block.DoorBlock.FACING).getAxis() != out.getAxis()
                    || !world.getBlockState(door.up()).isOf(state.getBlock())) continue;
                if (terrainScreen(world, from, door.offset(out, 2))) return door;
            }
        }
        return null;
    }

    /** A zombie can keep a target on the other side of a solid floor for days. Prove a closed
     * volume in all six directions. A chest, cage, door, fluid or unknown cell cannot seal it.
     * The result is valid for just this observation, even when several mobs share the room. */
    static java.util.Set<BlockPos> sealedRoom(ServerWorld world, BlockPos start, BlockPos feet) {
        var open = java.util.Set.<BlockPos>of();
        var seen = new java.util.HashSet<BlockPos>();
        var cavity = new java.util.HashSet<BlockPos>();
        var queue = new java.util.ArrayDeque<BlockPos>();
        queue.add(start);
        while (!queue.isEmpty()) {
            BlockPos here = queue.poll();
            if (!seen.add(here)) continue;
            if (Math.abs(here.getX() - start.getX()) > 8 || Math.abs(here.getZ() - start.getZ()) > 8
                || Math.abs(here.getY() - start.getY()) > 5 || !world.isChunkLoaded(here)
                || here.equals(feet) || here.equals(feet.up())) return open;
            var state = world.getBlockState(here);
            if (!state.getFluidState().isEmpty()) return open;
            if ((state.isOf(Blocks.COBBLESTONE) || state.isOf(Blocks.MOSSY_COBBLESTONE)
                || state.isIn(BlockTags.TERRACOTTA) || state.isIn(BlockTags.BASE_STONE_OVERWORLD))
                && state.isFullCube(world, here) && !OwnerBlocks.isKept(here)) continue;
            if (!state.isAir() && !state.isOf(Blocks.CHEST) && !state.isOf(Blocks.SPAWNER)) return open;
            cavity.add(here);
            if (cavity.size() > 160) return open;
            for (var direction : Direction.values()) queue.add(here.offset(direction));
        }
        return cavity;
    }

    /** An isolated foothold ten or more blocks below the garden. This is not a
     * sealed room. A fall or a new route must invalidate it on the next tick. */
    public static boolean ledgeBelow(HerBody body, Entity mob, BlockPos feet) {
        if (!(mob instanceof CreeperEntity creeper) || !mob.isOnGround() || mob.isTouchingWater() || mob.hasVehicle()
            || creeper.isIgnited() || creeper.getFuseSpeed() > 0 || creeper.getTarget() != null
            || targeting(mob, body) || creeper.canSee(body) || mob.squaredDistanceTo(body) < 100
            || feet.getY() - mob.getBlockY() < 10 || mob.getEyePos().squaredDistanceTo(feet.toCenterPos()) > 18 * 18)
            return false;
        var world = body.getWorld();
        var low = mob.getBlockPos();
        if (!world.isRegionLoaded(low.add(-1, -4, -1), low.add(1, 1, 1))
                || !world.isAir(low) || !world.isAir(low.up()) || !ledgeRock(world, low.down())) return false;
        for (int x = -1; x <= 1; x++) for (int z = -1; z <= 1; z++) {
            if (x == 0 && z == 0) continue;
            var side = low.add(x, 0, z);
            if (ledgeRock(world, side) && ledgeRock(world, side.up())) continue;
            // No step, fluid or partial footing in any direction, including diagonals.
            for (int dy = -4; dy <= 1; dy++) if (!world.isAir(side.up(dy))) return false;
        }
        return terrainScreen(world, mob.getEyePos(), feet);
    }

    private static boolean ledgeRock(ServerWorld world, BlockPos at) {
        var state = world.getBlockState(at);
        return (state.isIn(BlockTags.TERRACOTTA) || state.isIn(BlockTags.BASE_STONE_OVERWORLD))
            && full(world, at) && !OwnerBlocks.isKept(at);
    }

    /** Prove that a two-block-tall walker is enclosed in a small pit. Only whole cubes seal
     * a side. A step up, a drop, water, partial blocks or unknown terrain may be an exit. */
    public static boolean enclosedPit(ServerWorld world, BlockPos start) {
        var seen = new java.util.HashSet<BlockPos>();
        var queue = new java.util.ArrayDeque<BlockPos>();
        seen.add(start);
        queue.add(start);
        while (!queue.isEmpty()) {
            BlockPos here = queue.poll();
            if (seen.size() > 9 || Math.abs(here.getX() - start.getX()) > 2 || Math.abs(here.getZ() - start.getZ()) > 2
                || !world.isAir(here) || !world.isAir(here.up()) || !full(world, here.down())) return false;
            for (Direction facing : Direction.Type.HORIZONTAL) {
                BlockPos side = here.offset(facing);
                if (!world.getChunkManager().isChunkLoaded(side.getX() >> 4, side.getZ() >> 4)) return false;
                if (full(world, side.up())) continue;
                if (!world.isAir(side.up())) return false;
                if (full(world, side)) {
                    if (full(world, side.up(2))) continue;
                    side = side.up();
                } else if (!world.isAir(side)) return false;
                else if (world.isAir(side.down())) side = side.down();
                if (seen.add(side)) queue.add(side);
            }
        }
        return true;
    }

    private static boolean full(ServerWorld world, BlockPos pos) {
        var state = world.getBlockState(pos);
        return state.getFluidState().isEmpty() && state.isFullCube(world, pos);
    }

    /** Facts carrying one reason string, or none. */
    public static JsonObject reason(String why) {
        var facts = new JsonObject();
        if (why != null) facts.addProperty("why", why);
        return facts;
    }

    public static JsonArray pos(BlockPos pos) {
        var array = new JsonArray();
        array.add(pos.getX()); array.add(pos.getY()); array.add(pos.getZ());
        return array;
    }
}
