package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.DoorBlock;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.World;

/** Inspect the actual house, then build one phase from the contents of her backpack.
 * A cancelled, damaged or reloaded project resumes from the first missing part. */
public final class Renovate implements Skill {
    private final BlockPos origin;
    private final Direction facing;
    private final String style;
    private final int phase;
    private final String wing;
    private final int span;
    private final boolean reserveBed;
    private HomeDesign design;
    private Place placing;
    private HomeDesign.Part current;
    private int before, placed, elapsed;
    private String issue;
    private JsonObject lastApproach;
    private BlockPos obstacle;
    private BlockPos trimming;
    private boolean digging;
    private final java.util.Set<BlockPos> tried = new java.util.HashSet<>();
    private final java.util.Set<BlockPos> clearance = new java.util.HashSet<>();

    public Renovate(BlockPos origin, Direction facing, String style, int phase, String wing, int span) {
        this(origin, facing, style, phase, wing, span, false);
    }

    public Renovate(BlockPos origin, Direction facing, String style, int phase, String wing, int span, boolean reserveBed) {
        this.reserveBed = reserveBed && (phase == 2 || phase == 3);
        this.origin = origin.toImmutable();
        this.facing = facing;
        this.style = style;
        this.phase = phase;
        this.wing = wing;
        this.span = span;
    }

    @Override public String name() { return "renovate"; }
    public int changes() { return placed; }

    private boolean intact(ServerWorld world) {
        return intact(world, design, facing, reserveBed);
    }

    static boolean enclosed(ServerWorld world, HomeDesign design, Direction facing) {
        if (!OwnerBlocks.coversHome(design.at(0, -1, -2), design.at(4, 3, 4))) return false;
        for (int x = 0; x <= 4; x++) for (int z = 0; z <= 4; z++) for (int y = 0; y <= 3; y++) {
            BlockPos pos = design.at(x, y, z);
            if (OwnerBlocks.isOwners(pos)) return false;
            BlockState state = world.getBlockState(pos);
            if (y == 0 || y == 3) {
                if (!state.isSolidBlock(world, pos) || !state.getFluidState().isEmpty()) return false;
            } else if (x == 2 && z == 0) {
                if (!state.isIn(BlockTags.WOODEN_DOORS) || state.get(DoorBlock.HALF) !=
                    (y == 1 ? DoubleBlockHalf.LOWER : DoubleBlockHalf.UPPER)) return false;
            } else if ((x == 0 || x == 4 || z == 0 || z == 4) && !state.isSolidBlock(world, pos)
                && !(x == 2 && z == 4 && RearExit.doorway(world, design.at(2, 1, 4), facing))) return false;
        }
        return true;
    }

    static boolean intact(ServerWorld world, HomeDesign design, Direction facing, boolean reserveBed) {
        if (!enclosed(world, design, facing)) return false;
        var foot = world.getBlockState(design.at(1, 1, 2));
        var head = world.getBlockState(design.at(1, 1, 3));
        if (foot.isIn(BlockTags.BEDS) && head.isIn(BlockTags.BEDS)) return true;
        // In a long search for wool only the exterior may improve. Both
        // original bed cells must still be empty and all workstations real.
        if (!reserveBed || !foot.isAir() || !head.isAir()) return false;
        boolean furnace = false, table = false, chest = false;
        for (int x = 1; x <= 3; x++) for (int z = 1; z <= 3; z++) {
            var state = world.getBlockState(design.at(x, 1, z));
            furnace |= state.isOf(Blocks.FURNACE);
            table |= state.isOf(Blocks.CRAFTING_TABLE);
            chest |= state.isOf(Blocks.CHEST);
        }
        return furnace && table && chest;
    }

