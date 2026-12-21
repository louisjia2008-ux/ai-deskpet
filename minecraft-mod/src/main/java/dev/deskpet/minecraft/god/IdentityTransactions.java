package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.UUID;

/** A write-ahead record. Pending targets are replayed before an owner may interact. */
public final class IdentityTransactions {
    private final Path file;
    private JsonObject state;

    public IdentityTransactions(Path file, UUID world, UUID owner, String initialMode) throws IOException {
        this.file = file;
        if (Files.exists(file)) {
            state = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
            if (!world.toString().equals(state.get("worldId").getAsString())
                || !owner.toString().equals(state.get("ownerId").getAsString())) {
                throw new IOException("Identity archive belongs to another world or owner");
            }
        } else {
            state = new JsonObject();
            state.addProperty("version", 1);
            state.addProperty("worldId", world.toString());
            state.addProperty("ownerId", owner.toString());
            state.addProperty("active", initialMode);
            state.addProperty("returnMode", initialMode);
            state.add("slots", new JsonObject());
        }
    }

    public String active() { return state.get("active").getAsString(); }
    public String returnMode() { return state.get("returnMode").getAsString(); }
    public boolean pending() { return state.has("pending"); }
    public JsonObject pendingSnapshot() { return state.getAsJsonObject("pending").getAsJsonObject("snapshot").deepCopy(); }
    public String pendingMode() { return state.getAsJsonObject("pending").get("mode").getAsString(); }

    public JsonObject begin(String target, JsonObject source, JsonObject empty) throws IOException {
        if (!target.matches("play|god|watch")) throw new IllegalArgumentException("Unknown identity");
        if (pending()) throw new IllegalStateException("Recover the unfinished switch first");
        var next = state.deepCopy();
        next.getAsJsonObject("slots").add(active(), source.deepCopy());
        if (target.equals("watch")) next.addProperty("returnMode", active());
        JsonObject snapshot = next.getAsJsonObject("slots").has(target)
            ? next.getAsJsonObject("slots").getAsJsonObject(target).deepCopy() : empty.deepCopy();
        var transaction = new JsonObject();
        transaction.addProperty("mode", target);
        transaction.add("snapshot", snapshot);
        next.add("pending", transaction);
        durable(next); // Source and target become durable together, before changing the player.
        return snapshot.deepCopy();
    }

    public void finish() throws IOException {
        if (!pending()) return;
        var next = state.deepCopy();
        next.addProperty("active", pendingMode());
        next.getAsJsonObject("slots").add(pendingMode(), pendingSnapshot());
        next.remove("pending");
        durable(next); // Only called after the target player.dat has been synchronously written.
    }

    private void durable(JsonObject next) throws IOException {
        Files.createDirectories(file.getParent());
        Path stage = file.resolveSibling(file.getFileName() + ".next");
        byte[] bytes = (next + "\n").getBytes(StandardCharsets.UTF_8);
        try (var channel = FileChannel.open(stage, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING,
                StandardOpenOption.WRITE)) {
            var buffer = ByteBuffer.wrap(bytes);
            while (buffer.hasRemaining()) channel.write(buffer);
            channel.force(true);
        }
        Files.move(stage, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        try (var directory = FileChannel.open(file.getParent(), StandardOpenOption.READ)) { directory.force(true); }
        state = next;
    }
}
