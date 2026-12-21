package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.function.Predicate;
import net.minecraft.item.ItemStack;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;

/** Put one block from her inventory into a cell, from a spot where she can see a face to click. */
public final class Place implements Skill {
    private final Predicate<ItemStack> item;
    private final String label;
    private final BlockPos cell;
    private int attempts;
    private final java.util.Set<BlockPos> triedStands = new java.util.HashSet<>();
    private BlockPos stand;
    private int settle;
    private String lastWalk = "";

    private final BlockPos fixedStand;
    private final boolean onTop;
    private final BlockPos returnInside;
    private Predicate<BlockPos> allowed;

    Place stayingOn(Predicate<BlockPos> allowed) {
        this.allowed = allowed;
        return this;
    }

    public Place(Predicate<ItemStack> item, String label, BlockPos cell) {
        this(item, label, cell, null);
    }

    /** With {@code fixedStand}, she places from exactly there, e.g. inside a doorway so the door faces out. */
    public Place(Predicate<ItemStack> item, String label, BlockPos cell, BlockPos fixedStand) {
        this(item, label, cell, fixedStand, false);
    }

    Place(Predicate<ItemStack> item, String label, BlockPos cell, BlockPos fixedStand, boolean onTop) {
        this(item, label, cell, fixedStand, onTop, null);
    }

    Place(Predicate<ItemStack> item, String label, BlockPos cell, BlockPos fixedStand, boolean onTop, BlockPos returnInside) {
        this.item = item;
        this.label = label;
        this.cell = cell.toImmutable();
        this.fixedStand = fixedStand == null ? null : fixedStand.toImmutable();
        this.onTop = onTop;
        this.returnInside = returnInside;
    }

    @Override public String name() { return "place"; }

    @Override
    public Outcome start(HerBody body) {
        var world = body.getWorld();
        if (body.hands.count(item) == 0) return Outcome.material(label, 1, 0);
        if (!world.getBlockState(cell).isReplaceable()) {
            var facts = new JsonObject();
            facts.addProperty("block", Things.id(world.getBlockState(cell).getBlock()));
            return Outcome.fail("target", "cell_occupied", facts);
        }
        return approach(body);
    }

    private Outcome approach(HerBody body) {
        if (++attempts > 8) { var facts = new JsonObject(); facts.addProperty("lastWalk", lastWalk); return Outcome.fail("target", "no_place_to_stand", facts); }
        var world = body.getWorld();
        if (fixedStand != null) {
            if (attempts > 2) return Outcome.fail("target", "no_place_to_stand");
            stand = fixedStand;
            settle = 0;
            Outcome walk = body.navigator.startPlacement(fixedStand, allowed);
            if (walk.failed()) { lastWalk = walk.reason(); return Outcome.fail("target", "no_place_to_stand"); }
            return Outcome.RUNNING;
        }
        record Candidate(BlockPos pos, double score) {}
        java.util.List<Candidate> candidates = new java.util.ArrayList<>();
        for (BlockPos spot : BlockPos.iterate(cell.add(-3, -2, -3), cell.add(3, 1, 3))) {
            if (spot.equals(cell) || spot.up().equals(cell)) continue;
            if (triedStands.contains(spot) || allowed != null && !allowed.test(spot) || !Navigator.canStand(world, spot)) continue;
            double eyes = spot.toCenterPos().add(0, 1.12, 0).squaredDistanceTo(cell.toCenterPos());
            // The adjacent step can be the only view of a porch lamp. A
            // minimum eye distance would reject it and overhead eaves alike.
            // Exclude feet and head above and recheck her real box at put().
            if (eyes > 4.2 * 4.2) continue;
            // Prefer standing at the cell's own level or just below: clear sight of its faces, and no climbing.
            int rise = spot.getY() - cell.getY();
            double score = spot.getSquaredDistance(body.getBlockPos()) + (rise > 0 ? 40 * rise : 0) + (rise < -1 ? 10 : 0);
            candidates.add(new Candidate(spot.toImmutable(), score));
        }
        candidates.sort(java.util.Comparator.comparingDouble(Candidate::score));
        BlockPos best = null;
        int checked = 0;
        for (Candidate candidate : candidates) {
            if (++checked > 40) break;
            if (seesSupport(body, candidate.pos())) { best = candidate.pos(); break; }
            triedStands.add(candidate.pos());
        }
        // During a repair the roof may have plenty of room, but no way
        // up. Try the river bank before using eight attempts on the roof.
        if (returnInside != null && (best == null || best.getY() > cell.getY())
                && body.getBlockPos().getY() < cell.getY()) {
            var bank = lowerStand(body);
            if (bank != null) best = bank;
        } else if (best == null && !onTop) best = lowerStand(body);
        if (best == null) {
            var facts = new JsonObject();
            facts.addProperty("tried", triedStands.size());
            facts.addProperty("lastWalk", lastWalk);
            return Outcome.fail("target", "no_place_to_stand", facts);
        }
        triedStands.add(best);
        stand = best;
        settle = 0;
        Outcome walk = body.navigator.startPlacement(best, allowed);
        if (walk.failed()) { lastWalk = walk.reason(); return approach(body); }
        return walk.running() ? walk : put(body);
    }

