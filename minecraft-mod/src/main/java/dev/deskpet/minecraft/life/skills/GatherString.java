package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import net.minecraft.block.Blocks;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.mob.MobEntity;
import net.minecraft.entity.mob.Monster;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

/** One visible cobweb at an open edge. Never tunnel, follow a passage, or
 * step down a shaft. The actual increase in carried string is the receipt. */
public final class GatherString implements Skill {
    private static final int RANGE = 24;
    private record Web(BlockPos at, BlockPos stand, BlockPos landing) {}
    private Web web;
    private BlockPos origin;
    private int before, ticks, after;
    private boolean cutting;

    @Override public String name() { return "mine"; }

    private static boolean ready(HerBody body) {
        var world = body.getWorld();
        return world.isDay() && !world.isRaining() && !world.isThundering() && !body.isTouchingWater()
            && body.getHealth() >= 16 && body.getHungerManager().getFoodLevel() >= 14
            && body.hands.count(stack -> stack.isIn(ItemTags.SWORDS) && stack.getDamage() + 2 < stack.getMaxDamage()) > 0;
    }

    private static boolean unclaimed(HerBody body, BlockPos at) {
        return !OwnerBlocks.isKept(at) && !OwnerBlocks.nearPlacement(at) && !OwnerBlocks.nearHome(at, 5)
            && PlanService.gatheringArea(body).test(at) && body.getWorld().canEntityModifyAt(body, at);
    }

    private static boolean guarded(HerBody body, BlockPos at) {
        return !Things.threats(body, 16).isEmpty() || !body.getWorld().getEntitiesByClass(MobEntity.class,
            new Box(at).expand(14), mob -> mob instanceof Monster && mob.isAlive() && !mob.isSpectator()
                && Things.hostileTo(mob, body)).isEmpty();
    }

    private static Web inspect(HerBody body, BlockPos at) {
        var world = body.getWorld();
        if (!world.isRegionLoaded(at.add(-2, -4, -2), at.add(2, 3, 2)) || !unclaimed(body, at)
            || !world.getBlockState(at.up()).isAir() || Things.nearFluid(world, at)) return null;
        var hit = world.raycast(new RaycastContext(body.getEyePos(), Vec3d.ofCenter(at),
            RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.ANY, body));
        if (hit.getType() != HitResult.Type.BLOCK || !hit.getBlockPos().equals(at)) return null;
        var landing = at;
        while (landing.getY() > at.getY() - 2 && world.getBlockState(landing.down()).isAir()) landing = landing.down();
        if (!world.getBlockState(landing.down()).isSolidBlock(world, landing.down())
            || OwnerBlocks.nearPlacement(landing) || guarded(body, at)) return null;
        BlockPos stand = null;
        for (Direction side : Direction.Type.HORIZONTAL) for (int dy : new int[]{0, 1, -1}) {
            var cell = landing.offset(side).up(dy);
            if (!open(world, cell) || !Navigator.canStand(world, cell) || !world.getFluidState(cell).isEmpty()
                || OwnerBlocks.nearPlacement(cell) || !unclaimed(body, cell)
                || body.hands.visibleFrom(Vec3d.ofBottomCenter(cell).add(0, 1.62, 0), at, null) == null) continue;
            if (stand == null || body.squaredDistanceTo(Vec3d.ofCenter(stand)) > body.squaredDistanceTo(Vec3d.ofCenter(cell)))
                stand = cell;
        }
        return stand == null ? null : new Web(at, stand, landing);
    }

    // The light engine can lag behind changes. Also check the actual roof.
    private static boolean open(ServerWorld world, BlockPos at) {
        return world.isSkyVisible(at) && Things.surfaceY(world, at.getX(), at.getZ()) <= at.getY();
    }

