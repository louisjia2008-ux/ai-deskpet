package dev.deskpet.minecraft.god;

import java.util.ArrayDeque;
import java.util.Deque;

public final class GodSafety {
    private final Deque<Long> hostiles = new ArrayDeque<>();
    private final java.nio.file.Path file;
    public GodSafety() { this.file = null; }
    public GodSafety(java.nio.file.Path file) {
        this.file = file;
        try {
            if (java.nio.file.Files.exists(file)) {
                var array = com.google.gson.JsonParser.parseString(java.nio.file.Files.readString(file)).getAsJsonArray();
                for (var time : array) hostiles.addLast(time.getAsLong());
            }
        } catch (Exception error) { throw new IllegalStateException("召唤记录暂时打不开，请检查世界存档", error); }
    }
    public static boolean distanceAllowed(double squaredDistance) { return squaredDistance >= 12 * 12; }
    public boolean canSummon(long now) {
        while (!hostiles.isEmpty() && now - hostiles.peekFirst() >= 300_000) hostiles.removeFirst();
        return hostiles.size() < 8;
    }
    public void summoned(long now) {
        if (!canSummon(now)) throw new IllegalArgumentException("这五分钟已经召唤了八只怪物，请稍等");
        hostiles.addLast(now);
        if (file == null) return;
        try {
            java.nio.file.Files.createDirectories(file.getParent());
            var stage = file.resolveSibling(file.getFileName() + ".next");
            var array = new com.google.gson.JsonArray(); hostiles.forEach(array::add);
            java.nio.file.Files.writeString(stage, array + "\n");
            try (var channel = java.nio.channels.FileChannel.open(stage, java.nio.file.StandardOpenOption.WRITE)) { channel.force(true); }
            java.nio.file.Files.move(stage, file, java.nio.file.StandardCopyOption.ATOMIC_MOVE, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            try (var channel = java.nio.channels.FileChannel.open(file.getParent(), java.nio.file.StandardOpenOption.READ)) { channel.force(true); }
        } catch (java.io.IOException failure) { throw new IllegalStateException("没能保存召唤记录，这次先不召唤", failure); }
    }
}
