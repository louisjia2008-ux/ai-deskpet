package dev.deskpet.minecraft.life;

import com.google.gson.JsonObject;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.util.Hand;
import net.minecraft.util.math.BlockPos;

/** One instance per body. Only player inputs drive the escape. */
public final class HeatReflex {
    private boolean escaping;
    private boolean seekingWater;
    private int steps;
    /** Water she poured on herself, to scoop back up once the fire is out. */
    private BlockPos poured;
    private int pouredAt;
    private BlockPos flow;

    public boolean tick(HerBody body, Runnable interrupt) {
        boolean lava = body.isInLava();
        if (poured != null && !body.isOnFire()) recovering(body);
        if (escaping && !lava && (body.isOnGround() || body.isTouchingWater())) {
            escaping = false;
            body.stopMovement();
            var event = new JsonObject();
            event.addProperty("type", "left_lava");
            event.add("at", Things.pos(body.getBlockPos()));
            HerLife.emit(event);
        }
        if (lava) escaping = true;
        if (!escaping && (!body.isOnFire() || body.isTouchingWater())) {
            if (seekingWater) body.stopMovement();
            seekingWater = false;
            steps = 0;
            return false;
        }
        BlockPos goal = nearest(body, !escaping);
        if (!escaping && goal == null && poured == null && pour(body)) {
            interrupt.run();
            return true;
        }
        if (!escaping && (goal == null || ++steps > 32)) {
            if (seekingWater) body.stopMovement();
            seekingWater = false;
            return false;
        }
        seekingWater = !escaping;
        interrupt.run();
        if (body.isSleeping()) body.wakeUp();
        if (goal != null) {
            double dx = goal.getX() + 0.5 - body.getX(), dz = goal.getZ() + 0.5 - body.getZ();
            body.look((float) Math.toDegrees(Math.atan2(-dx, dz)), 0);
            body.setMovement(dx * dx + dz * dz < 0.04 ? 0 : 1, 0, lava || goal.getY() > body.getY(), false, false);
        } else {
            body.setMovement(1, 0, true, false, false);
        }
        return true;
    }

    /** No water in reach: empty her bucket at her feet, as a player does. Not where water boils away. */
    private boolean pour(HerBody body) {
        var world = body.getWorld();
        var feet = body.getBlockPos();
        if (world.getDimension().ultrawarm() || !body.isOnGround() || !world.getBlockState(feet).isAir()
            || world.getBlockState(feet.down()).getCollisionShape(world, feet.down()).isEmpty()
            || !body.hands.hold(Items.WATER_BUCKET)) return false;
        body.look(body.getYaw(), 90);
        if (!body.interactionManager.interactItem(body, world, body.getMainHandStack(), Hand.MAIN_HAND).isAccepted()
            || !world.getFluidState(feet).isIn(FluidTags.WATER)) return false;
        body.swingHand(Hand.MAIN_HAND, true);
        poured = feet.toImmutable();
        pouredAt = body.age;
        var event = new JsonObject();
        event.addProperty("type", "poured_water");
        event.add("at", Things.pos(poured));
        HerLife.emit(event);
        return true;
    }

    /** A mine shift can see a flow before she catches fire. Keep the source with the body
     * so a cancelled shift cannot lose track of the water it just placed. */
    public boolean quench(HerBody body, BlockPos lava) {
        if (poured != null || !body.getWorld().getFluidState(lava).isIn(FluidTags.LAVA) || !pour(body)) return false;
        flow = lava.toImmutable();
        return true;
    }

    public boolean recovering(HerBody body) {
        if (poured == null) return false;
        if (flow != null && body.age - pouredAt < 20 && body.getWorld().getFluidState(flow).isIn(FluidTags.LAVA)) return true;
        if (!body.isOnFire()) reclaim(body);
        if (poured == null) flow = null;
        return poured != null;
    }

    /** Scoop the poured source back so no stream is left running. Gives up after a few seconds. */
    private void reclaim(HerBody body) {
        var world = body.getWorld();
        var fluid = world.getFluidState(poured);
        if (!fluid.isIn(FluidTags.WATER) || !fluid.isStill() || body.age - pouredAt > 200) { poured = null; return; }
        if (!body.hands.hold(Items.BUCKET)) return;
        body.hands.aimAt(poured.toCenterPos());
        if (body.interactionManager.interactItem(body, world, body.getMainHandStack(), Hand.MAIN_HAND).isAccepted()
            && !world.getFluidState(poured).isStill()) {
            body.swingHand(Hand.MAIN_HAND, true);
            poured = null;
        }
    }

    private static BlockPos nearest(HerBody body, boolean water) {
        var world = body.getWorld();
        var feet = body.getBlockPos();
        BlockPos best = null;
        int radius = water ? 2 : 8;
        double distance = Double.POSITIVE_INFINITY;
        for (var p : BlockPos.iterate(feet.add(-radius, -1, -radius), feet.add(radius, 1, radius))) {
            double d = p.toCenterPos().squaredDistanceTo(body.getPos().add(0, 0.5, 0));
            if (d >= distance || !world.isChunkLoaded(p)) continue;
            if (water) {
                if (feet.getSquaredDistance(p) > 4 || !world.getFluidState(p).isIn(FluidTags.WATER)
                    || !world.getBlockState(p.up()).getCollisionShape(world, p.up()).isEmpty()) continue;
            } else if (!Navigator.canStand(world, p) || world.getFluidState(p).isIn(FluidTags.LAVA)) continue;
            best = p.toImmutable();
            distance = d;
        }
        return best;
    }
}
