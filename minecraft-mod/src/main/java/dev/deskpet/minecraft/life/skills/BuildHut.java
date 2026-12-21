package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.LeavesBlock;
import net.minecraft.block.DoorBlock;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.item.BlockItem;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/**
 * Build a small hut: 5x5 outside, walls two high, a flat roof, a door, and inside a bed, chest, crafting
 * table and furnace when she carries them. The roof goes on from a block she stands on in the middle,
 * which she then digs out, and the last roof block goes in from below.
 */
public final class BuildHut implements Skill {
    private enum Kind { DIG, CLEAR_BED, PRUNE, RECLAIM_TABLE, OPEN_BANK, PLACE, MOUNT, FIXED_PLACE, LAND }
    private record Step(Kind kind, BlockPos pos, Predicate<ItemStack> item, String label, BlockPos stand) {}

    public static final Predicate<ItemStack> BUILDING = stack -> stack.isIn(ItemTags.PLANKS) || stack.isOf(Items.COBBLESTONE)
        || stack.isOf(Items.COBBLED_DEEPSLATE) || stack.isOf(Items.STONE_BRICKS) || stack.isOf(Items.BRICKS) || stack.isOf(Items.MUD_BRICKS)
        || stack.isOf(Items.SANDSTONE) || stack.isOf(Items.RED_SANDSTONE)
        || stack.getItem() instanceof net.minecraft.item.BlockItem item && item.getBlock().getDefaultState().isIn(BlockTags.TERRACOTTA);

    private final BlockPos requested;
    private final Direction requestedFacing;
    private final BlockPos temporaryTable;
    private boolean reclaimTable;
    private BlockPos origin;
    private Direction facing;
    private final Deque<Step> steps = new ArrayDeque<>();
    private Step current;
    private Place placing;
    private boolean digging;
    private int landing = -1;
    private int placed;
    private int dug;
    private int failures;
    private Predicate<BlockPos> repairRoute;
    private final StringBuilder problems = new StringBuilder();

    private void problem(String what) {
        failures++;
        if (problems.length() < 400) problems.append(what).append(' ');
    }

    public BuildHut(BlockPos origin, Direction facing) {
        this(origin, facing, null);
    }

    public BuildHut(BlockPos origin, Direction facing, BlockPos temporaryTable) {
        this.requested = origin;
        this.requestedFacing = facing;
        this.temporaryTable = temporaryTable;
    }

    @Override public String name() { return "build_hut"; }
    public int changes() { return placed + dug; }

    /** Local (x across, z deep from the door wall) to world, for a hut whose door faces {@code facing}. */
    private BlockPos at(int x, int y, int z) {
        Direction out = facing, right = facing.rotateYClockwise();
        // Local z=0 is the door wall; z grows away from the door, x grows to the door's right when looking out.
        BlockPos doorWallCentre = origin;
        return doorWallCentre.offset(right, x - 2).offset(out, -z).up(y);
    }

    /** A dry, open, nearly flat 5x5 spot near {@code centre} with nothing of the owner's on it. */
    public static BlockPos[] findSite(ServerWorld world, BlockPos centre, int radius) {
        BlockPos best = null;
        Direction bestFacing = Direction.SOUTH;
        int bestScore = Integer.MAX_VALUE;
        for (int dx = -radius; dx <= radius; dx += 2) for (int dz = -radius; dz <= radius; dz += 2) {
            int x = centre.getX() + dx, z = centre.getZ() + dz;
            if (!world.isRegionLoaded(new BlockPos(x - 4, centre.getY(), z - 4), new BlockPos(x + 4, centre.getY(), z + 4))) continue;
            int ground = Things.surfaceY(world, x, z) - 1;
            // The surface over a cave she is in, or the floor of a valley far below, is no site for her (seed 22, r19).
            if (Math.abs(ground + 1 - centre.getY()) > 6) continue;
            int score = Math.abs(dx) + Math.abs(dz);
            boolean ok = true;
            for (int ox = -2; ox <= 2 && ok; ox++) for (int oz = -2; oz <= 2 && ok; oz++) {
                BlockPos column = new BlockPos(x + ox, ground, z + oz);
                int top = Things.surfaceY(world, column.getX(), column.getZ()) - 1;
                if (Math.abs(top - ground) > 1) { ok = false; break; }
                var groundCell = new BlockPos(column.getX(), top, column.getZ());
                BlockState floor = world.getBlockState(groundCell);
                // Ice over a lake looked perfectly flat but counted as 25
                // missing floor blocks. Digging into it can flood the site.
                if (!floor.getFluidState().isEmpty() || floor.isIn(BlockTags.LEAVES) || floor.isIn(BlockTags.LOGS)
                    || floor.isOf(Blocks.ICE) || floor.isOf(Blocks.FROSTED_ICE) || floor.isOf(Blocks.POWDER_SNOW)
                    || !floor.isSolidBlock(world, groundCell) && !floor.isOf(Blocks.DIRT_PATH)) ok = false;
                if (top < ground) score += 4; // fill a gap only if there is no cheaper bank
                for (int y = top; y <= ground + 4 && ok; y++) {
                    BlockPos cell = new BlockPos(column.getX(), y, column.getZ());
                    var state = world.getBlockState(cell);
                    if (OwnerBlocks.isOwners(cell) || state.isIn(BlockTags.LOGS) || fixture(state)) ok = false;
                }
                score += Math.abs(top - ground) * 3;
            }
            if (!ok || score >= bestScore) continue;
            // The door faces back toward where she came from if she can walk out that way; else any side she can.
            BlockPos here = new BlockPos(x, ground, z);
            int ddx = centre.getX() - x, ddz = centre.getZ() - z;
            Direction toward = Math.abs(ddx) > Math.abs(ddz) ? (ddx > 0 ? Direction.EAST : Direction.WEST) : (ddz >= 0 ? Direction.SOUTH : Direction.NORTH);
            Direction way = null;
            for (Direction side : new Direction[]{toward, toward.rotateYClockwise(), toward.rotateYCounterclockwise(), toward.getOpposite()})
                if (doorstep(world, here, side, ground)) { way = side; break; }
            if (way == null) continue;
            bestScore = score; best = here; bestFacing = way;
        }
        if (best == null) return null;
        // Origin is the door-wall centre at floor level.
        return new BlockPos[]{best.offset(bestFacing, 2), new BlockPos(bestFacing.getOffsetX(), 0, bestFacing.getOffsetZ())};
    }

