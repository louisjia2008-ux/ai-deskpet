package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import net.minecraft.entity.passive.AnimalEntity;
import net.minecraft.util.Hand;

/** Feed two distinct eligible parents, then wait for vanilla courtship, a new baby and both cooldowns. */
public final class Breed implements Skill {
    private final String type;
    private final Set<UUID> residents = new HashSet<>();
    private Pen pen;
    private List<AnimalEntity> parents;
    private final Herd.Entry entry = new Herd.Entry();
    private int fed, ticks, waiting;

    public Breed(String type) { this.type = type; }

    @Override public String name() { return "breed"; }

    @Override public Outcome start(HerBody body) {
        pen = Pen.of(body);
        var world = body.getWorld();
        if (pen == null || !pen.intact(world) || pen.open(world)) return Outcome.fail("target", "pen_not_closed");
        var herd = pen.animals(world);
        if (herd.size() >= Pen.CAPACITY) return Outcome.fail("target", "pen_full");
        for (var animal : herd) residents.add(animal.getUuid());
        parents = herd.stream().filter(a -> Herd.matches(a, type) && Pen.ready(a)).limit(2).toList();
        if (parents.size() < 2) return Outcome.fail("target", "no_ready_pair");
        if (portions(body) < 2) return Outcome.fail("material", "two_portions_needed");
        return Herd.enter(body, pen);
    }

    private int portions(HerBody body) {
        return body.hands.count(stack -> Herd.food(type, stack)
            && parents.get(0).isBreedingItem(stack) && parents.get(1).isBreedingItem(stack));
    }

    @Override public Outcome tick(HerBody body) {
        var world = body.getWorld();
        if (++ticks > 1000 || !pen.intact(world)) return Outcome.fail("target", "pen_unavailable");
        if (ticks % 10 == 1 && Explore.exposed(body)) return Outcome.fail("interrupted", "pasture_unsafe");
        if (parents.stream().anyMatch(a -> !Hunt.wild(a) || !pen.contains(a)))
            return Outcome.fail("target", "pair_left");
        var step = entry.arrive(body, pen);
        if (step.running() || step.failed()) return step;
        if (fed == 2) return birth(body);
        var parent = parents.get(fed);
        if (!Pen.ready(parent) || fed == 0 && !Pen.ready(parents.get(1)))
            return Outcome.fail("target", "no_ready_pair");
        if (!Herd.hold(body, type, parent)) return Outcome.fail("material", "no_feed");
        if (!body.canInteractWithEntity(parent, 0) || !body.canSee(parent)) {
            if (++waiting > 80) return Outcome.fail("target", "pair_unreachable");
            return Outcome.RUNNING;
        }
        body.stopMovement();
        body.hands.aimAt(parent.getBoundingBox().getCenter());
        int before = portions(body);
        if (!body.interact(parent, Hand.MAIN_HAND).isAccepted() || !parent.isInLove() || portions(body) != before - 1)
            return Outcome.fail("target", "feeding_refused");
        if (++fed == 2) Herd.putAway(body);
        waiting = 0;
        return Outcome.RUNNING;
    }

    private Outcome birth(HerBody body) {
        if (++waiting > 300) return Outcome.fail("target", "no_birth");
        if (parents.stream().anyMatch(a -> a.getBreedingAge() <= 0)) return Outcome.RUNNING;
        var world = body.getWorld();
        if (pen.animals(world).stream().noneMatch(a -> a.isBaby() && Herd.matches(a, type) && !residents.contains(a.getUuid())))
            return Outcome.RUNNING;
        var facts = new JsonObject();
        facts.addProperty("type", type);
        facts.addProperty("fed", fed);
        facts.add("pen", pen.survey(world));
        return Outcome.ok(true, facts).withFact("elapsed", ticks).withFact("travel", entry.travel);
    }

    @Override public void stop(HerBody body) {
        Skill.super.stop(body);
        if (parents != null && parents.size() == 2 && body.isAlive()) {
            pen.setOpen(body, false);
            Herd.putAway(body);
        }
    }
}
