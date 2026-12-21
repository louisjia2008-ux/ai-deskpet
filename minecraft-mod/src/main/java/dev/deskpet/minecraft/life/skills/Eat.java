package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.Hands;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;

/** Eat the most filling safe food she carries, until full or out of food. */
public final class Eat implements Skill {
    private final JsonObject consumed = new JsonObject();
    private int foodBefore;
    private long confirmed;
    private int eaten;
    private int ticks;

    @Override public String name() { return "eat"; }

    @Override
    public Outcome start(HerBody body) {
        if (!body.canConsume(false)) return Outcome.ok(false);
        if (body.hands.count(Hands::goodFood) == 0) return Outcome.material("food", 1, 0);
        confirmed = body.portionsConsumed();
        foodBefore = body.getHungerManager().getFoodLevel();
        return body.hands.startEating() ? Outcome.RUNNING : Outcome.fail("environment", "could_not_eat");
    }

    @Override
    public Outcome tick(HerBody body) {
        body.stopMovement();
        // Both a cancelled use and a swallowed portion clear isUsingItem. Only the latter fired onConsume.
        if (body.portionsConsumed() == confirmed) {
            if (body.isUsingItem() && ++ticks <= 400) return Outcome.RUNNING;
            return finish(body);
        }
        confirmed = body.portionsConsumed();
        String food = body.lastFood();
        consumed.addProperty(food, consumed.has(food) ? consumed.get(food).getAsInt() + 1 : 1);
        eaten++;
        if (ticks < 400 && body.getHungerManager().getFoodLevel() < 17 && body.hands.count(Hands::goodFood) > 0 && body.hands.startEating()) return Outcome.RUNNING;
        return finish(body);
    }

    private Outcome finish(HerBody body) {
        var facts = new JsonObject();
        facts.addProperty("eaten", eaten);
        facts.add("consumed", consumed);
        facts.addProperty("foodBefore", foodBefore);
        facts.addProperty("food", body.getHungerManager().getFoodLevel());
        return eaten > 0 ? Outcome.ok(true, facts) : Outcome.fail("environment", "could_not_eat", facts);
    }
}
