package dev.deskpet.minecraft.life.skills;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.math.BlockPos;

/** A short, monitored trip from the hut. Report field work and a safe return separately. */
public final class GardenFarm implements Skill {
    private final BlockPos home, soil;
    private final boolean local, fertilize;
    private GardenRoute route;
    private Farm plot;
    private Outcome worked;
    private int ticks;

    public GardenFarm(BlockPos home, BlockPos soil, boolean local, boolean fertilize) {
        this.home = home.toImmutable();
        this.soil = soil.toImmutable();
        this.local = local;
        this.fertilize = fertilize;
    }

    @Override public String name() { return "farm"; }

    @Override public Outcome start(HerBody body) {
        if (body.hands.count(stack -> stack.isIn(ItemTags.HOES)) == 0
                || local && (!home.down().equals(soil) || body.hands.count(Items.WHEAT_SEEDS) == 0)
                || !local && (soil.getSquaredDistance(home.down()) > 18 * 18 || Math.abs(soil.getY() + 1 - home.getY()) > 2))
            return Outcome.fail("target", "no_safe_garden");
        // The memory may be stale. Only leave above a ledge to bring back a real ripe crop.
        boolean harvesting = !local && body.getHungerManager().getFoodLevel() <= 6
            && home.isWithinDistance(body.navigator.feet(), 2) && !Farm.ripe(body, soil, 4, 1).isEmpty();
        route = new GardenRoute(home, body.getHealth(), harvesting);
        if (!route.inside(body) || !route.safe(body)) return Outcome.fail("target", "no_safe_garden");
        plot = Farm.onRidge(route, soil, local, fertilize);
        return work(body, plot.start(body));
    }

    private Outcome work(HerBody body, Outcome result) {
        if (result.running()) return result;
        worked = result;
        plot.stop(body);
        if (body.navigator.feet().equals(home)) return returned(body);
        var back = route.walk(body, home, 0, false);
        return back.running() ? back : returned(body);
    }

    private Outcome returned(HerBody body) {
        if (!route.inside(body)) return failedReturn("target", "garden_return");
        worked.facts().addProperty("returned", true);
        return worked;
    }

    private Outcome failedReturn(String kind, String reason) {
        if (worked == null || worked.status() != Outcome.Status.OK) return Outcome.fail(kind, reason);
        // A completed survey or planting survives a failed trip home. Never claim the trip succeeded.
        worked.facts().addProperty("returned", false);
        return Outcome.fail(kind, reason, worked.facts());
    }

    @Override public Outcome tick(HerBody body) {
        if (++ticks > 1800 || !route.safe(body)) {
            stop(body);
            return failedReturn("interrupted", "garden_unsafe");
        }
        if (worked == null) return work(body, plot.tick(body));
        var step = body.navigator.tick();
        return step.running() ? step : returned(body);
    }
}
