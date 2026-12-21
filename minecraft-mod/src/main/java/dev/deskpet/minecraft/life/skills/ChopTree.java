package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.function.Predicate;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import net.minecraft.block.Block;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;

/**
 * Fell one natural tree: walk to its trunk, cut every log she can reach, pick up the wood,
 * and plant a sapling where it stood.
 */
public final class ChopTree implements Skill {
    private enum Phase { WALK, REPOSITION, CUT, COLLECT, REPLANT }
    private final int radius;
    private final ArrayDeque<BlockPos> candidates = new ArrayDeque<>();
    private int tried;
    private Phase phase;
    private BlockPos base;
    private Block species;
    private List<BlockPos> logs = new ArrayList<>();
    private BlockPos cutting;
    private Collect collect;
    private int cut;
    private int logsBefore;
    private int repositions;

    private final String log;
    private Predicate<BlockPos> canGather;
    private BlockPos trailTree;

    public ChopTree(int radius) { this(radius, null); }

    public ChopTree(int radius, String log) {
        this.log = log;
        this.radius = Math.max(4, Math.min(48, radius));
    }

    /** On a wool trip take only the small tree actually seen. Losing it
     * must not trigger the usual search for a second tree further away. */
    public static ChopTree onTrail(BlockPos pos) {
        ChopTree skill = new ChopTree(16);
        skill.trailTree = java.util.Objects.requireNonNull(pos).toImmutable();
        return skill;
    }

    private static boolean smallTree(HerBody body, BlockPos pos, Predicate<BlockPos> outside) {
        var world = body.getWorld();
        if (body.getBlockPos().getSquaredDistance(pos) > 16 * 16 || Math.abs(body.getBlockY() - pos.getY()) > 3
            || !world.isRegionLoaded(pos.add(-2, -1, -2), pos.add(2, 7, 2))
            || !world.getBlockState(pos.down()).isIn(BlockTags.DIRT) || OwnerBlocks.nearHome(pos, 5)
            || !Things.exposed(world, pos) || Things.nearFluid(world, pos)) return false;
        int height = Things.surfaceY(world, pos.getX(), pos.getZ()) - pos.getY();
        if (height < 3 || height > 5) return false;
        for (var cell : BlockPos.iterate(pos.add(-1, 0, -1), pos.add(1, height, 1))) {
            boolean trunk = cell.getX() == pos.getX() && cell.getZ() == pos.getZ() && cell.getY() < pos.getY() + height;
            if (world.getBlockState(cell).isIn(BlockTags.LOGS) != trunk || OwnerBlocks.isKept(cell)
                || !outside.test(cell) || trunk && OwnerBlocks.nearPlacement(cell)) return false;
        }
        return Things.naturalTreeBase(world, pos);
    }

