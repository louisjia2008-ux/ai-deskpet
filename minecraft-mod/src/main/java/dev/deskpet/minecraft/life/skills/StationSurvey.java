package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import java.util.function.Predicate;
import net.minecraft.block.Blocks;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.world.World;

/** Read-only. Pin one empty site before committing materials or asking the body to assemble anything. */
public final class StationSurvey implements Skill {
    private final BlockPos home;
    private final boolean furnace;

    public StationSurvey(BlockPos home, boolean furnace) {
        this.home = home.toImmutable();
        this.furnace = furnace;
    }

    @Override public String name() { return "station_survey"; }

    @Override public Outcome start(HerBody body) {
        ServerWorld world = body.getWorld();
        if (world.getRegistryKey() != World.OVERWORLD || !home.isWithinDistance(body.getBlockPos(), 24))
            return Outcome.fail("target", "station_out_of_range");
        var outside = PlanService.gatheringArea(body);
        // Start from the actual standing position. The footprint extends south
        // from the output chest. Nothing is cleared or flattened for this task.
        BlockPos stand = Navigator.nearestLand(world, body.getBlockPos(), 1800, false, at -> {
            BlockPos base = furnace ? at.east() : at.north();
            return home.isWithinDistance(base, 20) && Math.abs(home.getY() - base.getY()) <= 4
                && base.isWithinDistance(body.getBlockPos(), 28) && home.getSquaredDistance(base) >= 7 * 7
                && world.isSkyVisible(at) && fits(world, base, outside);
        });
        if (stand == null) return Outcome.fail("target", "station_no_site");
        BlockPos base = furnace ? stand.east() : stand.north();
        var facts = new JsonObject();
        facts.add("chest", Things.pos(base));
        return Outcome.ok(true, facts);
    }

    private boolean fits(ServerWorld world, BlockPos base, Predicate<BlockPos> outside) {
        int depth = furnace ? 3 : 1, height = furnace ? 4 : 2;
        for (BlockPos pos : BlockPos.iterate(base.add(-1, -1, -1), base.add(2, height, depth))) {
            if (world.isOutOfHeightLimit(pos) || !world.getWorldBorder().contains(pos)
                || !world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4)
                || !outside.test(pos) || OwnerBlocks.isKept(pos)) return false;
            var state = world.getBlockState(pos);
            if (pos.getY() < base.getY()) {
                if (OwnerBlocks.nearHome(pos, 2) || OwnerBlocks.nearPlacement(pos)
                    || !(state.isIn(BlockTags.DIRT) || state.isIn(BlockTags.BASE_STONE_OVERWORLD)
                         || state.isIn(BlockTags.TERRACOTTA) || state.isOf(Blocks.SANDSTONE))
                    || !state.isSideSolidFullSquare(world, pos, Direction.UP)) return false;
            } else if (!state.isAir() || world.isReceivingRedstonePower(pos)) return false;
        }
        return true;
    }

    @Override public Outcome tick(HerBody body) { return Outcome.fail("target", "station_no_site"); }
}
