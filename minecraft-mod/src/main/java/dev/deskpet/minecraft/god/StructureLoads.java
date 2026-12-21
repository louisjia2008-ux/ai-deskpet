package dev.deskpet.minecraft.god;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import net.minecraft.server.world.ChunkTicketType;
import net.minecraft.server.world.OptionalChunk;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockBox;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.world.chunk.Chunk;
import net.minecraft.world.chunk.ChunkStatus;

/** Keeps chunk preparation out of a long server tick. All methods run on the server thread. */
final class StructureLoads {
    private static final ChunkTicketType TICKET = new ChunkTicketType(2400, false, ChunkTicketType.Use.LOADING);
    private static Work work;
    private record Loading(ChunkPos pos, CompletableFuture<OptionalChunk<Chunk>> future) {}
    private static final class Work {
        final ServerWorld world;
        final List<ChunkPos> positions = new ArrayList<>();
        final List<Loading> loading = new ArrayList<>();
        final CompletableFuture<Void> result = new CompletableFuture<>();
        final long deadline = System.nanoTime() + 100_000_000_000L;
        int next;
        Work(ServerWorld world, BlockBox bounds) {
            this.world = world;
            // Finish the adjacent lighting area as well before vanilla updates neighbours.
            int minX=(bounds.getMinX()>>4)-1, maxX=(bounds.getMaxX()>>4)+1;
            int minZ=(bounds.getMinZ()>>4)-1, maxZ=(bounds.getMaxZ()>>4)+1;
            if ((long)(maxX-minX+1)*(maxZ-minZ+1)>1024) throw new IllegalArgumentException("这座建筑的范围太大了，请换一个位置");
            for(int x=minX;x<=maxX;x++) for(int z=minZ;z<=maxZ;z++) positions.add(new ChunkPos(x,z));
        }
    }
    static CompletableFuture<Void> prepare(ServerWorld world, BlockBox bounds) {
        if (work != null) throw new IllegalArgumentException("上一座建筑还在准备地形，请稍等一会儿");
        work = new Work(world,bounds); return work.result;
    }
    static void tick() {
        var current=work; if(current==null)return;
        try {
            if(System.nanoTime()>current.deadline) throw new IllegalArgumentException("准备这片地形花了太久，这次先停下，请换一个位置");
            int incomplete=0;
            for(var load:current.loading) {
                if(!load.future.isDone()) incomplete++;
                else if(!load.future.join().isPresent()) throw new IllegalArgumentException("这片地形暂时没能准备好，请换一个位置");
            }
            // At most eight chunks in flight and two new requests per tick.
            for(int count=0;count<2 && incomplete<8 && current.next<current.positions.size();count++,incomplete++) {
                var pos=current.positions.get(current.next++); var manager=current.world.getChunkManager();
                manager.addTicket(TICKET,pos,2);
                current.loading.add(new Loading(pos,manager.getChunkFutureSyncOnMainThread(pos.x,pos.z,ChunkStatus.FULL,true)));
            }
            if(current.next==current.positions.size() && current.loading.stream().allMatch(load->load.future.isDone())) {
                work=null;
                // Completing here runs the vanilla placement on this server thread while tickets are still held.
                try { current.result.complete(null); } finally { release(current); }
            }
        } catch(Exception failure) { work=null; release(current); current.result.completeExceptionally(failure); }
    }
    private static void release(Work current) {
        for(var loading:current.loading) current.world.getChunkManager().removeTicket(TICKET,loading.pos,2);
    }
    static void clear() {
        if(work!=null) { var old=work; work=null; release(old); old.result.completeExceptionally(new IllegalArgumentException("世界暂停了，这次没有生成建筑")); }
    }
}