    /** Ground she can step out onto in front of the door: two cells out, level with the floor give or take one. */
    private static boolean doorstep(ServerWorld world, BlockPos centre, Direction side, int ground) {
        for (int out = 3; out <= 4; out++) {
            BlockPos column = centre.offset(side, out);
            int top = Things.surfaceY(world, column.getX(), column.getZ()) - 1;
            if (Math.abs(top - ground) > 1) return false;
            BlockState floor = world.getBlockState(new BlockPos(column.getX(), top, column.getZ()));
            if (!floor.getFluidState().isEmpty() || floor.isIn(BlockTags.LEAVES) || fixture(floor)
                    || floor.isOf(Blocks.ICE) || floor.isOf(Blocks.FROSTED_ICE) || floor.isOf(Blocks.POWDER_SNOW)) return false;
            if (!Navigator.canStand(world, new BlockPos(column.getX(), top + 1, column.getZ()))) return false;
        }
        return true;
    }

    private int buildingNeeded(ServerWorld world) {
        int needed = 0, roof = 0;
        boolean rear = RearExit.doorway(world, at(2, 1, 4), facing);
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) {
            BlockPos floor = at(x, 0, z);
            if (world.getBlockState(floor).isOf(Blocks.DIRT_PATH)) {
                if (x == 2 && z == 0 && needsThreshold(world)) needed++;
            } else if (!solid(world, floor)) needed++;
            boolean wall = x == 0 || x == 4 || z == 0 || z == 4;
            boolean door = x == 2 && (z == 0 || z == 4 && rear);
            for (int y = 1; y <= 2; y++) if (wall && !door && !solid(world, at(x, y, z))) needed++;
            if (!solid(world, at(x, 3, z))) roof++;
        }
        // Roofing also takes the block she stands on, used again at the end.
        return needed + (roof > 0 ? roof + 1 : 0);
    }

    private static boolean solid(ServerWorld world, BlockPos pos) {
        BlockState state = world.getBlockState(pos);
        return state.isSolidBlock(world, pos) && state.getFluidState().isEmpty();
    }

    private static boolean fixture(BlockState state) {
        return state.isOf(Blocks.CRAFTING_TABLE) || state.hasBlockEntity() || state.isIn(BlockTags.BEDS)
            || state.isIn(BlockTags.WOODEN_DOORS) || state.isOf(Blocks.WALL_TORCH);
    }

    private boolean ownTableInDoor(HerBody body) {
        return temporaryTable != null && temporaryTable.equals(at(2, 1, 0))
            && body.getWorld().getBlockState(temporaryTable).isOf(Blocks.CRAFTING_TABLE)
            && !OwnerBlocks.isOwners(temporaryTable) && PlanService.gatheringArea(body).test(temporaryTable)
            && !Things.couldFlood(body.getWorld(), temporaryTable)
            && OwnerBlocks.coversHome(at(0, -1, -2), at(4, 3, 4));
    }

    // An older build forgot the address after two stalled attempts. Recover only
    // a complete shell around her own recorded outdoor table, never a loose table.
    private boolean recoverDoor(HerBody body) {
        if (temporaryTable == null || requested != null || !temporaryTable.isWithinDistance(body.getBlockPos(), 5)) return false;
        origin = temporaryTable.down();
        for (var side : Direction.Type.HORIZONTAL) {
            facing = side;
            if (ownTableInDoor(body) && buildingNeeded(body.getWorld()) == 0
                    && body.getWorld().getBlockState(temporaryTable.up()).isReplaceable()) return true;
        }
        return false;
    }

    private boolean underFloor(HerBody body) {
        var center = at(2, 0, 2);
        var feet = body.getBlockPos();
        return feet.getY() < center.getY() && Math.abs(feet.getX() - center.getX()) <= 2
            && Math.abs(feet.getZ() - center.getZ()) <= 2;
    }

    @Override
    public Outcome start(HerBody body) {
        var world = body.getWorld();
        if (requested != null && requestedFacing != null) {
            origin = requested; facing = requestedFacing;
            if (underFloor(body)) return Outcome.fail("start", "under_floor");
            var center = at(2, 1, 2);
            if (OwnerBlocks.inHome(center) && BlockPos.stream(at(0, 0, 0), at(4, 0, 4))
                    .anyMatch(p -> world.getBlockState(p).isReplaceable())) {
                // A crater under the original house is a poor place to stand
                // and a dangerous shortcut to the other side of the room.
                repairRoute = p -> p.getY() >= center.getY() || Math.abs(p.getX() - center.getX()) > 3
                    || Math.abs(p.getZ() - center.getZ()) > 3;
            }
            // Work on a hut she started happens at the hut: from far off every step would fail and look like success.
            if (Math.sqrt(body.getBlockPos().getSquaredDistance(origin)) > 32) {
                var facts = new JsonObject();
                facts.add("site", Things.pos(origin));
                facts.add("at", Things.pos(body.getBlockPos()));
                return Outcome.fail("target", "too_far_from_site", facts);
            }
        }
        else if (!recoverDoor(body)) {
            BlockPos[] site = findSite(world, requested != null ? requested : body.getBlockPos(), 16);
            if (site == null) return Outcome.fail("target", "no_flat_site");
            origin = site[0];
            facing = Direction.fromVector(site[1].getX(), 0, site[1].getZ(), Direction.SOUTH);
        }
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) for (int y = 0; y <= 3; y++)
            if (OwnerBlocks.isOwners(at(x, y, z))) return Outcome.fail("target", "site_has_owner_blocks");
        int needed = buildingNeeded(world), carried = body.hands.count(BUILDING);
        if (carried < needed) {
            var facts = new JsonObject();
            facts.addProperty("need", "#minecraft:planks");
            facts.addProperty("count", needed);
            facts.addProperty("carried", carried);
            facts.add("site", Things.pos(origin));
            facts.addProperty("facing", facing.asString());
            return Outcome.fail("material", "missing_building_blocks", facts);
        }
        if (body.hands.count(stack -> stack.isIn(ItemTags.WOODEN_DOORS)) == 0 && !world.getBlockState(at(2, 1, 0)).isIn(BlockTags.WOODEN_DOORS))
            return Outcome.material("#minecraft:wooden_doors", 1, 0);
        reclaimTable = ownTableInDoor(body);
        for (int y = 1; y <= 2; y++) {
            var state = world.getBlockState(at(2, y, 0));
            if (fixture(state) && !state.isIn(BlockTags.WOODEN_DOORS) && !(y == 1 && reclaimTable))
                return Outcome.fail("target", "doorway_occupied");
        }
        if (requestedFacing != null && OwnerBlocks.coversHome(at(0, -1, -2), at(4, 3, 4)))
            repairBuriedWall(body);
        // From the first block on, the site and the ground in front of its door are hers: her own mining or
        // digging in must not undercut the floor or dig the doorstep away while the hut is still going up.
        OwnerBlocks.builtHome(at(0, -1, -2), at(4, 3, 4));
        uncoverBuriedCorners(body);
        plan(world);
        return next(body);
    }

    // A village path counts as solid ground but its recessed top cannot support a door
    // (seed 681007). Only replace that one tile, after the normal owner-block check.
    private boolean needsThreshold(ServerWorld world) {
        return world.getBlockState(at(2, 0, 0)).isOf(Blocks.DIRT_PATH)
            && world.getBlockState(at(2, 1, 0)).isReplaceable();
    }

    // A finished corner has no exposed face on the inside. A tree can also
    // hide its outside faces (367999385). Approach along the front from the
    // doorway, clearing at most two columns of natural leaves on that side.
    private void uncoverFrontCorners(ServerWorld world) {
        for (int x : new int[]{0, 4}) {
            if (!world.getBlockState(at(x, 1, 0)).isIn(BlockTags.LEAVES)
                && !world.getBlockState(at(x, 2, 0)).isIn(BlockTags.LEAVES)) continue;
            for (int column : new int[]{x == 0 ? 1 : 3, x}) for (int y = 2; y >= 1; y--) {
                BlockPos pos = at(column, y, -1);
                if (world.getBlockState(pos).isIn(BlockTags.LEAVES)) steps.add(new Step(Kind.PRUNE, pos, null, null, null));
            }
        }
    }

    static boolean canPrune(HerBody body, BlockPos pos) {
        BlockState state = body.getWorld().getBlockState(pos);
        return state.isIn(BlockTags.LEAVES) && state.contains(LeavesBlock.PERSISTENT) && !state.get(LeavesBlock.PERSISTENT)
            && state.getFluidState().isEmpty() && !OwnerBlocks.isOwners(pos) && PlanService.gatheringArea(body).test(pos);
    }

    // A lower corner can be sealed on all six sides by a one-block rise
    // outside (1192887649). Only level one bare, dry grass block to floor height.
    private boolean canOpenBank(HerBody body, BlockPos hole, BlockPos bank) {
        var world = body.getWorld();
        if (hole.getY() == origin.getY()) return canLiftSand(body, hole, bank);
        if (!world.getBlockState(hole).isAir() || !world.getBlockState(bank).isOf(Blocks.GRASS_BLOCK)
            || !world.getBlockState(bank.up()).isAir() || !world.getBlockState(bank.up(2)).isAir()
            || !solid(world, bank.down()) || Things.couldFlood(world, bank)
            || OwnerBlocks.isOwners(bank) || OwnerBlocks.isOwners(hole)) return false;
        for (Direction side : Direction.values()) if (!solid(world, hole.offset(side))) return false;
        var allowed = PlanService.gatheringArea(body);
        return allowed.test(bank) && allowed.test(hole);
    }

    // Falling sand can leave an enclosed void directly below an intact wall.
    // Work from the yard, never remove the wall or dig through the living space.
    private boolean canLiftSand(HerBody body, BlockPos hole, BlockPos bank) {
        var world = body.getWorld();
        var soil = world.getBlockState(bank);
        if (!world.isAir(hole) || !solid(world, hole.up()) || !world.isAir(hole.down())
            || !(soil.isOf(Blocks.RED_SAND) || soil.isOf(Blocks.SAND))
            || !world.isAir(bank.up()) || !world.isAir(bank.up(2)) || !solid(world, bank.down())
            || OwnerBlocks.nearPlacement(bank) || OwnerBlocks.isOwners(hole)
            || !world.canEntityModifyAt(body, bank) || !world.canEntityModifyAt(body, hole)
            || Things.couldFlood(world, bank) || !Things.threats(body, 12).isEmpty()
            || body.hands.count(soil.getBlock().asItem()) < 1) return false;
        var outside = PlanService.gatheringArea(body);
        return outside.test(bank) && outside.test(hole);
    }

    private void repairBuriedWall(HerBody body) {
        for (int i = 1; i <= 3; i++) for (int edge : new int[]{0, 4}) {
            int yard = edge == 0 ? -1 : 5;
            repairFooting(body, at(edge, 0, i), at(yard, 0, i));
            repairFooting(body, at(i, 0, edge), at(i, 0, yard));
        }
    }

    private void repairFooting(HerBody body, BlockPos hole, BlockPos bank) {
        if (!canLiftSand(body, hole, bank)) return;
        var sand = body.getWorld().getBlockState(bank).getBlock().asItem();
        steps.add(new Step(Kind.OPEN_BANK, hole, null, null, bank.up()));
        steps.add(new Step(Kind.PLACE, hole, BUILDING, "#minecraft:planks", null));
        steps.add(new Step(Kind.PLACE, bank, s -> s.isOf(sand), Things.id(sand), null));
    }

    private void uncoverBuriedCorners(HerBody body) {
        for (int x : new int[]{0, 4}) for (int z : new int[]{0, 4}) {
            var hole = at(x, 1, z);
            for (var bank : List.of(at(x, 1, z == 0 ? -1 : 5), at(x == 0 ? -1 : 5, 1, z))) {
                if (!canOpenBank(body, hole, bank)) continue;
                steps.add(new Step(Kind.OPEN_BANK, hole, null, null, bank.up()));
                break;
            }
        }
    }

    private boolean openBank(HerBody body) {
        var bank = current.stand().down();
        digging = canOpenBank(body, current.pos(), bank) && body.hands.startDig(bank, true);
        return digging;
    }

    // A roof can seal in the original ground cover for many days before
    // she finds wool. Clear a single dusting in the bed cells only, never
    // a solid snow block, a bank of layers, or powder snow.
    private static boolean wildCover(BlockState state) {
        return state.isOf(Blocks.DEAD_BUSH) || state.isOf(Blocks.SHORT_GRASS) || state.isOf(Blocks.FERN)
            || state.isOf(Blocks.LEAF_LITTER) || state == Blocks.SNOW.getDefaultState() || tallCover(state);
    }

    // Tall grass on her spot beside the bed fills the cell her eyes are in, so
    // every click lands on the grass. Clear it there too, never a flower.
    private static boolean tallCover(BlockState state) {
        return state.isOf(Blocks.TALL_GRASS) || state.isOf(Blocks.LARGE_FERN);
    }

    private boolean bedCell(BlockPos pos, BlockState state) {
        return pos.equals(at(1, 1, 2)) || pos.equals(at(1, 1, 3)) || pos.equals(at(1, 1, 1)) && tallCover(state);
    }

    private boolean canClearBed(HerBody body, BlockPos pos) {
        var world = body.getWorld();
        BlockState state = world.getBlockState(pos);
        return bedCell(pos, state) && wildCover(state)
            && !OwnerBlocks.isOwners(pos) && !OwnerBlocks.isOwners(pos.down())
            && !world.getBlockState(pos.down()).isOf(Blocks.FARMLAND)
            && PlanService.gatheringArea(body).test(pos) && world.canEntityModifyAt(body, pos);
    }

    private void plan(ServerWorld world) {
        uncoverFrontCorners(world);
        boolean rear = RearExit.doorway(world, at(2, 1, 4), facing);
        // Clear the inside and anything soft where walls and roof go.
        for (int y = 1; y <= 3; y++) for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) {
            boolean inside = x >= 1 && x <= 3 && z >= 1 && z <= 3 && y <= 2;
            boolean door = x == 2 && (z == 0 || z == 4 && rear) && y <= 2;
            BlockPos cell = at(x, y, z);
            BlockState state = world.getBlockState(cell);
            // Finishing a hut she started: keep her own furniture and door.
            if (door && z == 0 && y == 1 && reclaimTable) steps.add(new Step(Kind.RECLAIM_TABLE, cell, null, null, null));
            else if (x == 1 && y == 1 && bedCell(cell, state) && wildCover(state))
                steps.add(new Step(Kind.CLEAR_BED, cell, null, null, null));
            else if (inside && y == 1 && state.isIn(BlockTags.WOOL_CARPETS)) continue;
            else if ((inside || door) && !fixture(state) && !state.isAir() && !state.isReplaceable()) steps.add(new Step(Kind.DIG, cell, null, null, null));
            else if (!inside && !door && !state.isAir() && !state.isReplaceable() && !solid(world, cell)) steps.add(new Step(Kind.DIG, cell, null, null, null));
        }
        // The way out: ground just outside the door that is higher than her floor walls the door in, since the roof
        // over the doorway leaves no room to jump up. Dig it down to floor level, with room above to climb on from there.
        boolean wayOpen = true;
        for (int y = 1; y <= 3; y++) {
            BlockPos cell = at(2, y, -1);
            BlockState state = world.getBlockState(cell);
            if (state.isAir() || state.isReplaceable() && state.getFluidState().isEmpty()) continue;
            if (!state.getFluidState().isEmpty() || OwnerBlocks.isOwners(cell)) { if (y <= 2) wayOpen = false; continue; }
            steps.add(new Step(Kind.DIG, cell, null, null, null));
        }
        if (needsThreshold(world)) {
            steps.add(new Step(Kind.DIG, at(2, 0, 0), null, null, null));
            steps.add(new Step(Kind.PLACE, at(2, 0, 0), BUILDING, "#minecraft:planks", null));
        }
        // Restore the missing link between the bank and the threshold first.
        // The ordinary final doorstep check can retry after patching the floor.
        if (repairRoute != null && wayOpen && solid(world, at(2, 0, 0)) && world.isAir(at(2, 0, -1)))
            steps.add(new Step(Kind.PLACE, at(2, 0, -1), BUILDING, "#minecraft:planks", null));
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) steps.add(new Step(Kind.PLACE, at(x, 0, z), BUILDING, "#minecraft:planks", null));
        for (int y = 1; y <= 2; y++) {
            // Neither inside face of a corner remains visible once both adjoining walls
            // go up. Set each corner first, even when finishing a partially built hut.
            for (int x : new int[]{0, 4}) for (int z : new int[]{0, 4})
                steps.add(new Step(Kind.PLACE, at(x, y, z), BUILDING, "#minecraft:planks", null));
            for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) {
                boolean end = x == 0 || x == 4, side = z == 0 || z == 4;
                if (end == side || x == 2 && (z == 0 || z == 4 && rear)) continue;
                steps.add(new Step(Kind.PLACE, at(x, y, z), BUILDING, "#minecraft:planks", null));
            }
        }
        BlockPos pillar = at(2, 1, 2);
        int roofCells = 0;
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) if (solid(world, at(x, 3, z))) roofCells++;
        if (roofCells == 0) addRoof(world, pillar);
        else if (roofCells < 25) {
            // Finishing a roof: the gaps can be reached from the floor or the ground, so no pillar to climb.
            for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++)
                if (!solid(world, at(x, 3, z))) steps.add(new Step(Kind.PLACE, at(x, 3, z), BUILDING, "#minecraft:planks", null));
        }
        // A doorstep: ground level just outside the door, so she can walk in and out. Only where the way out is open.
        if (!solid(world, at(2, 0, -1)) && wayOpen) {
            if (!world.getBlockState(at(2, 0, -1)).isAir() && !world.getBlockState(at(2, 0, -1)).isReplaceable())
                steps.add(new Step(Kind.DIG, at(2, 0, -1), null, null, null));
            steps.add(new Step(Kind.PLACE, at(2, 0, -1), BUILDING, "#minecraft:planks", null));
        }
        // Door, placed from inside looking out so it opens the right way.
        steps.add(new Step(Kind.PLACE, at(2, 1, 0), stack -> stack.isIn(ItemTags.WOODEN_DOORS), "#minecraft:wooden_doors", at(2, 1, 1)));
        steps.add(new Step(Kind.PLACE, at(1, 1, 2), stack -> stack.isIn(ItemTags.BEDS), "#minecraft:beds", at(1, 1, 1)));
        steps.add(new Step(Kind.PLACE, at(3, 1, 3), stack -> stack.isOf(Items.CHEST), "minecraft:chest", at(2, 1, 3)));
        steps.add(new Step(Kind.PLACE, at(3, 1, 2), stack -> stack.isOf(Items.CRAFTING_TABLE), "minecraft:crafting_table", at(2, 1, 2)));
        steps.add(new Step(Kind.PLACE, at(3, 1, 1), stack -> stack.isOf(Items.FURNACE), "minecraft:furnace", at(2, 1, 1)));
    }

    private void addRoof(ServerWorld world, BlockPos pillar) {
        steps.add(new Step(Kind.PLACE, pillar, BUILDING, "#minecraft:planks", null));
        steps.add(new Step(Kind.MOUNT, pillar.up(), null, null, null));
        // Roof from the edges in, all from on top of the pillar.
        List<BlockPos> roof = new ArrayList<>();
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) if (!(x == 2 && z == 2)) roof.add(at(x, 3, z));
        roof.sort((a, b) -> Double.compare(b.getSquaredDistance(pillar), a.getSquaredDistance(pillar)));
        for (BlockPos cell : roof) steps.add(new Step(Kind.FIXED_PLACE, cell, BUILDING, "#minecraft:planks", null));
        steps.add(new Step(Kind.DIG, pillar, null, null, null));
        steps.add(new Step(Kind.LAND, pillar, null, null, null));
        steps.add(new Step(Kind.FIXED_PLACE, at(2, 3, 2), BUILDING, "#minecraft:planks", null));
    }

    private Outcome next(HerBody body) {
        var world = body.getWorld();
        while (!steps.isEmpty()) {
            current = steps.poll();
            switch (current.kind()) {
                case OPEN_BANK -> {
                    Outcome walk = body.navigator.start(current.stand(), 0);
                    if (walk.running() || (!walk.failed() && openBank(body))) return Outcome.RUNNING;
                }
                case DIG, PRUNE, RECLAIM_TABLE, CLEAR_BED -> {
                    boolean clearing = current.kind() == Kind.CLEAR_BED;
                    if (clearing && !canClearBed(body, current.pos())) continue;
                    if (current.kind() == Kind.RECLAIM_TABLE && !ownTableInDoor(body)) continue;
                    if (current.kind() == Kind.PRUNE && !canPrune(body, current.pos())) continue;
                    BlockState state = world.getBlockState(current.pos());
                    if (state.isAir() || state.isReplaceable() && !clearing) continue;
                    if (body.hands.withinReach(current.pos()) && (!clearing || body.hands.visible(current.pos(), null) != null)
                        && body.hands.startDig(current.pos(), true)) { digging = true; return Outcome.RUNNING; }
                    Outcome walk = clearing ? body.navigator.start(at(2, 1, 2), 0) : body.navigator.start(current.pos(), 3.4);
                    if (walk.failed()) { problem("dig-path:" + walk.reason() + "@" + local(current.pos())); continue; }
                    return Outcome.RUNNING;
                }
                case PLACE, FIXED_PLACE -> {
                    if (!world.getBlockState(current.pos()).isReplaceable()) continue;
                    if (body.hands.count(current.item()) == 0) {
                        if (current.label().startsWith("#minecraft:planks") || current.label().equals("#minecraft:wooden_doors")) return Outcome.material(current.label(), 1, 0);
                        continue; // furniture she does not carry yet
                    }
                    if (current.kind() == Kind.FIXED_PLACE) {
                        var result = body.hands.placeInto(current.pos(), current.item());
                        if (result.isAccepted() && !world.getBlockState(current.pos()).isReplaceable()) placed++;
                        else problem("fixed:" + result + "@" + local(current.pos()));
                        continue;
                    }
                    BlockPos returnInside = current.pos().getY() == origin.getY() + 3 && current.stand() == null
                        ? at(2, 1, 2) : null;
                    placing = new Place(current.item(), current.label(), current.pos(), current.stand(), false, returnInside).stayingOn(repairRoute);
                    Outcome begun = placing.start(body);
                    if (begun.failed() && current.stand() != null && current.label().equals("#minecraft:wooden_doors")) {
                        // Cannot get to the spot inside the doorway: hang the door from wherever she can.
                        problem("door-inside:" + begun.reason() + "@her" + local(body.getBlockPos()));
                        current = new Step(Kind.PLACE, current.pos(), current.item(), current.label(), null);
                        placing = new Place(current.item(), current.label(), current.pos(), null).stayingOn(repairRoute);
                        begun = placing.start(body);
                    }
                    if (begun.running()) return begun;
                    placing = null;
                    if (begun.status() == Outcome.Status.OK) placed++; else problem("place-start:" + begun.reason() + "@" + local(current.pos()));
                }
                case LAND -> {
                    landing = 0;
                    return Outcome.RUNNING;
                }
                case MOUNT -> {
                    Outcome walk = body.navigator.start(current.pos(), 0);
                    if (walk.failed()) {
                        var facts = finishFacts(world);
                        facts.addProperty("walk", walk.reason());
                        facts.addProperty("pillar", world.getBlockState(current.pos().down()).toString());
                        facts.addProperty("from", local(body.getBlockPos()) + " " + body.getBlockPos().toShortString());
                        if (problems.length() > 0) facts.addProperty("problems", problems.toString().trim());
                        return Outcome.fail("start", "could_not_climb_to_roof", facts);
                    }
                    if (walk.running()) return Outcome.RUNNING;
                }
            }
        }
        return finish(world);
    }

    private boolean placeHere(HerBody body) {
        var result = body.hands.placeInto(current.pos(), current.item());
        if (result.isAccepted() && !body.getWorld().getBlockState(current.pos()).isReplaceable()) { placed++; claimBed(body); return true; }
        return false;
    }

    /** Touch a new bed, as a player does by day: it becomes where she wakes up after dying. */
    private void claimBed(HerBody body) {
        if (body.getWorld().getBlockState(current.pos()).isIn(BlockTags.BEDS)) body.hands.use(current.pos());
    }

    @Override
    public Outcome tick(HerBody body) {
        if (underFloor(body)) return Outcome.fail("start", "under_floor", finishFacts(body.getWorld()));
        if (landing >= 0) {
            // Wait until she has dropped back to the floor and her head is out of the roof's last cell.
            if ((body.isOnGround() && body.getBlockY() <= current.pos().getY()) || ++landing > 40) { landing = -1; return next(body); }
            return Outcome.RUNNING;
        }
        if (failures > 12) return Outcome.fail("target", "too_many_failed_steps", finishFacts(body.getWorld()));
        if (digging) {
            Outcome step = body.hands.tickDig();
            if (step.running()) return step;
            digging = false;
            if (step.status() == Outcome.Status.OK) dug++; else problem("dig:" + step.reason() + "@" + local(current.pos()));
            return next(body);
        }
        if (placing != null) {
            Outcome step = placing.tick(body);
            if (step.running()) return step;
            placing = null;
            if (step.status() != Outcome.Status.OK && current.stand() != null && current.label().equals("#minecraft:wooden_doors")
                && world(body).getBlockState(current.pos()).isReplaceable()) {
                // The spot inside the doorway would not do: hang it from wherever she can, the wrong way round is still a door.
                problem("door-inside:" + step.reason() + "@her" + local(body.getBlockPos()));
                current = new Step(Kind.PLACE, current.pos(), current.item(), current.label(), null);
                placing = new Place(current.item(), current.label(), current.pos(), null).stayingOn(repairRoute);
                Outcome begun = placing.start(body);
                if (begun.running()) return begun;
                placing = null;
                step = begun;
            }
            if (step.status() == Outcome.Status.OK) { placed++; claimBed(body); } else problem("place:" + step.reason() + (step.facts() != null && step.facts().has("lastWalk") ? "/" + step.facts().get("lastWalk").getAsString() : "") + "@" + local(current.pos()) + "/her" + local(body.getBlockPos()));
            return next(body);
        }
        Outcome step = body.navigator.tick();
        if (step.running()) return step;
        if (step.failed()) {
            problem("walk:" + step.reason() + "@" + local(current.pos()));
            if (current.kind() == Kind.MOUNT) {
                var facts = finishFacts(body.getWorld());
                facts.addProperty("walk", step.reason());
                facts.addProperty("from", local(body.getBlockPos()));
                return Outcome.fail("start", "could_not_climb_to_roof", facts);
            }
            return next(body);
        }
        switch (current.kind()) {
            case DIG, PRUNE, RECLAIM_TABLE, CLEAR_BED -> {
                if (current.kind() == Kind.CLEAR_BED && (!canClearBed(body, current.pos())
                    || body.hands.visible(current.pos(), null) == null)) return next(body);
                if (current.kind() == Kind.RECLAIM_TABLE && !ownTableInDoor(body)) return next(body);
                if (current.kind() == Kind.PRUNE && !canPrune(body, current.pos())) return next(body);
                if (body.hands.startDig(current.pos(), true)) { digging = true; return Outcome.RUNNING; }
                problem("dig-start:" + body.hands.digRefusal + "@" + local(current.pos()));
            }
            case OPEN_BANK -> { if (openBank(body)) return Outcome.RUNNING; }
            case PLACE -> { if (!placeHere(body)) failures++; }
            default -> {}
        }
        return next(body);
    }

    /** Measured occupancy, independent of the number of placement attempts or previous interrupted runs. */
    public JsonObject liveProgress(ServerWorld world) {
        if (origin == null || facing == null) return null;
        int walls = 0, roof = 0;
        boolean rear = RearExit.doorway(world, at(2, 1, 4), facing);
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) {
            var tile = at(x, 3, z);
            if (!world.getChunkManager().isChunkLoaded(tile.getX() >> 4, tile.getZ() >> 4)) return null;
            if (solid(world, tile)) roof++;
            if ((x == 0 || x == 4 || z == 0 || z == 4) && !(x == 2 && z == 0))
                for (int y = 1; y <= 2; y++) if (x == 2 && z == 4 && rear || solid(world, at(x, y, z))) walls++;
        }
        var facts = new JsonObject();
        facts.addProperty("walls", walls);
        facts.addProperty("roof", roof);
        facts.addProperty("door", world.getBlockState(at(2, 1, 0)).isIn(BlockTags.WOODEN_DOORS));
        return facts;
    }

    private JsonObject finishFacts(ServerWorld world) {
        var facts = new JsonObject();
        facts.add("origin", Things.pos(origin));
        facts.addProperty("facing", facing.asString());
        facts.addProperty("placed", placed);
        facts.addProperty("dug", dug);
        facts.addProperty("remaining", buildingNeeded(world));
        facts.addProperty("hasDoor", world.getBlockState(at(2, 1, 0)).isIn(BlockTags.WOODEN_DOORS));
        if (problems.length() > 0) facts.addProperty("problems", problems.toString().trim());
        facts.add("door", Things.pos(at(2, 1, 0)));
        facts.add("bed", Things.pos(at(1, 1, 3)));
        // Something already stands where the chest or furnace goes (a table she set down before building around it):
        // name a free corner instead, never the door path or the middle where she stands.
        java.util.List<BlockPos> spare = new java.util.ArrayList<>(java.util.List.of(at(3, 1, 2), at(1, 1, 1), at(2, 1, 3)));
        spare.removeIf(cell -> !world.getBlockState(cell).isReplaceable());
        BlockPos chest = furnitureSpot(world, at(3, 1, 3), Blocks.CHEST, spare), furnace = furnitureSpot(world, at(3, 1, 1), Blocks.FURNACE, spare);
        facts.add("chest", Things.pos(chest));
        facts.add("craftingTable", Things.pos(world.getBlockState(at(3, 1, 1)).isOf(Blocks.CRAFTING_TABLE) ? at(3, 1, 1) : at(3, 1, 2)));
        facts.add("furnace", Things.pos(furnace));
        facts.add("inside", Things.pos(at(2, 1, 2)));
        facts.addProperty("hasBed", world.getBlockState(at(1, 1, 2)).isIn(BlockTags.BEDS));
        facts.addProperty("hasChest", world.getBlockState(chest).isOf(Blocks.CHEST));
        facts.addProperty("hasTable", world.getBlockState(at(3, 1, 2)).isOf(Blocks.CRAFTING_TABLE) || world.getBlockState(at(3, 1, 1)).isOf(Blocks.CRAFTING_TABLE));
        facts.addProperty("hasFurnace", world.getBlockState(furnace).isOf(Blocks.FURNACE));
        facts.add("houseBlocks", HomeScan.interior(world, origin, facing));
        return facts;
    }

    /** Where a piece of furniture goes: its own spot, unless something else already stands there. */
    private static BlockPos furnitureSpot(ServerWorld world, BlockPos usual, net.minecraft.block.Block piece, java.util.List<BlockPos> spare) {
        BlockState there = world.getBlockState(usual);
        if (there.isOf(piece) || there.isReplaceable() || spare.isEmpty()) return usual;
        return spare.remove(0);
    }

    private Outcome finish(ServerWorld world) {
        var facts = finishFacts(world);
        int holes = 0, floorHoles = 0;
        StringBuilder where = new StringBuilder();
        boolean rear = RearExit.doorway(world, at(2, 1, 4), facing);
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) {
            var floor = at(x, 0, z);
            if (!solid(world, floor) && !world.getBlockState(floor).isOf(Blocks.DIRT_PATH)) {
                holes++;
                floorHoles++;
                where.append(x).append(",0,").append(z).append(' ');
            }
            if (!solid(world, at(x, 3, z))) { holes++; where.append(x).append(',').append(3).append(',').append(z).append(' '); }
            boolean wall = x == 0 || x == 4 || z == 0 || z == 4;
            for (int y = 1; y <= 2; y++) if (wall && !(x == 2 && (z == 0 || z == 4 && rear)) && !solid(world, at(x, y, z))) { holes++; where.append(x).append(',').append(y).append(',').append(z).append(' '); }
        }
        facts.addProperty("holes", holes);
        facts.addProperty("floorHoles", floorHoles);
        if (holes > 0) facts.addProperty("holeCells", where.toString().trim());
        facts.addProperty("failures", failures);
        if (problems.length() > 0) facts.addProperty("problems", problems.toString().trim());
        var lower = world.getBlockState(at(2, 1, 0));
        var upper = world.getBlockState(at(2, 2, 0));
        boolean door = lower.isIn(BlockTags.WOODEN_DOORS) && upper.isOf(lower.getBlock())
            && lower.get(DoorBlock.HALF) == DoubleBlockHalf.LOWER && upper.get(DoorBlock.HALF) == DoubleBlockHalf.UPPER;
        // A gap or two in a wall still makes a home, as long as none is two blocks tall (nothing can walk in);
        // the roof must be whole.
        int roofHoles = 0, doorways = 0;
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) {
            if (!solid(world, at(x, 3, z))) roofHoles++;
            boolean wall = x == 0 || x == 4 || z == 0 || z == 4;
            if (wall && !(x == 2 && (z == 0 || z == 4 && rear)) && !solid(world, at(x, 1, z)) && !solid(world, at(x, 2, z))) doorways++;
        }
        boolean homely = floorHoles == 0 && roofHoles == 0 && doorways == 0 && holes <= 2;
        // Nothing placed or dug: it was already as it is now, so this was no progress.
        if (homely && door) OwnerBlocks.builtHome(at(0, -1, -2), at(4, 3, 4));
        return homely && door ? Outcome.ok(placed + dug > 0, facts) : Outcome.fail("target", "unfinished", facts);
    }

    /** Hut-local coordinates of any position, for reports. */
    private String local(BlockPos pos) {
        var cell = HomeScan.local(origin, facing, pos);
        return cell.getX() + "," + cell.getY() + "," + cell.getZ();
    }

    private static ServerWorld world(HerBody body) { return body.getWorld(); }

    static boolean isBlockItem(ItemStack stack) { return stack.getItem() instanceof BlockItem; }
    static boolean standable(ServerWorld world, BlockPos pos) { return Navigator.canStand(world, pos); }
}
