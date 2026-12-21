package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import net.minecraft.block.BedBlock;
import net.minecraft.block.enums.BedPart;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.util.math.BlockPos;

/** Go to bed at night and sleep until morning. Her bed also becomes where she wakes after dying. */
public final class Sleep implements Skill {
    private static final long NIGHT_STARTS = 12_542;
    private final BlockPos requested;
    private BlockPos bed;
    private boolean slept;
    private int tries;

    public Sleep(BlockPos requested) {
        this.requested = requested;
    }

    @Override public String name() { return "sleep"; }

    private static boolean canSleepNow(HerBody body) {
        var world = body.getWorld();
        long time = Math.floorMod(world.getTimeOfDay(), 24_000L);
        return world.isThundering() || time >= NIGHT_STARTS && time < 23_460;
    }

    @Override
    public Outcome start(HerBody body) {
        var world = body.getWorld();
        bed = requested;
        if (bed == null && body.getRespawn() != null && body.getRespawn().dimension() == world.getRegistryKey()
            && world.getBlockState(body.getRespawn().pos()).isIn(BlockTags.BEDS)) bed = body.getRespawn().pos();
        if (bed == null) {
            var beds = Things.find(world, body.getBlockPos(), 48, 12, 12, state -> state.isIn(BlockTags.BEDS)
                && state.get(BedBlock.PART) == BedPart.HEAD && !state.get(BedBlock.OCCUPIED), pos -> true, 1);
            if (!beds.isEmpty()) bed = beds.get(0);
        }
        if (bed == null || !world.getBlockState(bed).isIn(BlockTags.BEDS)) return Outcome.material("#minecraft:beds", 1, 0);
        if (Flee.unsafeArrival(body, bed, true)) return Outcome.fail("interrupted", "refuge_occupied");
        if (!canSleepNow(body)) {
            long time = Math.floorMod(world.getTimeOfDay(), 24_000L);
            return Outcome.waitFor("not_night", world.getTimeOfDay() + (NIGHT_STARTS - time + 24_000) % 24_000);
        }
        if (body.hands.visible(bed, null) != null && body.getEyePos().distanceTo(net.minecraft.util.math.Vec3d.ofCenter(bed)) < 3) return lieDown(body);
        return walkToNextStand(body);
    }

    private final java.util.List<BlockPos> stands = new java.util.ArrayList<>();
    private boolean standsFound;

    /**
     * A spot beside the bed she can reach it from, on the same side of any wall: being close is not enough when
     * the bed is just through the hut wall.
     */
    private Outcome walkToNextStand(HerBody body) {
        var world = body.getWorld();
        if (!standsFound) {
            standsFound = true;
            BlockPos other = bed.offset(BedBlock.getOppositePartDirection(world.getBlockState(bed)));
            for (BlockPos part : new BlockPos[] {bed, other}) for (BlockPos cell : BlockPos.iterate(part.add(-2, -1, -2), part.add(2, 1, 2))) {
                BlockPos stand = cell.toImmutable();
                if (stands.contains(stand) || !dev.deskpet.minecraft.life.Navigator.canStand(world, stand)) continue;
                var eyes = new net.minecraft.util.math.Vec3d(stand.getX() + 0.5, stand.getY() + body.getStandingEyeHeight(), stand.getZ() + 0.5);
                var hit = world.raycast(new net.minecraft.world.RaycastContext(eyes, net.minecraft.util.math.Vec3d.ofCenter(bed).add(0, -0.25, 0),
                    net.minecraft.world.RaycastContext.ShapeType.OUTLINE, net.minecraft.world.RaycastContext.FluidHandling.NONE, body));
                if (hit.getType() == net.minecraft.util.hit.HitResult.Type.BLOCK && (hit.getBlockPos().equals(bed) || hit.getBlockPos().equals(other))) stands.add(stand);
            }
            stands.sort(java.util.Comparator.comparingDouble(stand -> stand.getSquaredDistance(body.getPos())));
        }
        while (!stands.isEmpty()) {
            Outcome walk = body.navigator.start(stands.remove(0), 0);
            if (walk.failed()) continue;
            return walk.running() ? walk : lieDown(body);
        }
        var facts = new JsonObject();
        facts.add("bed", Things.pos(bed));
        return Outcome.fail("target", "no_path", facts);
    }

    private Outcome lieDown(HerBody body) {
        if (body.isSleeping()) { slept = true; return Outcome.RUNNING; }
        if (++tries > 3) {
            var facts = new JsonObject();
            facts.addProperty("monsters", Things.threats(body, 8).size());
            facts.addProperty("seesBed", body.hands.visible(bed, null) != null);
            facts.addProperty("time", Math.floorMod(body.getWorld().getTimeOfDay(), 24_000L));
            return Outcome.fail("environment", "cannot_sleep_now", facts);
        }
        body.hands.use(bed);
        if (body.isSleeping()) slept = true;
        return Outcome.RUNNING;
    }

    @Override
    public Outcome tick(HerBody body) {
        if (body.navigator.active()) {
            if (Flee.unsafeArrival(body, bed, true)) return Outcome.fail("interrupted", "refuge_occupied");
            Outcome step = body.navigator.tick();
            if (step.running()) return step;
            if (step.failed()) return walkToNextStand(body);
            return lieDown(body);
        }
        if (body.isSleeping()) { slept = true; return Outcome.RUNNING; }
        if (slept) {
            var facts = new JsonObject();
            facts.add("bed", Things.pos(bed));
            return Outcome.ok(true, facts);
        }
        if (!canSleepNow(body)) return Outcome.ok(false);
        return lieDown(body);
    }

    @Override
    public void stop(HerBody body) {
        Skill.super.stop(body);
        if (body.isSleeping()) body.wakeUp(true, true);
    }
}
