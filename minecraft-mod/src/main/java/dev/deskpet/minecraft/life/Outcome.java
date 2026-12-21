package dev.deskpet.minecraft.life;

import com.google.gson.JsonObject;

/**
 * How a skill ended, in the shapes the brain already understands:
 * ok (with or without progress), a reasonable wait, or a failure with one kind.
 * Kinds: target (the thing itself is the problem), start (she is stuck where she is),
 * material (something is missing), interrupted (cancelled or pre-empted), environment (the world refused).
 */
public record Outcome(Status status, boolean progress, String kind, String reason, JsonObject facts, long untilTick) {
    public enum Status { RUNNING, OK, WAIT, FAIL }

    public static final Outcome RUNNING = new Outcome(Status.RUNNING, false, null, null, null, 0);

    public static Outcome ok(boolean progress) { return new Outcome(Status.OK, progress, null, null, new JsonObject(), 0); }
    public static Outcome ok(boolean progress, JsonObject facts) { return new Outcome(Status.OK, progress, null, null, facts, 0); }
    public static Outcome waitFor(String reason, long untilTick) { return new Outcome(Status.WAIT, false, null, reason, new JsonObject(), untilTick); }
    public static Outcome fail(String kind, String reason) { return fail(kind, reason, new JsonObject()); }
    public static Outcome fail(String kind, String reason, JsonObject facts) {
        if (!kind.matches("target|start|material|interrupted|environment")) throw new IllegalArgumentException("Unknown failure kind " + kind);
        return new Outcome(Status.FAIL, false, kind, reason, facts, 0);
    }
    public static Outcome material(String need, int count, int carried) {
        var facts = new JsonObject();
        facts.addProperty("need", need);
        facts.addProperty("count", count);
        facts.addProperty("carried", carried);
        return fail("material", "missing_" + need.replace("minecraft:", ""), facts);
    }

    public boolean running() { return status == Status.RUNNING; }
    public boolean failed() { return status == Status.FAIL; }

    public Outcome withFact(String key, Number value) {
        if (facts != null) facts.addProperty(key, value);
        return this;
    }

    public JsonObject toJson() {
        var json = new JsonObject();
        switch (status) {
            case OK -> { json.addProperty("ok", true); json.addProperty("progress", progress); }
            case WAIT -> { json.addProperty("ok", true); var wait = new JsonObject(); wait.addProperty("reason", reason); wait.addProperty("untilTick", untilTick); json.add("wait", wait); }
            case FAIL -> { json.addProperty("ok", false); json.addProperty("kind", kind); json.addProperty("reason", reason); }
            case RUNNING -> json.addProperty("running", true);
        }
        if (facts != null && !facts.isEmpty()) json.add("facts", facts);
        return json;
    }
}
