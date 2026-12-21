package dev.deskpet.minecraft.life;

/** One thing her body can do, as a small state machine ticked on the server thread. */
public interface Skill {
    String name();

    /** Begin; may finish at once (already done, or impossible from the start). */
    Outcome start(HerBody body);

    Outcome tick(HerBody body);

    /** Called when the skill is cancelled or replaced, so hands and feet stop cleanly. */
    default void stop(HerBody body) {
        body.navigator.cancel();
        body.hands.cancelDig();
        body.hands.closeScreen();
        body.stopMovement();
        if (body.isUsingItem()) body.stopUsingItem();
    }
}
