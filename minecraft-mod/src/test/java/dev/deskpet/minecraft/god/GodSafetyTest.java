package dev.deskpet.minecraft.god;

import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;
class GodSafetyTest {
    @TempDir Path directory;
    @Test void monstersStayAtLeastTwelveBlocksAway() {
        assertFalse(GodSafety.distanceAllowed(143.99)); assertTrue(GodSafety.distanceAllowed(144)); assertTrue(GodSafety.distanceAllowed(256));
    }
    @Test void eightIsTheRollingFiveMinuteLimit() {
        var limit = new GodSafety(); for (int i = 0; i < 8; i++) { assertTrue(limit.canSummon(i * 1000)); limit.summoned(i * 1000); }
        assertFalse(limit.canSummon(299999)); assertTrue(limit.canSummon(300000)); limit.summoned(300000);
        assertFalse(limit.canSummon(300000)); assertTrue(limit.canSummon(301000));
    }
    @Test void restartDoesNotResetTheMonsterLimit() {
        var file = directory.resolve("quota.json"); var limit = new GodSafety(file);
        for (int i = 0; i < 8; i++) limit.summoned(1000 + i);
        var restarted = new GodSafety(file); assertFalse(restarted.canSummon(300999)); assertTrue(restarted.canSummon(301000));
    }
    @Test void backwardsClockDoesNotPermitExtraMonsters() {
        var limit = new GodSafety(); for (int i = 0; i < 8; i++) limit.summoned(2000);
        assertFalse(limit.canSummon(1000)); assertThrows(IllegalArgumentException.class, () -> limit.summoned(1000));
    }
}
