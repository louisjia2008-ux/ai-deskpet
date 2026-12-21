package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.Leashable;
import net.minecraft.entity.passive.AnimalEntity;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.math.Box;

/**
 * Hunt wild farm animals for food or wool. Never babies, named or leashed animals, or animals
 * standing by blocks the owner placed (their pens). Spiders too, by day when they leave her be, for their string
 * (four make a wool: a bed where sheep are few).
 */
public final class Hunt implements Skill {
    private final Predicate<EntityType<?>> kinds;
    private final int wanted;
    private final int radius;
    private final Set<UUID> skipped = new HashSet<>();
    private net.minecraft.entity.mob.MobEntity target;
    private Collect collect;
    private int kills;
    private boolean wounded;
    private int ticks;
    private int chase;
    private net.minecraft.util.math.BlockPos departure;
    /** Only picking up what was dropped here, nothing killed this time. */
    private boolean gleaning;
    private boolean herd, needsWool;
    private final Herd.Entry entry = new Herd.Entry();
    private boolean entering;
    private Pen pen;
    /** What her prey leaves: string, wool, raw meat, leather, feathers. */
    private static final Predicate<net.minecraft.item.ItemStack> YIELD = stack -> stack.isOf(net.minecraft.item.Items.STRING)
        || stack.isIn(net.minecraft.registry.tag.ItemTags.WOOL) || stack.isOf(net.minecraft.item.Items.LEATHER) || stack.isOf(net.minecraft.item.Items.FEATHER)
        || stack.isOf(net.minecraft.item.Items.BEEF) || stack.isOf(net.minecraft.item.Items.PORKCHOP) || stack.isOf(net.minecraft.item.Items.MUTTON)
        || stack.isOf(net.minecraft.item.Items.CHICKEN) || stack.isOf(net.minecraft.item.Items.RABBIT);

    public Hunt(Predicate<EntityType<?>> kinds, int count, int radius) {
        this.kinds = kinds;
        this.wanted = Math.max(1, Math.min(8, count));
        this.radius = Math.max(6, Math.min(40, radius));
    }

    @Override public String name() { return "hunt"; }

    public Hunt inPen(boolean enabled) { return inPen(enabled, false); }

    public Hunt inPen(boolean enabled, boolean wool) {
        herd = enabled;
        needsWool = enabled && wool;
        return this;
    }

    // Count again before striking. A departed parent can turn a surplus into the last pair.
    private boolean eligible(HerBody body, AnimalEntity animal) {
        if (!wild(animal)) return false;
        if (!herd) return (pen == null || !pen.contains(animal)) && grazing(body, animal);
        if (needsWool && (!(animal instanceof net.minecraft.entity.passive.SheepEntity sheep) || !sheep.isShearable()))
            return false;
        var world = body.getWorld();
        return pen != null && pen.contains(animal) && pen.intact(world) && !pen.open(world)
            && !animal.isInLove() && pen.animals(world).stream()
                .filter(a -> a.getType() == animal.getType() && wild(a)).limit(3).count() == 3;
    }

    /** What she may hunt: a wild animal, or a spider (not a cave spider: its bite poisons) nobody named. */
    static boolean prey(net.minecraft.entity.mob.MobEntity mob) {
        if (mob instanceof AnimalEntity animal) return wild(animal);
        return mob.getType() == EntityType.SPIDER && mob.isAlive() && !mob.hasCustomName();
    }

    public static boolean wild(AnimalEntity animal) {
        return animal.isAlive() && !animal.isBaby() && !animal.hasCustomName()
            && !(animal instanceof Leashable leash && leash.isLeashed()) && !OwnerBlocks.nearPlacement(animal.getBlockPos());
    }

    /** The entity index extends through rock. Keep open slopes, forests
     * and animals actually visible nearby, not unseen cave populations. */
    public static boolean grazing(HerBody body, AnimalEntity animal) {
        var at = animal.getBlockPos();
        return Things.surfaceY(body.getWorld(), at.getX(), at.getZ()) <= at.getY() + 1
            || Math.abs(at.getY() - body.getBlockY()) <= 8 && animal.squaredDistanceTo(body) <= 32 * 32 && body.canSee(animal);
    }

    public static boolean sheepNearby(HerBody body, int radius) {
        return !body.getWorld().getEntitiesByClass(net.minecraft.entity.passive.SheepEntity.class,
            new Box(body.getBlockPos()).expand(radius, 8, radius), animal -> animal.isShearable() && wild(animal) && grazing(body, animal)).isEmpty();
    }

    /** A daylight sighting is permission to check one open patch, not to follow a
     * spider down a hill or round a corner. Check both ends of the walk. */
    private static boolean clearForString(HerBody body, net.minecraft.entity.mob.MobEntity spider) {
        var world = body.getWorld();
        var at = spider.getBlockPos();
        if (!world.isDay() || world.isThundering() || OwnerBlocks.nearPlacement(at)
            || !spider.canSee(body) || !body.canSee(spider) || Math.abs(body.getBlockY() - at.getY()) > 5
            || Things.surfaceY(world, at.getX(), at.getZ()) > at.getY() + 1) return false;
        if (Things.threats(body, 16).stream().anyMatch(other -> other != spider &&
            (Things.targeting(other, body) || other instanceof net.minecraft.entity.LivingEntity living && living.canSee(body)))) return false;
        return world.getEntitiesByClass(net.minecraft.entity.mob.MobEntity.class, new Box(at).expand(16),
            other -> other != spider && other.isAlive() && !other.isSpectator()
                && other instanceof net.minecraft.entity.mob.Monster && Things.hostileTo(other, body)
                && other.squaredDistanceTo(spider) <= 16 * 16 && other.canSee(spider)).isEmpty();
    }