    /** A post blocks the centre of both adjacent faces. From ground level
     * outside the deck, an upper corner may still be within reach. Sample
     * the actual click points only after ordinary stances fail. */
    private BlockPos lowerStand(HerBody body) {
        var world = body.getWorld();
        BlockPos best = null;
        double distance = Double.POSITIVE_INFINITY;
        if (returnInside != null && (!world.isDay() || world.isThundering() || !Things.threats(body, 16).isEmpty())) return null;
        int bottom = returnInside == null ? -3 : -4;
        for (var spot : BlockPos.iterate(cell.add(-3, bottom, -3), cell.add(3, -3, 3))) {
            double cost = spot.getSquaredDistance(body.getBlockPos());
            if (cost >= distance || triedStands.contains(spot) || allowed != null && !allowed.test(spot) || !Navigator.canStand(world, spot)
                    || !world.getFluidState(spot).isEmpty()) continue;
            var eyes = net.minecraft.util.math.Vec3d.ofBottomCenter(spot).add(0, body.getStandingEyeHeight(), 0);
            if (eyes.squaredDistanceTo(cell.toCenterPos()) > 4.2 * 4.2) continue;
            for (var side : net.minecraft.util.math.Direction.Type.HORIZONTAL) {
                var support = cell.offset(side);
                var state = world.getBlockState(support);
                if (state.isReplaceable() || state.getCollisionShape(world, support).isEmpty()
                        || body.hands.visibleFrom(eyes, support, side.getOpposite()) == null) continue;
                if (returnInside != null && !Navigator.reachesKnown(world, spot.toImmutable(), returnInside, 0, 640)) break;
                best = spot.toImmutable();
                distance = cost;
                break;
            }
        }
        return best;
    }

    /** Whether, standing at {@code spot}, she would see a face of a block next to the cell to click on. */
    private boolean seesSupport(HerBody body, BlockPos spot) {
        var world = body.getWorld();
        var eyes = net.minecraft.util.math.Vec3d.ofBottomCenter(spot).add(0, body.getStandingEyeHeight(), 0);
        if (onTop) return body.hands.visibleFrom(eyes, cell.down(), net.minecraft.util.math.Direction.UP) != null;
        var inCell = world.getBlockState(cell);
        if (!inCell.isAir() && inCell.isReplaceable() && !inCell.getOutlineShape(world, cell).isEmpty()) {
            var centre = inCell.getOutlineShape(world, cell).getBoundingBox().getCenter().add(net.minecraft.util.math.Vec3d.of(cell));
            if (centre.squaredDistanceTo(eyes) <= 4.5 * 4.5) {
                var hit = world.raycast(new net.minecraft.world.RaycastContext(eyes, centre, net.minecraft.world.RaycastContext.ShapeType.OUTLINE,
                    net.minecraft.world.RaycastContext.FluidHandling.NONE, body));
                if (hit.getType() == net.minecraft.util.hit.HitResult.Type.BLOCK && hit.getBlockPos().equals(cell)) return true;
            }
        }
        for (net.minecraft.util.math.Direction toward : net.minecraft.util.math.Direction.values()) {
            BlockPos support = cell.offset(toward);
            var state = world.getBlockState(support);
            if (state.isAir() || state.isReplaceable() || state.getCollisionShape(world, support).isEmpty()) continue;
            var face = toward.getOpposite();
            var point = net.minecraft.util.math.Vec3d.ofCenter(support).add(face.getOffsetX() * 0.499, face.getOffsetY() * 0.499, face.getOffsetZ() * 0.499);
            if (point.squaredDistanceTo(eyes) > 4.5 * 4.5) continue;
            var hit = world.raycast(new net.minecraft.world.RaycastContext(eyes, point.add(point.subtract(eyes).normalize().multiply(0.01)),
                net.minecraft.world.RaycastContext.ShapeType.OUTLINE, net.minecraft.world.RaycastContext.FluidHandling.NONE, body));
            if (hit.getType() == net.minecraft.util.hit.HitResult.Type.BLOCK && hit.getBlockPos().equals(support) && hit.getSide() == face) return true;
        }
        return false;
    }

    @Override
    public Outcome tick(HerBody body) {
        if (body.navigator.active()) {
            Outcome step = body.navigator.tick();
            if (step.running()) return step;
            if (step.failed()) { lastWalk = step.reason(); return approach(body); }
        }
        // Step onto the middle of the spot, so her body is clear of the cell before placing.
        var centre = net.minecraft.util.math.Vec3d.ofBottomCenter(stand);
        var offset = centre.subtract(body.getPos());
        if (Math.hypot(offset.x, offset.z) > 0.12 && ++settle < 15) {
            body.look((float) Math.toDegrees(Math.atan2(-offset.x, offset.z)), 0);
            body.setMovement(0.35f, 0, false, false, false);
            return Outcome.RUNNING;
        }
        body.stopMovement();
        return put(body);
    }

    private Outcome put(HerBody body) {
        if (body.getBoundingBox().intersects(new Box(cell))) return approach(body);
        var result = body.hands.placeInto(cell, item, onTop);
        var world = body.getWorld();
        if (result.isAccepted() && !world.getBlockState(cell).isReplaceable()) {
            var facts = new JsonObject();
            facts.add("at", Things.pos(cell));
            facts.addProperty("block", Things.id(world.getBlockState(cell).getBlock()));
            return Outcome.ok(true, facts);
        }
        return approach(body);
    }
}
