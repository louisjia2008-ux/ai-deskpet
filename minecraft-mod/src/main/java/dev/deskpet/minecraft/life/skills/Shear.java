package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import net.minecraft.entity.passive.SheepEntity;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.Hand;
import net.minecraft.util.math.Box;

/** One adult, unclaimed sheep per trip. Only the wool that reached her inventory counts. */
public final class Shear implements Skill {
    private final Set<UUID> missed = new HashSet<>();
    private SheepEntity sheep;
    private int chase;
    private int before;
    private Collect collect;
    private int settling;
    private int searches;
    private boolean herd;
    private final Herd.Entry entry = new Herd.Entry();
    private Pen entering;

    public Shear inPen(boolean enabled) { herd = enabled; return this; }

    @Override public String name() { return "shear"; }

    private net.minecraft.util.math.BlockPos departure;

    private boolean eligible(HerBody body, SheepEntity animal) {
        if (!animal.isShearable() || !Hunt.wild(animal)) return false;
        if (!herd) return Hunt.grazing(body, animal);
        var pen = Pen.of(body);
        return pen != null && pen.contains(animal) && pen.intact(body.getWorld());
    }

    @Override public Outcome start(HerBody body) {
        departure = body.navigator.feet();
        if (body.hands.count(Items.SHEARS) == 0) return Outcome.material("minecraft:shears", 1, 0);
        if (herd) {
            entering = Pen.of(body);
            return Herd.enter(body, entering);
        }
        return find(body);
    }

    private Outcome find(HerBody body) {
        body.navigator.cancel();
        if (missed.size() >= 4) return Outcome.fail("target", "no_reachable_fleece");
        sheep = body.getWorld().getEntitiesByClass(SheepEntity.class, new Box(body.getBlockPos()).expand(40, 8, 40),
            animal -> eligible(body, animal) && !missed.contains(animal.getUuid())).stream()
            .min(Comparator.comparingDouble(animal -> animal.squaredDistanceTo(body))).orElse(null);
        chase = 0;
        return sheep == null ? Outcome.fail("target", "no_reachable_fleece") : Outcome.RUNNING;
    }

    private Outcome skip(HerBody body) {
        missed.add(sheep.getUuid());
        return find(body);
    }

    private int wool(HerBody body) {
        return body.hands.count(stack -> stack.isIn(ItemTags.WOOL));
    }

    private Outcome finish(HerBody body) {
        int gained = wool(body) - before;
        var facts = new JsonObject();
        facts.addProperty("sheared", true);
        facts.addProperty("wool", Math.max(0, gained));
        return gained > 0 ? Outcome.ok(true, facts) : Outcome.fail("target", "wool_not_collected", facts);
    }

    @Override public Outcome tick(HerBody body) {
        if (entering != null) {
            var step = entry.arrive(body, entering);
            if (step.running() || step.failed()) return step;
            entering = null;
            return find(body);
        }
        if (settling > 0 || collect != null) {
            if (settling > 0 && --settling > 0) return Outcome.RUNNING;
            if (collect == null) {
                searches++;
                collect = Collect.forFibres();
                if (collect.start(body).running()) return Outcome.RUNNING;
            } else if (collect.tick(body).running()) return Outcome.RUNNING;
            if (searches < 3 && Collect.looseFibres(body)) {
                body.navigator.cancel();
                body.stopMovement();
                collect = null;
                settling = 8;
                return Outcome.RUNNING;
            }
            return finish(body);
        }
        if (!eligible(body, sheep) || ++chase > 400) return skip(body);
        if (body.canInteractWithEntity(sheep, 0) && body.canSee(sheep)) {
            body.navigator.cancel();
            body.stopMovement();
            body.hands.aimAt(sheep.getBoundingBox().getCenter());
            if (!body.hands.hold(Items.SHEARS)) return Outcome.fail("material", "no_shears");
            before = wool(body);
            if (!body.interact(sheep, Hand.MAIN_HAND).isAccepted() || !sheep.isSheared()) return skip(body);
            // Drops arc away from the sheep. Do not lock on to their midair block.
            settling = 12;
            return Outcome.RUNNING;
        }
        if (!body.navigator.active() || chase % 40 == 0) {
            var route = body.navigator.startPasture(sheep.getBlockPos(), 2, departure);
            if (!route.running()) return skip(body);
        }
        return body.navigator.tick().failed() ? skip(body) : Outcome.RUNNING;
    }

    @Override public void stop(HerBody body) {
        Skill.super.stop(body);
        if (entering != null && body.isAlive()) entering.setOpen(body, false);
    }
}
