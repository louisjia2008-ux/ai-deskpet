package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.ArrayDeque;
import net.minecraft.block.Blocks;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.world.Heightmap;
import java.util.Deque;
import java.util.List;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

/** Walk off in one direction to find what is not around here: trees, animals, stone. Turns aside when the way is blocked. */
public final class Explore implements Skill {
    private record Option(BlockPos spot, double yaw) {}
    private record Outcrop(Option option, double cost) {}
    private int outcrops;
    private final boolean seekTrees;
    private final boolean seekPasture;
    private final boolean seekForage;
    private final boolean seekStone;
    private boolean seekWeb;
    private String herd;
    private List<BlockPos> avoid = List.of();
    private int walkedTicks;
    private final double yaw;
    private final int distance;
    private final Deque<Option> options = new ArrayDeque<>();
    private Option current;
    private BlockPos startedAt;
    private String lastReason;
    private int tried;
    private boolean triedLanding;

    public Explore(double yawDegrees, int distance) {
        this(yawDegrees, distance, false);
    }

    public Explore(double yawDegrees, int distance, boolean seekTrees) {
        this(yawDegrees, distance, seekTrees, false);
    }

    public Explore(double yawDegrees, int distance, boolean seekTrees, boolean seekPasture) {
        this(yawDegrees, distance, seekTrees, seekPasture, false);
    }

    public Explore(double yawDegrees, int distance, boolean seekTrees, boolean seekPasture, boolean seekForage) {
        this(yawDegrees, distance, seekTrees, seekPasture, seekForage, false);
    }

    public Explore(double yawDegrees, int distance, boolean seekTrees, boolean seekPasture, boolean seekForage, boolean seekStone) {
        this.seekTrees = seekTrees;
        this.seekPasture = seekPasture && !seekTrees;
        this.seekForage = seekForage && !seekTrees;
        this.seekStone = seekStone && !seekTrees && !seekForage;
        this.yaw = yawDegrees;
        this.distance = Math.max(24, Math.min(96, distance));
    }

    @Override public String name() { return "explore"; }

    public Explore avoiding(List<BlockPos> losses) {
        if (seekPasture) avoid = List.copyOf(losses);
        return this;
    }

    public Explore lookingForString(boolean enabled) {
        seekWeb = enabled && seekPasture;
        return this;
    }

    public Explore lookingForHerd(String type) {
        herd = type;
        return this;
    }

    @Override
    public Outcome start(HerBody body) {
        var world = body.getWorld();
        startedAt = body.navigator.feet();
        if (seekPasture) {
            var warning = checkPatrol(body);
            if (warning != null) return warning;
        }
        if (exposed(body)) return Outcome.fail("interrupted", "danger");
        if (seekTrees) {
            Option forest = timberStand(body);
            if (forest == null) forest = forestEdge(body);
            if (forest != null) options.add(forest);
        } else if (seekForage) {
            var spot = Forage.scout(body, distance, yaw);
            if (spot != null) options.add(new Option(spot, Math.toDegrees(Math.atan2(
                startedAt.getX() - spot.getX(), spot.getZ() - startedAt.getZ()))));
        }
        for (double turn : new double[]{0, 35, -35, 70, -70, 110, -110, 150, -150, 180}) {
            double radians = Math.toRadians(yaw + turn);
            for (int reach = distance; reach >= 32; reach -= 32) {
                int x = (int) Math.floor(body.getX() - Math.sin(radians) * reach), z = (int) Math.floor(body.getZ() + Math.cos(radians) * reach);
                if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
                BlockPos spot = new BlockPos(x, Things.surfaceY(world, x, z), z);
                if (!Navigator.canStand(world, spot) || !world.getFluidState(spot).isEmpty() || !world.getFluidState(spot.down()).isEmpty()) continue;
                options.add(new Option(spot, yaw + turn));
                break;
            }
        }
        // Seed gathering still watches for patrols, but follows the plant sighting first.
        if (seekPasture && !seekForage) {
            var scores = new java.util.HashMap<Option, Double>();
            for (var option : options) scores.put(option, pastureScore(body, option));
            var ranked = options.stream().sorted(java.util.Comparator.comparingDouble(scores::get)).toList();
            options.clear();
            options.addAll(ranked);
        }
        if (seekStone) addOutcrops(body);
        return next(body);
    }

