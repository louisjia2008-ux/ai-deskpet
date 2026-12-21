package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import net.minecraft.block.Block;
import net.minecraft.entity.LivingEntity;
import net.minecraft.item.BlockItem;
import net.minecraft.registry.Registries;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.util.Identifier;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.world.GameMode;
import net.minecraft.world.World;

/** Two tiles beside a real bed. Leave a clear space by its head for waking,
 * both doorways, and all furniture. Nothing, even a plant, may be replaced. */
public final class LayRug implements Skill {
    private final BlockPos origin;
    private final Direction facing;
    private final String item;
    private HomeDesign house;
    private Block carpet;
    private boolean walking;
    private int placed;

    public LayRug(BlockPos origin, Direction facing, String item) {
        this.origin = origin;
        this.facing = facing;
        this.item = item;
    }

    @Override public String name() { return "lay_rug"; }

    private boolean allowed(HerBody body) {
        var world = body.getWorld();
        if (!body.isAlive() || body.isSleeping() || body.isTouchingWater() || body.interactionManager.getGameMode() != GameMode.SURVIVAL
            || !world.getRegistryKey().equals(World.OVERWORLD) || !origin.isWithinDistance(body.getBlockPos(), 10)
            || !world.isDay() || world.isRaining() || !Things.threats(body, 10).isEmpty()
            || !Renovate.intact(world, house, facing, false)) return false;
        var outside = PlanService.gatheringArea(body);
        for (int z = 1; z <= 3; z++) {
            var pos = house.at(2, 1, z);
            var state = world.getBlockState(pos);
            if (!state.isAir() && (z == 3 || !state.isOf(carpet))
                || !world.getBlockState(pos.up()).isAir() || !outside.test(pos) || !world.canEntityModifyAt(body, pos)
                || OwnerBlocks.isOwners(pos.down()) || !world.getWorldBorder().contains(pos)
                || !world.getEntitiesByClass(LivingEntity.class, new Box(pos), e -> e != body && !e.isSpectator()).isEmpty()) return false;
        }
        return true;
    }

    @Override public Outcome start(HerBody body) {
        var id = Identifier.tryParse(item);
        if (facing == null || !facing.getAxis().isHorizontal() || id == null || !"minecraft".equals(id.getNamespace())
            || !(Registries.ITEM.get(id) instanceof BlockItem tile)
            || !tile.getBlock().getDefaultState().isIn(BlockTags.WOOL_CARPETS)) return Outcome.fail("target", "invalid_rug");
        carpet = tile.getBlock();
        house = new HomeDesign(origin, facing, "gable", "", 0);
        if (!allowed(body)) return Outcome.fail("target", "rug_blocked");
        int need = 0;
        for (int z = 1; z <= 2; z++) if (body.getWorld().getBlockState(house.at(2, 1, z)).isAir()) need++;
        if (need == 0) return finish(body);
        int have = body.hands.count(tile);
        if (have < need) return Outcome.material(item, need, have);
        var walk = body.navigator.start(house.at(2, 1, 3), 0);
        if (walk.failed()) return walk;
        walking = walk.running();
        return Outcome.RUNNING;
    }

    @Override public Outcome tick(HerBody body) {
        if (walking) {
            var walk = body.navigator.tick();
            if (walk.running() || walk.failed()) return walk;
            walking = false;
        }
        if (!allowed(body)) return Outcome.fail("target", "rug_blocked");
        var world = body.getWorld();
        for (int z = 1; z <= 2; z++) {
            var cell = house.at(2, 1, z);
            if (world.getBlockState(cell).isOf(carpet)) continue;
            if (body.getBoundingBox().intersects(new Box(cell)) || !body.hands.placeInto(cell, s -> s.isOf(carpet.asItem()), true).isAccepted()
                || !world.getBlockState(cell).isOf(carpet)) return Outcome.fail("target", "rug_out_of_reach");
            placed++;
            return Outcome.RUNNING;
        }
        return finish(body);
    }

    private Outcome finish(HerBody body) {
        var facts = new JsonObject();
        facts.add("site", Things.pos(origin));
        facts.addProperty("placed", placed);
        facts.add("houseBlocks", HomeScan.interior(body.getWorld(), origin, facing));
        return Outcome.ok(placed > 0, facts);
    }
}
