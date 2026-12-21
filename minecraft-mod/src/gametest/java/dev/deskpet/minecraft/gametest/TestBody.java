package dev.deskpet.minecraft.gametest;

import com.mojang.authlib.GameProfile;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.HerPresence;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.Skill;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import net.minecraft.item.ItemStack;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;

/** A body for one test, placed in its arena, with a skill driven tick by tick until it ends. */
final class TestBody {
    private static final AtomicInteger NAMES = new AtomicInteger();
    final TestContext context;
    final HerBody body;
    Outcome outcome;
    private Skill skill;
    private String failure;

    private TestBody(TestContext context, HerBody body) {
        this.context = context;
        this.body = body;
    }

    static {
        // The test arena is 24 blocks across: "free" means open ground within it.
        dev.deskpet.minecraft.life.skills.DigOut.freeDistance = 8;
        dev.deskpet.minecraft.life.skills.DigOut.freeArea = 150;
    }

    static TestBody spawn(TestContext context, BlockPos relative) {
        var server = context.getWorld().getServer();
        String name = "her_t" + NAMES.incrementAndGet();
        HerBody body = HerPresence.join(server, new GameProfile(UUID.randomUUID(), name));
        if (body == null) throw context.createError("body did not join");
        BlockPos at = context.getAbsolutePos(relative);
        body.teleport(context.getWorld(), at.getX() + 0.5, at.getY(), at.getZ() + 0.5, Set.of(), 0, 0, false);
        body.getInventory().clear();
        body.setHealth(body.getMaxHealth());
        body.getHungerManager().setFoodLevel(20);
        return new TestBody(context, body);
    }

    TestBody give(ItemStack stack) {
        body.getInventory().insertStack(stack);
        return this;
    }

    BlockPos abs(int x, int y, int z) {
        return context.getAbsolutePos(new BlockPos(x, y, z));
    }

    static Skill inOrder(Skill... actions) {
        return new Skill() {
            private final ArrayDeque<Skill> queue = new ArrayDeque<>(List.of(actions));
            private Skill active;
            @Override public String name() { return "household"; }
            @Override public Outcome start(HerBody body) { return tick(body); }
            @Override public Outcome tick(HerBody body) {
                Outcome outcome;
                if (active == null) {
                    active = queue.remove();
                    outcome = active.start(body);
                } else outcome = active.tick(body);
                if (outcome.running()) return outcome;
                active.stop(body);
                active = null;
                return outcome.failed() || queue.isEmpty() ? outcome : Outcome.RUNNING;
            }
        };
    }

    /** Start the skill now, tick it every server tick, and check the result once it ends. */
    void run(Skill next, Consumer<TestBody> check) {
        skill = next;
        outcome = skill.start(body);
        context.addInstantFinalTask(() -> {
            // GameTest retries final tasks until the timeout. Never run a
            // failed check twice on an already consumed stack or a removed body.
            if (failure != null) throw context.createError(failure);
            if (outcome.running()) {
                outcome = skill.tick(body);
                if (outcome.running()) throw context.createError(skill.name() + " still running");
                skill.stop(body);
            }
            check.accept(this);
            if (!body.isRemoved()) HerPresence.leave(body);
        });
    }

    void expect(boolean condition, String message) {
        if (!condition) {
            if (!body.isRemoved()) HerPresence.leave(body);
            failure = message + " | outcome " + (outcome == null ? "none" : outcome.toJson());
            throw context.createError(failure);
        }
    }

    int count(net.minecraft.item.Item item) {
        return body.hands.count(item);
    }
}