    // A failed six-step stair on a mesa shouldn't send her digging through
    // another layer of clay. Only consider exposed, loaded, dry outcrops.
    // This gives a walking destination. Mine must still find and dig it.
    private void addOutcrops(HerBody body) {
        var world = body.getWorld();
        var outside = PlanService.gatheringArea(body);
        double direction = Math.toRadians(yaw);
        var ridges = new java.util.LinkedHashMap<Long, Outcrop>();
        var rock = new BlockPos.Mutable();
        for (int dx = -distance; dx <= distance; dx += 2) for (int dz = -distance; dz <= distance; dz += 2) {
            int square = dx * dx + dz * dz;
            if (square < 16 * 16 || square > distance * distance) continue;
            int x = startedAt.getX() + dx, z = startedAt.getZ() + dz;
            if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            int y = Things.surfaceY(world, x, z), climb = Math.abs(y - startedAt.getY());
            if (climb * climb * 3 > square) continue;
            rock.set(x, y - 1, z);
            if (!world.getBlockState(rock).isOf(Blocks.STONE)) continue;
            double cost = Math.sqrt(square) + 1.4 * climb + .12 * (dx * Math.sin(direction) - dz * Math.cos(direction));
            long chunk = net.minecraft.util.math.ChunkPos.toLong(x >> 4, z >> 4);
            var best = ridges.get(chunk);
            if (best != null && cost - 12 >= best.cost || !world.isRegionLoaded(rock.add(-1, -1, -1), rock.add(1, 3, 1))
                    || !world.isSkyVisible(rock.up()) || !world.getFluidState(rock.up()).isEmpty()
                    || !Navigator.canStand(world, rock.up()) || Things.couldFlood(world, rock)
                    || OwnerBlocks.isKept(rock) || OwnerBlocks.nearPlacement(rock) || !outside.test(rock)
                    || !world.canEntityModifyAt(body, rock)) continue;
            for (Direction side : Direction.Type.HORIZONTAL) {
                var neighbour = rock.offset(side);
                if (world.getBlockState(neighbour).isOf(Blocks.STONE) && world.isSkyVisible(neighbour.up())) cost -= 3;
            }
            if (best == null || cost < best.cost)
                ridges.put(chunk, new Outcrop(new Option(rock.up(), Math.toDegrees(Math.atan2(-dx, dz))), cost));
        }
        // An exposed patch can sit at the bottom of a sinkhole. Try at
        // most two other patches, never three points on the same rock.
        var choices = new java.util.ArrayList<Option>();
        for (var ridge : ridges.values().stream().sorted(java.util.Comparator.comparingDouble(Outcrop::cost)).toList()) {
            if (choices.stream().anyMatch(o -> o.spot.getSquaredDistance(ridge.option.spot) < 14 * 14)) continue;
            choices.add(ridge.option);
            if (choices.size() == 3) break;
        }
        outcrops = choices.size();
        for (int i = outcrops - 1; i >= 0; i--) options.addFirst(choices.get(i));
    }

    // A short detour to open grass beats another forest ridge. Only sample loaded, exposed columns.
    private double pastureScore(HerBody body, Option option) {
        var world = body.getWorld();
        var spot = option.spot();
        double score = Math.abs(option.yaw() - yaw) + Math.min(30, Math.abs(spot.getY() - startedAt.getY()))
            + Math.max(0, distance - Math.sqrt(spot.getSquaredDistance(startedAt))) / 2;
        for (int x = spot.getX() - 6; x <= spot.getX() + 6; x += 6) {
            for (int z = spot.getZ() - 6; z <= spot.getZ() + 6; z += 6) {
                if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
                var soil = new BlockPos(x, Things.surfaceY(world, x, z) - 1, z);
                if (world.getBlockState(soil).isOf(Blocks.GRASS_BLOCK) && world.isSkyVisible(soil.up())) score -= 7;
            }
        }
        return score;
    }

