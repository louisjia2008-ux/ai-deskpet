package dev.deskpet.minecraft.gametest;

import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.HerPresence;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.skills.Fight;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.Blocks;
import net.minecraft.block.DoorBlock;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.entity.EntityType;
import net.minecraft.entity.mob.HostileEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

public final class DefenceTests {
    private static final String YARD = "deskpet-gametest:arena";

    @GameTest(structure = YARD, maxTicks = 140, environment = "deskpet-gametest:defence")
    public void pillagerAtDoor(TestContext c) { shooter(c, EntityType.PILLAGER); }

    @GameTest(structure = YARD, maxTicks = 140, environment = "deskpet-gametest:defence")
    public void skeletonAtDoor(TestContext c) { shooter(c, EntityType.SKELETON); }

    private void shooter(TestContext c, EntityType<? extends HostileEntity> type) {
        for (int x = 6; x <= 12; x++) for (int z = 7; z <= 17; z++)
            c.setBlockState(new BlockPos(x,1,z), Blocks.STONE);
        for (int x = 7; x <= 11; x++) for (int z = 8; z <= 12; z++)
            for (int y = 2; y <= 5; y++)
                if (x == 7 || x == 11 || z == 8 || z == 12 || y == 5)
                    c.setBlockState(new BlockPos(x,y,z), Blocks.STONE);
        var at = new BlockPos(9,2,12);
        var door = Blocks.OAK_DOOR.getDefaultState().with(DoorBlock.FACING, Direction.SOUTH).with(DoorBlock.OPEN,true);
        c.setBlockState(at, door);
        c.setBlockState(at.up(), door.with(DoorBlock.HALF, DoubleBlockHalf.UPPER));
        var her = TestBody.spawn(c, new BlockPos(9,2,10));
        OwnerBlocks.builtHome(her.abs(7,1,8), her.abs(11,5,12));
        OwnerBlocks.placed(c.getAbsolutePos(at));
        var mob = c.spawnMob(type, new BlockPos(9,2,15));
        // Keep the firing position fixed while allowing normal aim and shots.
        mob.getAttributeInstance(net.minecraft.entity.attribute.EntityAttributes.MOVEMENT_SPEED).setBaseValue(0);
        mob.equipStack(net.minecraft.entity.EquipmentSlot.MAINHAND,
            new ItemStack(type == EntityType.PILLAGER ? Items.CROSSBOW : Items.BOW));
        mob.setTarget(her.body);
        her.expect(mob.canSee(her.body), "no initial sight");
        her.run(new Fight(10, 4).holdInside(c.getAbsolutePos(at)), t -> {
            OwnerBlocks.removed(c.getAbsolutePos(at));
            t.expect(t.body.isAlive() && (!mob.isAlive() || !mob.canSee(t.body)), "still exposed " + t.body.getPos() + " to " + mob.getPos());
        });
    }

    @GameTest(structure = YARD, maxTicks = 80)
    public void unreachableTarget(TestContext c) {
        var her = TestBody.spawn(c, new BlockPos(9,2,10));
        c.spawnMob(EntityType.HUSK, new BlockPos(9,2,15)).setAiDisabled(true);
        her.run(new Fight(10,4).holdInside(her.abs(9,2,12)), t ->
            t.expect("unreachable".equals(t.outcome.reason()), "false success"));
    }

    @GameTest(structure = YARD, maxTicks = 220)
    public void zombieAfterRespawn(TestContext c) {
        var her = TestBody.spawn(c, new BlockPos(9,2,10));
        her.body.setHealth(0);
        her.body.onDeath(c.getWorld().getDamageSources().generic());
        HerPresence.respawn(her.body);
        var body = (HerBody)c.getWorld().getServer().getPlayerManager().getPlayer(her.body.getUuid());
        var at = her.abs(9,2,10);
        body.teleport(c.getWorld(), at.getX()+0.5, at.getY(), at.getZ()+0.5, java.util.Set.of(), 0,0,false);
        body.getInventory().insertStack(new ItemStack(Items.IRON_SWORD));
        var mob = c.spawnMob(EntityType.ZOMBIE, new BlockPos(9,2,13));
        mob.setTarget(body);
        var flight = new dev.deskpet.minecraft.life.skills.Flee(null);
        flight.start(body);
        c.addInstantFinalTask(() -> {
            flight.tick(body);
            if (body.squaredDistanceTo(mob) < 64) throw c.createError("escaping " + body.getPos());
            her.expect(body.isAlive() && !body.getBlockPos().equals(at), "died again");
            HerPresence.leave(body);
        });
    }

    @GameTest(structure = YARD, maxTicks = 60)
    public void threatOutsideSearchRadius(TestContext c) {
        var her = TestBody.spawn(c, new BlockPos(9,2,10));
        var mob = c.spawnMob(EntityType.CREEPER, new BlockPos(14,2,12));
        mob.setAiDisabled(true);
        her.run(new Fight(5,4,true), t ->
            t.expect(t.outcome.failed() && "unreachable".equals(t.outcome.reason()), "false success beyond radius"));
    }

    @GameTest(structure = YARD, maxTicks = 60)
    public void lostTargetIsNotAKill(TestContext c) {
        var her = TestBody.spawn(c, new BlockPos(9,2,10));
        var mob = c.spawnMob(EntityType.HUSK, new BlockPos(14,2,12));
        mob.setAiDisabled(true);
        c.waitAndRun(2, mob::discard);
        her.run(new Fight(7,4), t -> t.expect(t.outcome.failed()
            && t.outcome.facts().get("kills").getAsInt() == 0, "counted removal as kill"));
    }
}