    public static BlockPos nearbyTrailTree(HerBody body) {
        var world = body.getWorld();
        var here = body.getBlockPos();
        var outside = PlanService.gatheringArea(body);
        BlockPos best = null;
        double range = 16 * 16 + 1;
        for (int i = -16; i <= 16; i++) for (int j = -16; j <= 16; j++) {
            int x = here.getX() + i, z = here.getZ() + j;
            if (i * i + j * j >= range || !world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            int y = Things.surfaceY(world, x, z) - 1;
            if (y < here.getY() - 1 || y > here.getY() + 7) continue;
            var top = new BlockPos(x, y, z);
            if (!world.getBlockState(top).isIn(BlockTags.LOGS)) continue;
            var root = top;
            while (root.getY() > y - 4 && world.getBlockState(root.down()).isIn(BlockTags.LOGS)) root = root.down();
            double distance = here.getSquaredDistance(root);
            if (distance < range && smallTree(body, root, outside)) {
                best = root;
                range = distance;
            }
        }
        return best;
    }

    @Override public String name() { return "chop_tree"; }

    @Override
    public Outcome start(HerBody body) {
        canGather = PlanService.gatheringArea(body);
        logsBefore = body.hands.count(stack -> stack.isIn(ItemTags.LOGS));
        if (trailTree != null) {
            if (smallTree(body, trailTree, canGather)) candidates.add(trailTree);
            return pickTree(body);
        }
        var world = body.getWorld();
        // Take one bounded snapshot. Re-scanning after each failed walk used to
        // add every trunk in a swamp before the brain could try another route.
        candidates.addAll(Things.find(world, body.getBlockPos(), radius, 10, 14, state -> state.isIn(BlockTags.LOGS)
            && (log == null || log.equals(Things.id(state.getBlock()))),
            pos -> canGather.test(pos) && !OwnerBlocks.isKept(pos) && Things.naturalTreeBase(world, pos), 12));
        return pickTree(body);
    }

    private Outcome pickTree(HerBody body) {
        var world = body.getWorld();
        while (!candidates.isEmpty()) {
            BlockPos candidate = candidates.removeFirst();
            tried++;
            if (!world.getChunkManager().isChunkLoaded(candidate.getX() >> 4, candidate.getZ() >> 4)
                || !canGather.test(candidate) || OwnerBlocks.isKept(candidate) || !Things.naturalTreeBase(world, candidate)
                || log != null && !log.equals(Things.id(world.getBlockState(candidate).getBlock()))) continue;
            // The first usable trunk in a mangrove can be across a gap in
            // the roots. Do not try to walk onto it if it can be cut here.
            boolean reachable = body.hands.withinReach(candidate)
                && (body.hands.visible(candidate, null) != null || leafInTheWay(body, body.getEyePos(), candidate) != null);
            Outcome walk = reachable ? Outcome.ok(false) : body.navigator.startForTrunk(candidate,
                eyes -> leafInTheWay(body, eyes, candidate) != null);
            if (walk.failed()) continue;
            base = candidate;
            species = world.getBlockState(candidate).getBlock();
            phase = Phase.WALK;
            repositions = 0;
            return walk.status() == Outcome.Status.OK ? beginCut(body) : Outcome.RUNNING;
        }
        var facts = new JsonObject();
        facts.addProperty("radius", radius);
        facts.addProperty("tried", tried);
        return cut > 0 ? done(body) : Outcome.fail("target", tried == 0 ? "no_tree_nearby" : "no_reachable_tree", facts);
    }

    private Outcome beginCut(HerBody body) {
        if (trailTree != null && !smallTree(body, base, canGather)) return pickTree(body);
        if (!body.getWorld().getBlockState(base).isOf(species) || !Things.naturalTreeBase(body.getWorld(), base))
            return pickTree(body);
        phase = Phase.CUT;
        logs = treeLogs(body);
        return Outcome.RUNNING;
    }

    /** The connected logs of this tree, lowest first; capped so a log cabin can never be mistaken for one. */
    private List<BlockPos> treeLogs(HerBody body) {
        var world = body.getWorld();
        List<BlockPos> found = new ArrayList<>();
        ArrayDeque<BlockPos> queue = new ArrayDeque<>();
        Set<BlockPos> seen = new HashSet<>();
        queue.add(base);
        seen.add(base);
        while (!queue.isEmpty() && found.size() < 64) {
            BlockPos pos = queue.poll();
            found.add(pos);
            for (BlockPos near : BlockPos.iterate(pos.add(-1, 0, -1), pos.add(1, 1, 1))) {
                BlockPos next = near.toImmutable();
                if (seen.add(next) && Math.abs(next.getX() - base.getX()) <= 5 && Math.abs(next.getZ() - base.getZ()) <= 5
                    && world.getBlockState(next).isOf(species) && canGather.test(next) && !OwnerBlocks.isKept(next)) queue.add(next);
            }
        }
        found.sort(Comparator.comparingInt(BlockPos::getY).thenComparingDouble(pos -> pos.getSquaredDistance(base)));
        return found;
    }

    @Override
    public Outcome tick(HerBody body) {
        return switch (phase) {
            case WALK -> {
                Outcome step = body.navigator.tick();
                if (step.running()) yield step;
                yield step.failed() ? pickTree(body) : beginCut(body);
            }
            case REPOSITION -> {
                // We already removed the base. Requiring a second intact tree
                // here discarded the pickup phase, especially on tall spruces.
                Outcome step = body.navigator.tick();
                if (step.running()) yield step;
                phase = Phase.CUT;
                yield cutTick(body);
            }
            case CUT -> cutTick(body);
            case COLLECT -> {
                Outcome step = collect.tick(body);
                if (step.running()) yield step;
                phase = Phase.REPLANT;
                yield replant(body);
            }
            case REPLANT -> done(body);
        };
    }

    private Outcome cutTick(HerBody body) {
        var world = body.getWorld();
        if (cutting != null) {
            Outcome step = body.hands.tickDig();
            if (step.running()) return step;
            if (step.status() == Outcome.Status.OK && world.getBlockState(cutting).isAir() && logs.contains(cutting)) cut++;
            logs.remove(cutting);
            cutting = null;
        }
        logs.removeIf(pos -> !world.getBlockState(pos).isOf(species) || OwnerBlocks.isKept(pos) || !canGather.test(pos));
        for (BlockPos log : logs) {
            if (body.hands.withinReach(log) && body.hands.startDig(log)) {
                cutting = log;
                return Outcome.RUNNING;
            }
        }
        // A log hidden behind this tree's own leaves: clear the leaf in the way, as a player would.
        for (BlockPos log : logs) {
            if (!body.hands.withinReach(log)) continue;
            BlockPos leaf = leafInTheWay(body, body.getEyePos(), log);
            if (leaf != null && body.hands.startDig(leaf)) {
                cutting = leaf;
                return Outcome.RUNNING;
            }
        }
        if (!logs.isEmpty() && repositions < 3) {
            // Step around the trunk to reach logs hidden behind it.
            repositions++;
            BlockPos low = logs.get(0);
            for (BlockPos stand : BlockPos.iterate(low.add(-2, -2, -2), low.add(2, 1, 2))) {
                if (!Navigator.canStand(world, stand) || stand.getSquaredDistance(body.getBlockPos()) < 1) continue;
                Outcome walk = body.navigator.start(stand.toImmutable(), 0);
                if (walk.running()) { phase = Phase.REPOSITION; return Outcome.RUNNING; }
            }
        }
        phase = Phase.COLLECT;
        collect = Collect.afterChopping(base);
        Outcome begun = collect.start(body);
        if (begun.running()) return begun;
        phase = Phase.REPLANT;
        return replant(body);
    }

    private BlockPos leafInTheWay(HerBody body, Vec3d eyes, BlockPos log) {
        var hit = body.getWorld().raycast(new net.minecraft.world.RaycastContext(eyes, Vec3d.ofCenter(log),
            net.minecraft.world.RaycastContext.ShapeType.OUTLINE, net.minecraft.world.RaycastContext.FluidHandling.NONE, body));
        if (hit.getType() != net.minecraft.util.hit.HitResult.Type.BLOCK) return null;
        var pos = hit.getBlockPos();
        return canGather.test(pos) && !OwnerBlocks.isKept(pos) && BuildHut.canPrune(body, pos) ? pos : null;
    }

    private Outcome replant(HerBody body) {
        var world = body.getWorld();
        // A newly grown crown beside the porch can isolate the only exit.
        if (base != null && !OwnerBlocks.nearHome(base, 5) && !OwnerBlocks.isKept(base) && canGather.test(base)
            && world.getBlockState(base).isAir() && world.getBlockState(base.down()).isIn(BlockTags.DIRT)
            && body.hands.count(stack -> stack.isIn(ItemTags.SAPLINGS)) > 0 && body.hands.withinReach(base)) {
            body.hands.placeInto(base, stack -> stack.isIn(ItemTags.SAPLINGS));
        }
        return done(body);
    }

    private Outcome done(HerBody body) {
        var facts = new JsonObject();
        facts.addProperty("logs", cut);
        facts.addProperty("carried", body.hands.count(stack -> stack.isIn(ItemTags.LOGS)));
        facts.addProperty("gained", body.hands.count(stack -> stack.isIn(ItemTags.LOGS)) - logsBefore);
        if (base != null) facts.add("tree", Things.pos(base));
        facts.addProperty("replanted", base != null && body.getWorld().getBlockState(base).isIn(BlockTags.SAPLINGS));
        if (cut == 0) return Outcome.fail("target", "could_not_cut", facts);
        return facts.get("gained").getAsInt() > 0 ? Outcome.ok(true, facts) : Outcome.fail("target", "logs_out_of_reach", facts);
    }
}
