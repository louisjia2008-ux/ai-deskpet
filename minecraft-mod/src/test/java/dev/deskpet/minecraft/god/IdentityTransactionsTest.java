package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import java.nio.file.Path;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

class IdentityTransactionsTest {
    @TempDir Path directory;
    private final UUID world = UUID.fromString("00000000-0000-0000-0000-000000000001");
    private final UUID owner = UUID.fromString("00000000-0000-0000-0000-000000000002");
    private IdentityTransactions open() throws Exception { return new IdentityTransactions(directory.resolve("owner.json"), world, owner, "play"); }
    private static JsonObject inventory(String value) { var state = new JsonObject(); state.addProperty("inventory", value); return state; }
    @Test void aCrashBeforePlayerDataWriteReplaysTheTargetAndKeepsTheSource() throws Exception {
        var store = open(); store.begin("god", inventory("survival diamonds"), inventory("empty"));
        var restarted = open(); assertTrue(restarted.pending()); assertEquals("god", restarted.pendingMode());
        assertEquals("empty", restarted.pendingSnapshot().get("inventory").getAsString());
        restarted.finish();
        var survival = restarted.begin("play", inventory("creative bedrock"), inventory("empty"));
        assertEquals("survival diamonds", survival.get("inventory").getAsString());
    }
    @Test void aCrashAfterPlayerDataWriteButBeforeCommitIsIdempotent() throws Exception {
        var store = open(); var applied = store.begin("god", inventory("survival"), inventory("empty"));
        assertEquals(applied, open().pendingSnapshot());
        assertEquals(open().pendingSnapshot(), open().pendingSnapshot());
        var recovered = open(); recovered.finish(); assertFalse(open().pending()); assertEquals("god", open().active());
    }
    @Test void repeatedSwitchingNeverCarriesCreativeItemsIntoSurvival() throws Exception {
        var store = open(); String current = "survival";
        for (int i = 0; i < 50; i++) {
            var target = store.begin("god", inventory(current), inventory("empty")); store.finish();
            assertEquals(i == 0 ? "empty" : "creative " + (i - 1), target.get("inventory").getAsString());
            target = store.begin("play", inventory("creative " + i), inventory("empty")); store.finish();
            assertEquals("survival", target.get("inventory").getAsString()); current = target.get("inventory").getAsString();
            store = open(); assertEquals("play", store.active());
        }
    }
    @Test void watchRemembersTheIdentityThatMustBeRestoredAfterDisconnect() throws Exception {
        var store = open(); store.begin("watch", inventory("survival and position"), inventory("empty spectator")); store.finish();
        var restart = open(); assertEquals("watch", restart.active()); assertEquals("play", restart.returnMode());
        var restored = restart.begin(restart.returnMode(), inventory("watch position"), inventory("empty"));
        assertEquals("survival and position", restored.get("inventory").getAsString()); restart.finish();
        assertEquals("play", open().active());
    }
    @Test void noNewSwitchCanOverwriteAnUnfinishedRecovery() throws Exception {
        var store = open(); store.begin("god", inventory("source"), inventory("target"));
        assertThrows(IllegalStateException.class, () -> store.begin("play", inventory("bad"), inventory("bad")));
        assertEquals("target", open().pendingSnapshot().get("inventory").getAsString());
    }
    @Test void anotherWorldOrOwnerCannotLoadTheArchive() throws Exception {
        var store = open(); store.begin("god", inventory("source"), inventory("target")); store.finish();
        assertThrows(java.io.IOException.class, () -> new IdentityTransactions(directory.resolve("owner.json"), UUID.randomUUID(), owner, "play"));
        assertThrows(java.io.IOException.class, () -> new IdentityTransactions(directory.resolve("owner.json"), world, UUID.randomUUID(), "play"));
    }
    @Test void corruptArchiveFailsClosed() throws Exception {
        java.nio.file.Files.writeString(directory.resolve("owner.json"), "broken"); assertThrows(RuntimeException.class, this::open);
    }
    @Test void returnedSnapshotCannotMutateThePendingJournal() throws Exception {
        var store = open(); var target = store.begin("god", inventory("source"), inventory("target"));
        target.addProperty("inventory", "tampered"); assertEquals("target", store.pendingSnapshot().get("inventory").getAsString());
    }
}
