package dev.deskpet.minecraft.life;

import com.mojang.serialization.Codec;
import com.mojang.serialization.codecs.RecordCodecBuilder;
import java.util.HashMap;
import java.util.Map;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.world.PersistentState;
import net.minecraft.world.PersistentStateType;

/** A receipt for a batch actually loaded into an empty furnace. Never inferred from a nearby stack. */
public final class FurnaceWork extends PersistentState {
    public record Batch(BlockPos at, String input, String output, int left, String kind, boolean needsFuel) {
        public Batch(BlockPos at, String input, String output, int left) {
            this(at, input, output, left, "furnace", false);
        }

        public boolean atStation() { return !"furnace".equals(kind); }

        public boolean uses(BlockPos cell) {
            return at.equals(cell) || atStation() && (at.up().equals(cell)
                || ("smelter".equals(kind) && (at.up(2).equals(cell) || at.up(3).equals(cell) || at.east().up(2).equals(cell))));
        }

        static final Codec<Batch> CODEC = RecordCodecBuilder.create(instance -> instance.group(
            BlockPos.CODEC.fieldOf("at").forGetter(Batch::at),
            Codec.STRING.fieldOf("input").forGetter(Batch::input),
            Codec.STRING.fieldOf("output").forGetter(Batch::output),
            Codec.intRange(1, 64).fieldOf("left").forGetter(Batch::left),
            Codec.STRING.optionalFieldOf("kind", "furnace").forGetter(Batch::kind),
            Codec.BOOL.optionalFieldOf("needsFuel", false).forGetter(Batch::needsFuel)
        ).apply(instance, Batch::new));
    }

    private static final Codec<FurnaceWork> CODEC = Codec.unboundedMap(Codec.STRING, Batch.CODEC)
        .xmap(FurnaceWork::new, work -> work.batches).fieldOf("batches").codec();
    private static final PersistentStateType<FurnaceWork> TYPE =
        new PersistentStateType<>("deskpet_furnace_work", () -> new FurnaceWork(Map.of()), CODEC, null);
    private final Map<String, Batch> batches;

    private FurnaceWork(Map<String, Batch> batches) { this.batches = new HashMap<>(batches); }

    private static FurnaceWork in(ServerWorld world) {
        return world.getPersistentStateManager().getOrCreate(TYPE);
    }

    public static Batch pending(HerBody body) {
        return in(body.getWorld()).batches.get(body.getUuidAsString());
    }

    public static void record(HerBody body, Batch batch) {
        FurnaceWork work = in(body.getWorld());
        work.batches.put(body.getUuidAsString(), batch);
        work.markDirty();
    }

    public static void took(HerBody body, Batch batch, int count) {
        FurnaceWork work = in(body.getWorld());
        if (!work.batches.remove(body.getUuidAsString(), batch)) return;
        if (count < batch.left()) work.batches.put(body.getUuidAsString(),
            new Batch(batch.at(), batch.input(), batch.output(), batch.left() - count, batch.kind(), batch.needsFuel()));
        work.markDirty();
    }

    /** Another player opened or broke it. Stop attributing any output here to her. */
    public static void release(ServerWorld world, BlockPos at) {
        FurnaceWork work = in(world);
        if (work.batches.values().removeIf(batch -> batch.uses(at))) work.markDirty();
    }
}