    /** Check before spending another round trip on an empty search. A spider in a deep cave is not a lead. */
    public static JsonObject fibres(HerBody body) {
        var result = new JsonObject();
        result.addProperty("sheep", sheepNearby(body, 40));
        result.addProperty("spider", body.getWorld().isDay() && !body.getWorld().getEntitiesByClass(
            net.minecraft.entity.mob.SpiderEntity.class, new Box(body.getBlockPos()).expand(32, 8, 32),
            mob -> prey(mob) && clearForString(body, mob)).isEmpty());
        result.addProperty("loose", Collect.looseFibres(body));
        if (!result.get("sheep").getAsBoolean() && !result.get("loose").getAsBoolean() && GatherString.nearby(body))
            result.addProperty("web", true);
        return result;
    }

    @Override
    public Outcome start(HerBody body) {
        departure = body.navigator.feet();
        pen = Pen.of(body);
        if (herd) {
            entering = true;
            return Herd.enter(body, pen);
        }
        body.hands.holdWeapon();
        return pick(body);
    }

    private Outcome pick(HerBody body) {
        if (kills >= wanted) return collectThenFinish(body);
        var box = new Box(body.getBlockPos()).expand(radius, 8, radius);
        target = body.getWorld().getEntitiesByClass(net.minecraft.entity.mob.MobEntity.class, box, animal -> kinds.test(animal.getType())
                && !skipped.contains(animal.getUuid()) && prey(animal)
                && (animal instanceof AnimalEntity farmAnimal ? eligible(body, farmAnimal) : !herd && clearForString(body, animal)))
            .stream().min(Comparator.comparingDouble(animal -> animal.squaredDistanceTo(body))).orElse(null);
        chase = 0;
        wounded = false;
        if (target != null) return Outcome.RUNNING;
        if (kills > 0) return collectThenFinish(body);
        if (herd) return Outcome.fail("target", "no_surplus");
        // Nothing left to hunt, but what one dropped lies here (a spider she had to fight off when it turned on her):
        // pick that up.
        if (!body.getWorld().getEntitiesByClass(net.minecraft.entity.ItemEntity.class, new Box(body.getBlockPos()).expand(8, 4, 8),
                item -> item.isAlive() && YIELD.test(item.getStack())).isEmpty()) {
            gleaning = true;
            return collectThenFinish(body);
        }
        var facts = new JsonObject();
        facts.addProperty("radius", radius);
        facts.add("at", Things.pos(body.getBlockPos()));
        return Outcome.fail("target", "no_animals_nearby", facts);
    }

    @Override
    public Outcome tick(HerBody body) {
        if (++ticks > 2400) return kills > 0 ? collectThenFinish(body) : Outcome.fail("target", "took_too_long");
        if (entering) {
            var step = entry.arrive(body, pen);
            if (step.running() || step.failed()) return step;
            entering = false;
        }
        if (collect != null) {
            Outcome step = collect.tick(body);
            return step.running() ? step : finish(step.progress());
        }
        if (target == null) return pick(body);
        if (!target.isAlive()) {
            if (wounded && target.isDead()) kills++;
            body.navigator.cancel();
            return pick(body);
        }
        if (target.getType() == EntityType.SPIDER && (chase % 4 == 0 && !clearForString(body, target)
            || departure.getY() - body.getBlockY() > 5)) {
            body.navigator.cancel();
            return Outcome.fail("interrupted", "danger");
        }
        if (++chase > 400 || target instanceof AnimalEntity animal && !eligible(body, animal)) {
            skipped.add(target.getUuid()); body.navigator.cancel(); return pick(body);
        }
        double distance = Math.sqrt(target.squaredDistanceTo(body));
        if (distance <= 2.8) {
            body.navigator.cancel();
            body.hands.aimAt(target.getBoundingBox().getCenter());
            body.stopMovement();
            // A sword's sweeping attack could also hit the breeding pair or a calf.
            if (herd && !body.hands.hold(s -> s.isIn(ItemTags.AXES))
                && !body.hands.hold(s -> !s.isIn(ItemTags.SWORDS) && !s.isDamageable()))
                return Outcome.fail("material", "no_safe_tool");
            float before = target.getHealth();
            if (body.hands.attack(target) && target.getHealth() < before) wounded = true;
            return Outcome.RUNNING;
        }
        if (!body.navigator.active() || chase % 20 == 0) {
            Outcome walk = body.navigator.startPasture(target.getBlockPos(), 2.2, departure);
            if (walk.failed()) { skipped.add(target.getUuid()); return pick(body); }
        }
        if (body.navigator.tick().failed()) {
            skipped.add(target.getUuid());
            return pick(body);
        }
        return Outcome.RUNNING;
    }

    private Outcome collectThenFinish(HerBody body) {
        collect = new Collect(8);
        Outcome begun = collect.start(body);
        return begun.running() ? begun : finish(begun.progress());
    }

    @Override public void stop(HerBody body) {
        Skill.super.stop(body);
        if (herd && pen != null && body.isAlive()) {
            pen.setOpen(body, false);
            Herd.putAway(body);
        }
    }

    private Outcome finish(boolean picked) {
        var facts = new JsonObject();
        facts.addProperty("kills", kills);
        if (gleaning) facts.addProperty("gleaned", picked);
        if (kills == 0 && !picked) return Outcome.fail("target", "no_animals_nearby", facts);
        return Outcome.ok(true, facts);
    }
}