    // Skip entire sections without cobwebs. Only already-loaded terrain
    // and an actual line of sight can produce a lead.
    private static Web find(HerBody body) {
        if (!ready(body)) return null;
        ServerWorld world = body.getWorld();
        var here = body.navigator.feet();
        if (!open(world, here) || !Navigator.canStand(world, here)) return null;
        Web best = null;
        double nearest = RANGE * RANGE + 1;
        int bottom = Math.max(world.getBottomY(), here.getY() - 5), top = Math.min(world.getTopYInclusive(), here.getY() + 6);
        for (int cx = (here.getX() - RANGE) >> 4; cx <= (here.getX() + RANGE) >> 4; cx++)
            for (int cz = (here.getZ() - RANGE) >> 4; cz <= (here.getZ() + RANGE) >> 4; cz++) {
                if (!world.getChunkManager().isChunkLoaded(cx, cz)) continue;
                var chunk = world.getChunk(cx, cz);
                for (int sy = bottom >> 4; sy <= top >> 4; sy++) {
                    var section = chunk.getSection(world.getSectionIndex(sy << 4));
                    if (section.isEmpty() || !section.hasAny(state -> state.isOf(Blocks.COBWEB))) continue;
                    for (int y = Math.max(bottom, sy << 4); y <= Math.min(top, (sy << 4) + 15); y++)
                        for (int z = 0; z < 16; z++) for (int x = 0; x < 16; x++) {
                            if (!section.getBlockState(x, y & 15, z).isOf(Blocks.COBWEB)) continue;
                            var at = new BlockPos((cx << 4) + x, y, (cz << 4) + z);
                            double d = here.getSquaredDistance(at);
                            if (d >= nearest || !world.isRegionLoaded(new BlockPos(Math.min(here.getX(), at.getX()), bottom,
                                Math.min(here.getZ(), at.getZ())), new BlockPos(Math.max(here.getX(), at.getX()), top,
                                Math.max(here.getZ(), at.getZ())))) continue;
                            Web found = inspect(body, at);
                            if (found != null) { best = found; nearest = d; }
                        }
                }
            }
        return best;
    }

    static boolean nearby(HerBody body) { return find(body) != null; }

    @Override public Outcome start(HerBody body) {
        web = find(body);
        if (web == null) return Outcome.fail("target", "no_open_web");
        origin = body.navigator.feet();
        before = body.hands.count(Items.STRING);
        var walk = body.navigator.startSurface(web.stand, 0, origin, RANGE);
        return walk.failed() ? walk : Outcome.RUNNING;
    }

    // A falling drop can roll beyond pickup range. Follow only a settled, unowned
    // string on the same open patch, never a drop below the lip or in another web.
    private BlockPos landing(HerBody body) {
        var world = body.getWorld();
        for (var item : world.getEntitiesByClass(ItemEntity.class, new Box(web.landing).expand(2, 0, 2),
                e -> e.isAlive() && e.isOnGround() && e.getOwner() == null && e.getStack().isOf(Items.STRING))) {
            var cell = item.getBlockPos();
            if (cell.getY() == web.landing.getY() && cell.getSquaredDistance(web.landing) <= 4
                && open(world, cell) && unclaimed(body, cell) && Navigator.canStand(world, cell)
                && world.getFluidState(cell).isEmpty() && body.canSee(item)) return cell;
        }
        return web.landing;
    }

    @Override public Outcome tick(HerBody body) {
        var world = body.getWorld();
        var feet = body.navigator.feet();
        if (++ticks > 300) return Outcome.fail("target", "web_out_of_reach");
        if (after > 0 && body.hands.count(Items.STRING) > before) {
            var facts = new JsonObject();
            facts.addProperty("string", body.hands.count(Items.STRING) - before);
            facts.add("at", Things.pos(web.at));
            return Outcome.ok(true, facts);
        }
        if (!world.isDay() || world.isThundering() || world.isRaining() || body.getHealth() < 16 || body.isTouchingWater()
            || !open(world, feet) || ticks % 5 == 0 && guarded(body, web.at))
            return Outcome.fail("interrupted", "danger");
        if (body.navigator.active()) {
            var walk = body.navigator.tick();
            if (walk.running() || walk.failed()) return walk;
        }
        if (after > 0) {
            if (++after > 40) return Outcome.fail("target", "string_not_picked_up");
            if (after == 12 && Navigator.canStand(world, web.landing) && world.getFluidState(web.landing).isEmpty()
                && web.stand.getSquaredDistance(feet) <= 1 && unclaimed(body, web.landing)) {
                var walk = body.navigator.startSurface(landing(body), 0, origin, RANGE);
                if (walk.failed()) return walk;
            }
            if (after == 24 && feet.equals(web.landing)) {
                var settled = landing(body);
                if (!settled.equals(feet)) return body.navigator.startSurface(settled, 0, origin, RANGE);
            }
            return Outcome.RUNNING;
        }
        if (!unclaimed(body, web.at)) return Outcome.fail("target", "web_protected");
        if (cutting) {
            var step = body.hands.tickDig();
            if (step.running() || step.failed()) return step;
            after = 1;
            return Outcome.RUNNING;
        }
        if (!feet.equals(web.stand) || !world.getBlockState(web.at).isOf(Blocks.COBWEB) || !ready(body)
            || !web.equals(inspect(body, web.at)) || body.hands.visible(web.at, null) == null
            || !body.hands.startDig(web.at)) return Outcome.fail("target", "web_changed");
        cutting = true;
        return Outcome.RUNNING;
    }
}