    private boolean allowed(HerBody body, BlockPos pos, Predicate<BlockPos> outside) {
        var world = body.getWorld();
        if (!world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4)
            || !world.isInBuildLimit(pos) || !world.getWorldBorder().contains(pos)
            || !world.canEntityModifyAt(body, pos) || !outside.test(pos) || OwnerBlocks.isOwners(pos)) return false;
        for (Direction side : Direction.Type.HORIZONTAL) {
            BlockPos next = pos.offset(side);
            if (!world.getChunkManager().isChunkLoaded(next.getX() >> 4, next.getZ() >> 4)) return false;
            var state = world.getBlockState(next);
            if ((state.isOf(Blocks.BEE_NEST) || state.isOf(Blocks.BEEHIVE))
                && state.get(net.minecraft.state.property.Properties.HORIZONTAL_FACING) == side.getOpposite())
                return false;
        }
        return true;
    }

    private boolean room(ServerWorld world, BlockPos pos) {
        var state = world.getBlockState(pos);
        return state.isReplaceable() && !state.hasBlockEntity() && state.getFluidState().isEmpty()
            && !state.isIn(BlockTags.CROPS) && !state.isIn(BlockTags.SAPLINGS)
            && !world.getBlockState(pos.down()).isOf(Blocks.FARMLAND);
    }

    /** A one-block drift on a firm bank is not a foundation. Only clear it in
     * the footprint of a front post, never over a drop or near player builds. */
    private boolean canTrim(HerBody body, BlockPos pos) {
        if (BuildHut.canPrune(body, pos)) return true;
        var world = body.getWorld();
        if (!world.getBlockState(pos).isOf(Blocks.POWDER_SNOW)) return false;
        var cell = HomeScan.local(origin, facing, pos);
        if (cell.getY() != 1 || (cell.getX() != 0 && cell.getX() != 4)
            || (cell.getZ() != -1 && cell.getZ() != -2)) return false;
        var base = world.getBlockState(pos.down());
        return base.isFullCube(world, pos.down()) && !base.hasBlockEntity() && base.getFluidState().isEmpty()
            && !OwnerBlocks.nearPlacement(pos) && !Things.couldFlood(world, pos);
    }

    private boolean clear(HerBody body, HomeDesign plan) {
        var world = body.getWorld();
        var outside = PlanService.gatheringArea(body);
        for (var part : plan.parts) {
            var pos = part.pos();
            if (!allowed(body, pos, outside) || !part.present(world) && !room(world, pos) && !canTrim(body, pos)) {
                obstacle = pos;
                return false;
            }
            if (part.phase() == 2 && part.material() == HomeDesign.Material.TABLE
                && (!part.present(world) || !room(world, pos.up()) || !allowed(body, pos.up(), outside))) {
                obstacle = pos;
                return false;
            }
            if (part.footing() && pos.getY() == origin.getY() - 2
                && !world.getBlockState(pos.down()).isFullCube(world, pos.down())) {
                obstacle = pos.down();
                return false;
            }
            if (part.phase() == 4 && pos.getY() == origin.getY() + 1) {
                for (int rise = 1; rise <= 2; rise++) {
                    var head = pos.up(rise);
                    if (!room(world, head) && plan.parts.stream().noneMatch(p -> p.pos().equals(head) && p.present(world))
                            && !(phase == 4 && OwnerBlocks.inHome(head) && !OwnerBlocks.isOwners(head)
                                && plan.granary().stream().anyMatch(p -> p.pos().equals(head) && p.present(world)))) {
                        obstacle = head;
                        return false;
                    }
                }
            }
        }
        if (plan.span == 1) {
            boolean access = false;
            for (int along : new int[]{1, 2}) for (int y = 1; y <= 3; y++) {
                var step = plan.deckAt(2, y, along);
                if (Navigator.canStand(world, step) && world.getFluidState(step).isEmpty()
                    && (y < 3 || room(world, plan.deckAt(1, 4, along)))) access = true;
            }
            if (!access) {
                obstacle = plan.deckAt(2, 2, 2);
                return false;
            }
        }
        obstacle = null;
        return true;
    }

    private HomeDesign plan(HerBody body, String side, int size) {
        var world = body.getWorld();
        HomeDesign result = new HomeDesign(origin, facing, style, side, size);
        result.porch(world);
        if (phase >= 3) result.roof();
        if (phase >= 4 && !side.isEmpty()) result.workshop(world);
        if (phase == 5) result.parts.addAll(result.granary());
        if (style.equals("terrace")) result.localClay(world, body.hands.count(HomeDesign.Material.CLAY.item),
            body.hands.count(HomeDesign.Material.STONE.item), body.hands.count(HomeDesign.Material.LOG.item),
            body.hands.count(HomeDesign.Material.PLANK.item));
        return result;
    }

    private boolean chooseWing(HerBody body) {
        var world = body.getWorld();
        boolean rear = RearExit.doorway(world, design.at(2, 1, 4), facing);
        if (!wing.isEmpty()) {
            if (rear && wing.equals("back")) return false;
            design = plan(body, wing, span);
            return clear(body, design);
        }
        for (int width = style.equals("terrace") ? 2 : style.equals("gable") ? 3 : 4; width >= 1; width--) {
            for (String side : List.of("right", "left", "back")) {
                if (rear && side.equals("back")) continue;
                HomeDesign candidate = plan(body, side, width);
                if (clear(body, candidate)) {
                    design = candidate;
                    return true;
                }
            }
        }
        return false;
    }

    private EnumMap<HomeDesign.Material, Integer> remaining(ServerWorld world) {
        var needs = new EnumMap<HomeDesign.Material, Integer>(HomeDesign.Material.class);
        for (var part : design.parts) if (!part.present(world)) needs.merge(part.material(), 1, Integer::sum);
        return needs;
    }

    private int measured(ServerWorld world) {
        if (!intact(world)) return 0;
        int stage = phase == 4 && design.span == 0 ? 3 : phase;
        for (var part : design.parts) if (!part.present(world)) stage = Math.min(stage, part.phase() - 1);
        return stage;
    }

    private JsonObject facts(ServerWorld world) {
        var result = new JsonObject();
        result.add("site", Things.pos(origin));
        result.addProperty("style", style);
        result.addProperty("target", phase);
        result.addProperty("stage", measured(world));
        result.addProperty("placed", placed);
        result.addProperty("total", design.parts.size());
        result.addProperty("wing", design.wing);
        result.addProperty("span", design.span);
        result.addProperty("width", design.width());
        result.addProperty("depth", design.depth());
        var missing = new JsonObject();
        remaining(world).forEach((kind, count) -> missing.addProperty(kind.name().toLowerCase(Locale.ROOT), count));
        result.add("needs", missing);
        if (result.get("stage").getAsInt() > 0) {
            result.add("houseBlocks", HomeScan.interior(world, origin, facing));
            result.add("additions", HomeScan.additions(world, origin, facing, design));
        }
        if (issue != null) result.addProperty("detail", issue);
        if (obstacle != null) result.add("obstacle", Things.pos(obstacle));
        return result;
    }

    private Outcome blocked(HerBody body, String reason) {
        issue = reason;
        var details = facts(body.getWorld());
        if ("no_place_to_stand".equals(reason)) {
            details.add("feet", Things.pos(body.getBlockPos()));
            details.addProperty("clearance", clearance.size());
            if (trimming != null) details.add("trimming", Things.pos(trimming));
            if (lastApproach != null) details.add("approach", lastApproach);
        }
        return Outcome.fail("target", reason, details);
    }

    @Override public Outcome start(HerBody body) {
        if (facing == null || !facing.getAxis().isHorizontal() || !List.of("gable", "hip", "terrace").contains(style)
            || style.equals("terrace") && span > 2
            || phase < 2 || phase > 5 || phase == 5 && span < 2 || (wing.isEmpty() ? span != 0
                : phase < 4 || !List.of("right", "left", "back").contains(wing) || span < 1 || span > 4))
            return Outcome.fail("target", "invalid_home_design");
        var world = body.getWorld();
        if (!world.getRegistryKey().equals(World.OVERWORLD) || !origin.isWithinDistance(body.getBlockPos(), 16)
            || body.interactionManager.getGameMode() != net.minecraft.world.GameMode.SURVIVAL)
            return Outcome.fail("target", "not_at_home");
        design = phase == 5 ? plan(body, wing, span) : plan(body, "", 0);
        if (!intact(world)) return blocked(body, "check_original_hut");
        if (phase == 5 && !OwnerBlocks.coversHome(design.min(), design.max()))
            return blocked(body, "earlier_phase_missing");
        if (!clear(body, design)) return blocked(body, "addition_obstructed");
        if (measured(world) < phase - 1) return blocked(body, "earlier_phase_missing");
        if (phase == 4 && !chooseWing(body)) return blocked(body, "no_room_for_workshop");
        var needs = remaining(world);
        for (var entry : needs.entrySet()) {
            if (body.hands.count(entry.getKey().item) < entry.getValue())
                return Outcome.fail("material", "renovation_supplies", facts(world));
        }
        if (phase >= 3) OwnerBlocks.builtHome(design.min(), design.max());
        return next(body);
    }

    private Outcome next(HerBody body) {
        var world = body.getWorld();
        for (var part : design.parts) {
            if (part.present(world)) continue;
            if (current != part) lastApproach = null;
            current = part;
            obstacle = part.pos();
            if (part.phase() == 2 && part.material() == HomeDesign.Material.TABLE)
                return blocked(body, "house_changed");
            // The last course of a porch post can be sealed on all six faces
            // by the canopy. Clear only the leaf in the future lamp cell first.
            var front = obstacle.offset(facing);
            boolean behindLamp = part.phase() == 2 && (part.material() == HomeDesign.Material.LOG
                || part.material() == HomeDesign.Material.CLAY)
                && obstacle.getY() == origin.getY() + 3 && BuildHut.canPrune(body, front);
            if (behindLamp || canTrim(body, obstacle)) {
                trimming = behindLamp ? front : obstacle;
                obstacle = trimming;
                tried.clear();
                return trim(body);
            }
            before = body.hands.count(part.material().item);
            if (before < 1) return Outcome.fail("material", "renovation_supplies", facts(world));
            if (!safeNow(body)) return blocked(body, "addition_obstructed");
            boolean onTop = part.material() == HomeDesign.Material.SLAB || part.material() == HomeDesign.Material.LIGHT;
            placing = new Place(part.material().item, part.material().name(), part.pos(), null, onTop);
            var result = placing.start(body);
            if (result.running()) return result;
            return afterPlacement(body, result);
        }
        obstacle = null;
        if (!intact(world) || !clear(body, design) || measured(world) != phase) return blocked(body, "house_changed");
        return Outcome.ok(placed > 0, facts(world));
    }

    /** A ridge can be clear but out of reach because the jump from the first
     * bench hits a leaf. Use the cheaper of the two complete stair routes. */
    private BlockPos porchLeaf(HerBody body, Predicate<BlockPos> outside) {
        if (body.getBlockY() >= origin.getY() + 4) return null;
        var world = body.getWorld();
        int best = 9 - clearance.size();
        BlockPos next = null;
        routes: for (int x : new int[]{0, 4}) {
            int inner = x == 0 ? 1 : 3;
            var seat = design.at(inner, 1, -2);
            if (!world.getBlockState(seat).isFullCube(world, seat)) continue;
            int cost = 0;
            BlockPos first = null;
            for (var cell : List.of(design.at(inner, 4, -2),
                design.at(x, 4, -2), design.at(x, 5, -2),
                design.at(x, 4, -1), design.at(x, 5, -1),
                design.at(x, 4, 0), design.at(x, 5, 0))) {
                var state = world.getBlockState(cell);
                if (state.getCollisionShape(world, cell).isEmpty() && state.getFluidState().isEmpty()) continue;
                if (clearance.contains(cell) || !BuildHut.canPrune(body, cell) || !allowed(body, cell, outside))
                    continue routes;
                if (first == null) first = cell;
                cost++;
            }
            if (cost < best) { next = first; best = cost; }
        }
        return next;
    }

    /** After placement fails, check the porch ascent, then the roof around the
     * target. Never cut trunks or persistent leaves. */
    private Outcome openRoofAccess(HerBody body) {
        var target = current.pos();
        obstacle = target;
        if (current.phase() < 3 || target.getY() < origin.getY() + 4 || clearance.size() >= 8)
            return blocked(body, "no_place_to_stand");
        var outside = PlanService.gatheringArea(body);
        BlockPos candidate = porchLeaf(body, outside);
        double best = Double.POSITIVE_INFINITY;
        if (candidate == null) for (var cell : BlockPos.iterate(target.add(-2, 0, -2), target.add(2, 1, 2))) {
            if (cell.equals(target) || clearance.contains(cell)) continue;
            if (!design.overRoof(cell) || !BuildHut.canPrune(body, cell) || !allowed(body, cell, outside)) continue;
            double cost = cell.getSquaredDistance(target) + (body.hands.visible(cell, null) == null ? 2 : 0);
            if (cost < best) { best = cost; candidate = cell.toImmutable(); }
        }
        if (candidate == null) return blocked(body, "no_place_to_stand");
        clearance.add(candidate);
        body.navigator.cancel();
        tried.clear();
        trimming = obstacle = candidate;
        return Outcome.RUNNING;
    }

    /** Recheck permission and terrain on arrival, including after a detour. */
    private Outcome trim(HerBody body) {
        var world = body.getWorld();
        if (room(world, trimming)) {
            body.navigator.cancel();
            if (digging) body.hands.cancelDig();
            digging = false;
            trimming = null;
            return Outcome.RUNNING;
        }
        if (!allowed(body, trimming, PlanService.gatheringArea(body)) || !canTrim(body, trimming))
            return blocked(body, "addition_obstructed");
        if (digging) {
            var result = body.hands.tickDig();
            if (!result.running()) digging = false;
            return Outcome.RUNNING;
        }
        if (body.navigator.active() && body.navigator.tick().running()) return Outcome.RUNNING;
        if (body.hands.visible(trimming, null) != null && body.hands.startDig(trimming, true)) {
            digging = true;
            return Outcome.RUNNING;
        }
        if (tried.size() >= 8) return openRoofAccess(body);
        BlockPos stand = null;
        double best = Double.POSITIVE_INFINITY;
        for (var spot : BlockPos.iterate(trimming.add(-3, -3, -3), trimming.add(3, 1, 3))) {
            var eyes = Vec3d.ofBottomCenter(spot).add(0, body.getStandingEyeHeight(), 0);
            double away = body.getBlockPos().getSquaredDistance(spot);
            if (away >= best || tried.contains(spot) || !Navigator.canStand(world, spot)
                || eyes.squaredDistanceTo(trimming.toCenterPos()) > 16
                || body.hands.visibleFrom(eyes, trimming, null) == null) continue;
            best = away;
            stand = spot.toImmutable();
        }
        if (stand == null) return openRoofAccess(body);
        tried.add(stand);
        body.navigator.start(stand, 0);
        return Outcome.RUNNING;
    }

    private boolean safeNow(HerBody body) {
        return allowed(body, current.pos(), PlanService.gatheringArea(body)) && room(body.getWorld(), current.pos())
            && OwnerBlocks.coversHome(design.at(0, -1, -2), design.at(4, 3, 4));
    }

    private Outcome afterPlacement(HerBody body, Outcome result) {
        placing = null;
        if (result.failed() && "no_place_to_stand".equals(result.reason())) {
            lastApproach = result.facts();
            return openRoofAccess(body);
        }
        if (result.failed()) return blocked(body, result.reason());
        if (!current.present(body.getWorld()) || body.hands.count(current.material().item) != before - 1)
            return blocked(body, "placement_unverified");
        placed++;
        // At most one successful placement per server tick. Re-survey the next cell on the next tick.
        return Outcome.RUNNING;
    }

    @Override public Outcome tick(HerBody body) {
        if (++elapsed > 3600) return blocked(body, "resume_later");
        if (trimming != null) return trim(body);
        if (placing == null) return next(body);
        if (!safeNow(body)) return blocked(body, "addition_obstructed");
        var result = placing.tick(body);
        return result.running() ? result : afterPlacement(body, result);
    }
}
