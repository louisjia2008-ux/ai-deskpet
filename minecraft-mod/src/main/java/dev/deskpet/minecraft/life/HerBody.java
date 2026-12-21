package dev.deskpet.minecraft.life;

import com.mojang.authlib.GameProfile;
import net.minecraft.entity.attribute.EntityAttributes;
import net.minecraft.network.packet.c2s.common.SyncedClientOptions;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.PlayerInput;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.GameMode;

/**
 * Her body: an ordinary survival player that no client drives. Movement goes through the vanilla
 * player tick, collision, gravity, hunger and damage; only the inputs come from her skills.
 */
public final class HerBody extends ServerPlayerEntity {
    private float forwardInput;
    private float sidewaysInput;
    private boolean jumpInput;
    private boolean sneakInput;
    private boolean sprintInput;
    // The vanilla food callback runs on the server thread, including for the last item of a stack.
    private long portionsConsumed;
    private String lastFood;

    public void consumedFood(net.minecraft.item.Item item) {
        portionsConsumed++;
        lastFood = Things.id(item);
    }

    public long portionsConsumed() { return portionsConsumed; }
    public String lastFood() { return lastFood; }

    private final DropGuard dropGuard = new DropGuard();

    @Override
    public void takeKnockback(double strength, double x, double z) {
        var before = getVelocity();
        super.takeKnockback(strength, x, z);
        if (!before.equals(getVelocity())) dropGuard.knockedBack();
    }

    @Override
    public void move(net.minecraft.entity.MovementType type, Vec3d movement) {
        super.move(type, type == net.minecraft.entity.MovementType.SELF && dropGuard != null
            ? dropGuard.clip(this, movement) : movement);
    }

    public final HeatReflex heat = new HeatReflex();
    public final Navigator navigator = new Navigator(this);
    public final Hands hands = new Hands(this);

    public HerBody(MinecraftServer server, ServerWorld world, GameProfile profile, SyncedClientOptions options) {
        super(server, world, profile, options);
    }

    public void look(float yaw, float pitch) {
        setYaw(MathHelper.wrapDegrees(yaw));
        setHeadYaw(getYaw());
        setBodyYaw(getYaw());
        setPitch(MathHelper.clamp(pitch, -90, 90));
    }

    public void setMovement(float forward, float sideways, boolean jump, boolean sneak, boolean sprint) {
        forwardInput = MathHelper.clamp(forward, -1, 1);
        sidewaysInput = MathHelper.clamp(sideways, -1, 1);
        jumpInput = jump;
        sneakInput = sneak;
        sprintInput = sprint;
    }

    public void stopMovement() {
        setMovement(0, 0, false, false, false);
    }

    /**
     * Sand or gravel landing in her feet cell leaves her inside it. A client pushes its player out of a block like
     * that; nothing does for her, so step out the way a client would: to the nearest open side, else up onto it.
     */
    private void pushOutOfBlocks() {
        var world = getWorld();
        if (world.isSpaceEmpty(this, getBoundingBox().contract(1.0e-4))) return;
        BlockPos feet = getBlockPos();
        double fx = getX() - feet.getX(), fz = getZ() - feet.getZ();
        Direction[] sides = {Direction.WEST, Direction.EAST, Direction.NORTH, Direction.SOUTH};
        java.util.Arrays.sort(sides, java.util.Comparator.comparingDouble(side -> switch (side) {
            case WEST -> fx; case EAST -> 1 - fx; case NORTH -> fz; default -> 1 - fz; }));
        java.util.List<BlockPos> cells = new java.util.ArrayList<>();
        for (Direction side : sides) cells.add(feet.offset(side));
        cells.add(feet.up());
        for (BlockPos cell : cells) {
            Vec3d to = Vec3d.ofBottomCenter(cell);
            if (!world.isSpaceEmpty(this, getDimensions(getPose()).getBoxAt(to).contract(1.0e-4))) continue;
            setPosition(to);
            setVelocity(Vec3d.ZERO);
            return;
        }
    }

    @Override
    public boolean isControlledByPlayer() {
        // No client simulates this entity: use server collision and fall damage.
        return false;
    }

    @Override
    public void tick() {
        if (getGameMode() != GameMode.SURVIVAL) changeGameMode(GameMode.SURVIVAL);
        getAbilities().flying = false;
        super.tick();
        if (isAlive() && !isRemoved()) {
            setPlayerInput(new PlayerInput(forwardInput > 0, forwardInput < 0,
                sidewaysInput > 0, sidewaysInput < 0, jumpInput || isSubmergedInWater(), sneakInput, sprintInput));
            setSneaking(sneakInput);
            setSprinting(sprintInput && forwardInput > 0 && !sneakInput && !isUsingItem()
                && getHungerManager().getFoodLevel() > 6);
            // Anyone in deep water keeps kicking up for air, whatever else they are doing.
            setJumping(jumpInput || isSubmergedInWater());
            float slowdown = isInSneakingPose() || sneakInput
                ? (float) getAttributeValue(EntityAttributes.SNEAKING_SPEED) : 1;
            if (isUsingItem()) slowdown *= 0.2f;
            forwardSpeed = forwardInput * slowdown;
            sidewaysSpeed = sidewaysInput * slowdown;
        }
        double beforeX = getX(), beforeY = getY(), beforeZ = getZ();
        playerTick();
        // A client reports movement, which is where vanilla charges walking and sprinting hunger. Do the same from server physics.
        if (isAlive() && !isRemoved() && !hasVehicle()) increaseTravelMotionStats(getX() - beforeX, getY() - beforeY, getZ() - beforeZ);
        if (isAlive() && !isRemoved() && !hasVehicle() && !isSleeping()) pushOutOfBlocks();
        // A real client reports its position; this body updates chunk tracking from server physics.
        if (!isRemoved() && getWatchedSection() != null
            && (getWatchedSection().getSectionX() != (getBlockX() >> 4)
                || getWatchedSection().getSectionY() != (getBlockY() >> 4)
                || getWatchedSection().getSectionZ() != (getBlockZ() >> 4))) {
            getWorld().getChunkManager().updatePosition(this);
        }
    }
}