    // A crown is only a hint. In particular broken-off tops can stay leafy
    // long after there is nothing left to harvest below them (201324950).
    // Probe each little patch once and favour a trunk along today's heading.
    private Option timberStand(HerBody body) {
        var world = body.getWorld();
        var outside = PlanService.gatheringArea(body);
        double heading = Math.toRadians(yaw), forwardX = -Math.sin(heading), forwardZ = Math.cos(heading);
        Option best = null;
        double bestCost = Double.POSITIVE_INFINITY;
        // On the edge of badlands a stand may be within one leg of home
        // while the trunk itself lies in the next chopping radius.
        int reach = distance == 96 ? 128 : distance;
        int min = Math.min(28, distance / 2);
        for (int i = -reach; i <= reach; i += 4) for (int j = -reach; j <= reach; j += 4) {
            int x = startedAt.getX() + i, z = startedAt.getZ() + j;
            if (i*i + j*j > (reach + 3) * (reach + 3) || !world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            var crown = new BlockPos(x, world.getTopY(Heightmap.Type.MOTION_BLOCKING, x, z) - 1, z);
            if (!world.getBlockState(crown).isIn(BlockTags.LEAVES)) continue;
            for (int dx = i - 2; dx <= i + 1; dx++) for (int dz = j - 2; dz <= j + 1; dz++) {
                int r = dx * dx + dz * dz;
                if (r < min * min || r > reach * reach) continue;
                int tx = startedAt.getX() + dx, tz = startedAt.getZ() + dz;
                if (!world.getChunkManager().isChunkLoaded(tx >> 4, tz >> 4)) continue;
                var trunk = new BlockPos(tx, Things.surfaceY(world, tx, tz) - 1, tz);
                if (!world.getBlockState(trunk).isIn(BlockTags.LOGS)
                    || !world.isRegionLoaded(trunk.add(-2, -24, -2), trunk.add(2, 2, 2))) continue;
                for (int h = 0; h < 24 && world.getBlockState(trunk.down()).isIn(BlockTags.LOGS); h++) trunk = trunk.down();
                double dist = Math.sqrt(r);
                double cost = dist + (dist > distance ? 24 : 0) + 2 * Math.abs(trunk.getY() - startedAt.getY())
                    - 30 * (dx * forwardX + dz * forwardZ) / dist;
                if (cost >= bestCost || !outside.test(trunk) || OwnerBlocks.isKept(trunk)
                        || OwnerBlocks.nearPlacement(trunk) || !Things.naturalTreeBase(world, trunk)) continue;
                var spot = timberApproach(world, trunk, dx, dz, dist);
                if (spot == null) continue;
                bestCost = cost;
                best = new Option(spot, Math.toDegrees(Math.atan2(-dx, dz)));
            }
        }
        return best;
    }

    private BlockPos timberApproach(net.minecraft.server.world.ServerWorld world, BlockPos trunk, int dx, int dz, double dist) {
        // The first two rows of a low oak can be solid leaves. Prefer the
        // near side of the trunk within ChopTree's actual 3.2-block reach.
        BlockPos best = null;
        double nearest = distance * distance + 1;
        if (dist <= distance + 3) {
            for (var spot : BlockPos.iterate(trunk.add(-3, -1, -3), trunk.add(3, 1, 3))) {
                double away = startedAt.getSquaredDistance(spot);
                if (away >= nearest || spot.getSquaredDistance(trunk) > 3.2 * 3.2 || !dryStand(world, spot)) continue;
                nearest = away;
                best = spot.toImmutable();
            }
            if (best != null || dist <= distance) return best;
        }
        // Leave three blocks for the navigator's arrival tolerance and a
        // margin in the vertical search band. Never load a chunk to scout.
        for (int step = distance - 1; step >= dist - 36; step--) {
            int x = startedAt.getX() + (int) Math.round(dx * step / dist);
            int z = startedAt.getZ() + (int) Math.round(dz * step / dist);
            if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            var spot = new BlockPos(x, Things.surfaceY(world, x, z), z);
            if (spot.getSquaredDistance(startedAt) > distance * distance || Math.abs(spot.getY() - trunk.getY()) > 7
                    || spot.getSquaredDistance(trunk) > 37 * 37 || !dryStand(world, spot)) continue;
            return spot;
        }
        return null;
    }

    private static boolean dryStand(net.minecraft.server.world.ServerWorld world, BlockPos spot) {
        return Navigator.canStand(world, spot) && world.getFluidState(spot).isEmpty() && world.getFluidState(spot.down()).isEmpty();
    }

    // Sample the canopy of loaded columns, never generate chunks or look through the ground.
    // Prefer a dry landing near leaves. ChopTree still validates the tree and the gathering area.
    private Option forestEdge(HerBody body) {
        var world = body.getWorld();
        double heading = Math.toRadians(yaw);
        Option best = null;
        double score = Double.POSITIVE_INFINITY;
        int reach = Math.min(96, distance);
        for (int dx = -reach; dx <= reach; dx += 4) for (int dz = -reach; dz <= reach; dz += 4) {
            int square = dx * dx + dz * dz;
            if (square < 32 * 32 || square > reach * reach || square >= score) continue;
            // A few orphaned leaves should not pull every new search back
            // to the same failed sector. Only this fallback is directional.
            if (dz * Math.cos(heading) - dx * Math.sin(heading) < 0) continue;
            int x = startedAt.getX() + dx, z = startedAt.getZ() + dz;
            if (!world.getChunkManager().isChunkLoaded(x >> 4, z >> 4)) continue;
            int top = world.getTopY(Heightmap.Type.MOTION_BLOCKING, x, z);
            if (!world.getBlockState(new BlockPos(x, top - 1, z)).isIn(BlockTags.LEAVES)) continue;
            // Stop on the approach side, outside the canopy if possible.
            int ax = x - Integer.signum(dx) * 6, az = z - Integer.signum(dz) * 6;
            if (!world.getChunkManager().isChunkLoaded(ax >> 4, az >> 4)) continue;
            BlockPos spot = new BlockPos(ax, Things.surfaceY(world, ax, az), az);
            if (!world.getFluidState(spot).isEmpty() || !world.getFluidState(spot.down()).isEmpty() || !Navigator.canStand(world, spot)) continue;
            double cost = square + Math.abs(spot.getY() - startedAt.getY()) * 96;
            if (cost < score) {
                best = new Option(spot, Math.toDegrees(Math.atan2(-dx, dz)));
                score = cost;
            }
        }
        return best;
    }

    private Outcome next(HerBody body) {
        while (!options.isEmpty()) {
            current = options.poll();
            tried++;
            // A sunlit target can still be reached via a cave. Check each
            // step of the approach as we do when following an animal.
            Outcome begun = seekTrees ? body.navigator.startForWood(current.spot(), 3)
                : herd != null || seekPasture && seekForage
                    ? body.navigator.startHerd(current.spot(), 3, startedAt, avoid, pos -> true)
                : body.navigator.startPasture(current.spot(), 3, startedAt, avoid);
            if (begun.running()) return begun;
            if (begun.status() == Outcome.Status.OK) return arrived(body);
            lastReason = begun.reason();
        }
        if (moved(body)) return arrived(body);
        if (seekTrees && !triedLanding && body.getHealth() >= 14) {
            triedLanding = true;
            var world = body.getWorld();
            var feet = body.navigator.feet();
            var floor = world.getBlockState(feet.down());
            // A mangrove may have no reversible route across the roots. Set
            // foot on nearby soil before trying to reach a distant canopy.
            if (floor.isOf(Blocks.MANGROVE_ROOTS) || floor.isOf(Blocks.MUDDY_MANGROVE_ROOTS) || floor.isIn(BlockTags.LEAVES)) {
                BlockPos soil = Navigator.nearestLand(world, feet, 4800, pos -> {
                    if (Math.hypot(pos.getX() - feet.getX(), pos.getZ() - feet.getZ()) < 8
                        || pos.getSquaredDistance(feet) > 40 * 40 || pos.getY() < feet.getY() - 6) return false;
                    var support = world.getBlockState(pos.down());
                    return (support.isIn(BlockTags.DIRT) || support.isOf(Blocks.MUD) || support.isOf(Blocks.SAND))
                        && world.getFluidState(pos.down()).isEmpty();
                });
                if (soil != null) {
                    current = new Option(soil, yaw);
                    Outcome walk = body.navigator.startLanding(soil);
                    if (walk.running()) return walk;
                    lastReason = walk.reason();
                }
            }
        }
        var facts = new JsonObject();
        facts.addProperty("options", tried);
        if (seekStone) facts.addProperty("outcrops", outcrops);
        if (lastReason != null) facts.addProperty("lastWalk", lastReason);
        facts.add("at", Things.pos(body.getBlockPos()));
        return Outcome.fail("start", "nowhere_to_go", facts);
    }

    private boolean moved(HerBody body) {
        return startedAt != null && body.navigator.feet().getSquaredDistance(startedAt) > 24 * 24
            && !body.isTouchingWater() && Navigator.canStand(body.getWorld(), body.navigator.feet());
    }

    // A long leg on snow can reach a patrol before the desktop receives
    // another observation. Only report pillagers she can actually see.
    static Outcome checkPatrol(HerBody body) {
        var patrol = body.getWorld().getEntitiesByClass(net.minecraft.entity.mob.PillagerEntity.class,
            body.getBoundingBox().expand(40), mob -> mob.isAlive() && !mob.isSpectator() && !mob.isInvisibleTo(body)
                && mob.squaredDistanceTo(body) <= 40 * 40 && body.canSee(mob)).stream()
            .min(java.util.Comparator.comparingDouble(mob -> mob.squaredDistanceTo(body))).orElse(null);
        if (patrol == null) return null;
        body.navigator.cancel();
        var facts = new JsonObject();
        facts.add("at", Things.pos(body.getBlockPos()));
        facts.add("patrol", Things.pos(patrol.getBlockPos()));
        return Outcome.fail("interrupted", "pasture_patrol", facts);
    }

    // A newly visible threat can arrive between the desktop's observations.
    // Stop this walk immediately and let the next observation choose a retreat.
    static boolean exposed(HerBody body) {
        if (body.getWorld().isThundering()) return true;
        boolean wounded = body.getHealth() <= 6 && !body.isTouchingWater();
        return Things.threats(body, wounded ? 16 : 9.9).stream().anyMatch(entity ->
            wounded ? Things.targeting(entity, body) || entity instanceof net.minecraft.entity.LivingEntity mob && mob.canSee(body)
                : entity instanceof net.minecraft.entity.mob.CreeperEntity creeper && creeper.canSee(body));
    }

    @Override
    public Outcome tick(HerBody body) {
        walkedTicks++;
        if (seekPasture && walkedTicks % 5 == 0) {
            var warning = checkPatrol(body);
            if (warning != null) return warning;
        }
        if (walkedTicks % 5 == 0 && exposed(body)) return Outcome.fail("interrupted", "danger");
        if (seekPasture && !seekForage && walkedTicks % 10 == 0 && ((herd != null ? Herd.spotted(body, herd) : Hunt.sheepNearby(body, 28))
                || seekWeb && walkedTicks % 20 == 0 && GatherString.nearby(body))
                && !body.isTouchingWater() && Navigator.canStand(body.getWorld(), body.navigator.feet())) {
            body.navigator.cancel();
            return arrived(body);
        }
        Outcome step = body.navigator.tick();
        if (step.running()) return step;
        if (step.failed()) { lastReason = step.reason(); return moved(body) ? arrived(body) : next(body); }
        return arrived(body);
    }

    private Outcome arrived(HerBody body) {
        var facts = new JsonObject();
        facts.add("at", Things.pos(body.getBlockPos()));
        facts.addProperty("yaw", current == null ? yaw : current.yaw());
        if (seekStone) {
            facts.addProperty("outcrops", outcrops);
            facts.addProperty("options", tried);
            if (lastReason != null) facts.addProperty("lastWalk", lastReason);
        }
        return Outcome.ok(true, facts);
    }
}
