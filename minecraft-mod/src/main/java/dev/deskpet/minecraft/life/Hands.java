package dev.deskpet.minecraft.life;

import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.entity.Entity;
import net.minecraft.entity.LivingEntity;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.BlockItem;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.network.packet.c2s.play.PlayerActionC2SPacket.Action;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.screen.GenericContainerScreenHandler;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.util.ActionResult;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

/** Everything her hands do goes through the vanilla interaction entry points, within normal reach and sight. */
public final class Hands {
    public static final double REACH = 4.5;
    private final HerBody body;
    private Dig dig;

    Hands(HerBody body) {
        this.body = body;
    }

    // ---- inventory -------------------------------------------------------------------------

    public int count(Predicate<ItemStack> match) {
        var inventory = body.getInventory();
        int total = 0;
        for (int slot = 0; slot < inventory.size(); slot++) if (match.test(inventory.getStack(slot))) total += inventory.getStack(slot).getCount();
        return total;
    }

    public int count(Item item) { return count(stack -> stack.isOf(item)); }

    /** Hold the first stack that matches, moving it into the hotbar if needed. */
    public boolean hold(Predicate<ItemStack> match) {
        if (body.isUsingItem() || dig != null) return false;
        var inventory = body.getInventory();
        if (!inventory.getSelectedStack().isEmpty() && match.test(inventory.getSelectedStack())) return true;
        for (int slot = 0; slot < PlayerInventory.MAIN_SIZE; slot++) {
            ItemStack stack = inventory.getStack(slot);
            if (stack.isEmpty() || !match.test(stack)) continue;
            if (PlayerInventory.isValidHotbarIndex(slot)) inventory.setSelectedSlot(slot);
            else inventory.swapSlotWithHotbar(slot);
            return true;
        }
        return false;
    }

    public boolean hold(Item item) { return hold(stack -> stack.isOf(item)); }

    /** The best tool she carries for this block, or bare hands when none is faster. */
    public void holdBestToolFor(BlockState state) {
        var inventory = body.getInventory();
        // Shears preserve the web itself. For bed material use the vanilla
        // tool that drops string, even when shears occupy the first slot.
        if (state.isOf(Blocks.COBWEB) && hold(stack -> stack.isIn(ItemTags.SWORDS)
            && stack.getDamage() + 2 < stack.getMaxDamage())) return;
        // Shearing wild grass or ferns gives the plant itself. An empty hand or
        // any ordinary item gives the vanilla seed roll, even with a full hotbar.
        if (state.isOf(Blocks.SHORT_GRASS) || state.isOf(Blocks.TALL_GRASS)
            || state.isOf(Blocks.FERN) || state.isOf(Blocks.LARGE_FERN)) {
            if (!inventory.getSelectedStack().isOf(Items.SHEARS)) return;
            for (int slot = 0; slot < PlayerInventory.MAIN_SIZE; slot++) {
                if (inventory.getStack(slot).isOf(Items.SHEARS)) continue;
                if (PlayerInventory.isValidHotbarIndex(slot)) inventory.setSelectedSlot(slot);
                else inventory.swapSlotWithHotbar(slot);
                return;
            }
            return;
        }
        int bestSlot = -1;
        float bestSpeed = 1.0f;
        for (int slot = 0; slot < PlayerInventory.MAIN_SIZE; slot++) {
            ItemStack stack = inventory.getStack(slot);
            if (stack.isEmpty() || spent(stack)) continue;
            float speed = stack.getMiningSpeedMultiplier(state);
            if (state.isToolRequired() && !stack.isSuitableFor(state)) continue;
            if (speed > bestSpeed) { bestSpeed = speed; bestSlot = slot; }
        }
        if (bestSlot >= 0) { final int chosen = bestSlot; hold(stack -> stack == inventory.getStack(chosen)); }
        else if (!inventory.getSelectedStack().isEmpty() && inventory.getSelectedStack().isDamageable()) {
            // Don't wear a tool down on something it doesn't help with.
            for (int slot = 0; slot < 9; slot++) if (inventory.getStack(slot).isEmpty()) { inventory.setSelectedSlot(slot); break; }
        }
    }

    static boolean spent(ItemStack stack) {
        return stack.isDamageable() && stack.getDamage() >= stack.getMaxDamage() - 1;
    }

    public boolean canHarvest(BlockState state) {
        if (!state.isToolRequired()) return true;
        var inventory = body.getInventory();
        for (int slot = 0; slot < PlayerInventory.MAIN_SIZE; slot++) {
            var stack = inventory.getStack(slot);
            if (stack.isSuitableFor(state) && !spent(stack)) return true;
        }
        return false;
    }

    /** Her hardest-hitting sword, or an axe when she has no sword. */
    public void holdWeapon() {
        if (body.isUsingItem() || dig != null) return;
        var inventory = body.getInventory();
        int slot = Wardrobe.bestWeapon(inventory);
        if (slot < 0) return;
        if (PlayerInventory.isValidHotbarIndex(slot)) inventory.setSelectedSlot(slot);
        else inventory.swapSlotWithHotbar(slot);
    }

    // ---- looking ---------------------------------------------------------------------------

    public boolean aimAt(Vec3d point) {
        Vec3d delta = point.subtract(body.getEyePos());
        if (delta.lengthSquared() < 1.0e-10) return false;
        body.look((float) Math.toDegrees(Math.atan2(-delta.x, delta.z)), (float) -Math.toDegrees(Math.atan2(delta.y, delta.horizontalLength())));
        return true;
    }

    private BlockHitResult raycast(Vec3d start, Vec3d end) {
        return body.getWorld().raycast(new RaycastContext(start, end, RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.NONE, body));
    }

    private double reach() {
        return Math.min(REACH, body.getBlockInteractionRange());
    }

    public boolean withinReach(BlockPos pos) {
        return body.getEyePos().squaredDistanceTo(Vec3d.ofCenter(pos)) <= MathHelper.square(reach() + 0.4);
    }

    /** A point on the block she can actually see from where she stands, or null. With a face, a point on that face. */
    public BlockHitResult visible(BlockPos pos, Direction face) {
        return visibleFrom(body.getEyePos(), pos, face);
    }

    // Navigation may check a candidate stance. Actual interactions always recheck from her real eyes.
    public BlockHitResult visibleFrom(Vec3d eyes, BlockPos pos, Direction face) {
        BlockState state = body.getWorld().getBlockState(pos);
        var shape = state.getOutlineShape(body.getWorld(), pos);
        if (shape.isEmpty()) return null;
        double[] spots = {0.5, 0.2, 0.8};
        for (var box : shape.getBoundingBoxes()) {
            java.util.List<Vec3d> points = new java.util.ArrayList<>();
            if (face == null) {
                Vec3d centre = Vec3d.of(pos).add(box.getCenter());
                points.add(centre);
                for (Direction side : Direction.values()) points.add(faceCentre(pos, box, side));
                // Then the rest of each face: the middle of a face can be hidden behind an edge while a corner shows
                // (the block diagonally below in front of her, when digging a stair down).
                for (Direction side : Direction.values()) for (double u : spots) for (double v : spots)
                    if (u != 0.5 || v != 0.5) points.add(facePoint(pos, box, side, u, v));
            } else {
                for (double u : spots) for (double v : spots) points.add(facePoint(pos, box, face, u, v));
            }
            for (Vec3d point : points) {
                if (point.squaredDistanceTo(eyes) > MathHelper.square(reach())) continue;
                Vec3d ray = point.subtract(eyes);
                if (ray.lengthSquared() < 1.0e-6) continue;
                BlockHitResult hit = raycast(eyes, eyes.add(ray.normalize().multiply(reach())));
                if (hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(pos) && (face == null || hit.getSide() == face)) return hit;
            }
        }
        return null;
    }

    private static Vec3d faceCentre(BlockPos pos, net.minecraft.util.math.Box box, Direction side) {
        return facePoint(pos, box, side, 0.5, 0.5);
    }

    private static Vec3d facePoint(BlockPos pos, net.minecraft.util.math.Box box, Direction side, double u, double v) {
        double inset = 0.001;
        double x = box.minX + (box.maxX - box.minX) * u, y = box.minY + (box.maxY - box.minY) * v, z = box.minZ + (box.maxZ - box.minZ) * u;
        switch (side) {
            case UP -> { y = box.maxY - inset; z = box.minZ + (box.maxZ - box.minZ) * v; }
            case DOWN -> { y = box.minY + inset; z = box.minZ + (box.maxZ - box.minZ) * v; }
            case EAST -> x = box.maxX - inset;
            case WEST -> x = box.minX + inset;
            case SOUTH -> { z = box.maxZ - inset; x = box.minX + (box.maxX - box.minX) * u; }
            case NORTH -> { z = box.minZ + inset; x = box.minX + (box.maxX - box.minX) * u; }
        }
        return Vec3d.of(pos).add(x, y, z);
    }

    // ---- digging ---------------------------------------------------------------------------

    public boolean digging() { return dig != null; }

    /** Start breaking a block she can see. Owner-placed blocks are refused here, below every skill. */
    /** Why the last {@link #startDig} refused, for reports. */
    public String digRefusal = null;
    /** The block she means to dig once the snow layer in the way is gone. */
    private BlockPos thenDig;
    private boolean thenHomeWork;

    public boolean startDig(BlockPos pos) {
        return startDig(pos, false);
    }

    /** {@code homeWork}: building or mending her hut, the one job that may dig inside it. */
    public boolean startDig(BlockPos pos, boolean homeWork) {
        return startDig(pos, homeWork, false);
    }

    /** Only an autonomous mining shift may reserve the iron pick for ores that require it. */
    public boolean startMineCut(BlockPos pos, boolean keepIron) {
        return startDig(pos, false, keepIron);
    }

    private boolean startDig(BlockPos pos, boolean homeWork, boolean keepIron) {
        digRefusal = null;
        if (dig != null) { digRefusal = "already_digging"; return false; }
        if (!body.isAlive() || body.isUsingItem()) { digRefusal = "busy"; return false; }
        var world = body.getWorld();
        BlockState before = world.getBlockState(pos);
        if (before.isAir()) { digRefusal = "air"; return false; }
        if (OwnerBlocks.isOwners(pos)) { digRefusal = "owners_block"; return false; }
        if (!homeWork && OwnerBlocks.inHome(pos)) { digRefusal = "her_home"; return false; }
        if (!world.canEntityModifyAt(body, pos)) { digRefusal = "protected"; return false; }
        if (!keepIron || !hold(stack -> stack.isOf(Items.STONE_PICKAXE) && !spent(stack) && stack.isSuitableFor(before)))
            holdBestToolFor(before);
        BlockHitResult hit = visible(pos, null);
        for (int cleared = 0; hit == null && cleared < 3 && clearClutterToward(pos); cleared++) hit = visible(pos, null);
if (hit == null) {
            // Snow lying on the ground she wants to dig: not one hit like grass, but a few, then the ground under it.
            BlockPos cover = softCoverToward(pos);
            if (cover != null) {
                BlockState coverState = world.getBlockState(cover);
                BlockHitResult coverHit = visible(cover, null);
                float coverDelta = coverState.calcBlockBreakingDelta(body, world, cover);
                if (coverHit != null && coverDelta > 0) {
                    holdBestToolFor(coverState);
                    aimAt(coverHit.getPos());
                    dig = new Dig(cover.toImmutable(), coverHit.getSide(), coverState, body.getMainHandStack(), world.getServer().getTicks(), coverDelta);
                    thenDig = pos.toImmutable();
                    thenHomeWork = homeWork;
                    body.swingHand(Hand.MAIN_HAND, true);
                    breakAction(dig, Action.START_DESTROY_BLOCK);
                    dig.brokeOnStart = world.getBlockState(dig.pos).isAir();
                    return true;
                }
            }
        }
        if (hit == null) { digRefusal = "not_visible:" + Things.id(before.getBlock()) + "@" + pos.toShortString() + "/her " + body.getBlockPos().toShortString(); return false; }
        float delta = before.calcBlockBreakingDelta(body, world, pos);
        if (delta <= 0) { digRefusal = "unbreakable"; return false; }
        aimAt(hit.getPos());
        dig = new Dig(pos.toImmutable(), hit.getSide(), before, body.getMainHandStack(), world.getServer().getTicks(), delta);
        body.swingHand(Hand.MAIN_HAND, true);
        breakAction(dig, Action.START_DESTROY_BLOCK);
        dig.brokeOnStart = world.getBlockState(dig.pos).isAir();
        return true;
    }

    /** RUNNING while breaking; OK when gone; FAIL when the block, tool or sight changed. */
    public Outcome tickDig() {
        Outcome step = tickOneDig();
        if (step.running() || thenDig == null) return step;
        BlockPos next = thenDig;
        boolean homeWork = thenHomeWork;
        thenDig = null;
        if (step.failed()) return step;
        // The snow is gone: now the block under it.
        if (startDig(next, homeWork)) return Outcome.RUNNING;
        return Outcome.fail("target", digRefusal != null ? digRefusal : "could_not_dig");
    }

    /**
     * Snow layers (and the like) lying between her eyes and the block: soft, no collision, but more than one hit.
     * Null when what is in the way is anything else.
     */
    private BlockPos softCoverToward(BlockPos pos) {
        var world = body.getWorld();
        BlockHitResult hit = raycast(body.getEyePos(), Vec3d.ofCenter(pos));
        if (hit.getType() != HitResult.Type.BLOCK || hit.getBlockPos().equals(pos)) return null;
        BlockPos in = hit.getBlockPos();
        BlockState state = world.getBlockState(in);
        if (state.isAir() || !state.isReplaceable() || !state.getFluidState().isEmpty() || !state.getCollisionShape(world, in).isEmpty()) return null;
        float hardness = state.getHardness(world, in);
        if (hardness <= 0 || hardness > 0.5f || OwnerBlocks.isKept(in) || !world.canEntityModifyAt(body, in)) return null;
        return in;
    }

    private Outcome tickOneDig() {
        if (dig == null) return Outcome.fail("interrupted", "not_digging");
        var world = body.getWorld();
        BlockState current = world.getBlockState(dig.pos);
        if (dig.brokeOnStart) { dig = null; return current.isAir() ? Outcome.ok(true) : Outcome.fail("target", "block_changed"); }
        if (!body.isAlive()) return failDig("interrupted", "body_unavailable");
        if (current.isAir() || !current.getFluidState().isEmpty() && current.getBlock() != dig.before.getBlock()) { dig = null; return Outcome.ok(false); }
        if (current != dig.before) {
            // The same ground in a new state while she digs it (exposed dirt grown over with grass, grass gone to
            // dirt): still the block she is digging. Anything else is a real change.
            boolean same = current.getBlock() == dig.before.getBlock()
                || current.isIn(net.minecraft.registry.tag.BlockTags.DIRT) && dig.before.isIn(net.minecraft.registry.tag.BlockTags.DIRT);
            if (!same) return failDig("target", "block_changed");
            dig.before = current;
        }
        // Bare hands can fill with something she just picked up; only a real tool leaving her hand stops the dig.
        if (!dig.tool.isEmpty() && !ItemStack.areItemsAndComponentsEqual(dig.tool, body.getMainHandStack())) return failDig("interrupted", "tool_changed");
        BlockHitResult hit = visible(dig.pos, null);
        if (hit == null) return failDig("target", "out_of_sight");
        aimAt(hit.getPos());
        int tick = world.getServer().getTicks();
        float delta = current.calcBlockBreakingDelta(body, world, dig.pos);
        if (tick != dig.lastTick) { dig.progress += delta; dig.lastTick = tick; dig.elapsed++; }
        if (Math.min(dig.progress, delta * dig.elapsed) + 1.0e-6 < 1) {
            if (dig.elapsed % 4 == 0) body.swingHand(Hand.MAIN_HAND, true);
            if (dig.elapsed > 600) return failDig("target", "too_slow");
            return Outcome.RUNNING;
        }
        breakAction(dig, Action.STOP_DESTROY_BLOCK);
        boolean gone = world.getBlockState(dig.pos) != dig.before;
        dig = null;
        return gone ? Outcome.ok(true) : Outcome.fail("environment", "break_refused");
    }

    /**
     * A dead bush, grass or flower between her eyes and the block: a player swats it away in one hit.
     * Breaks it and returns true; false when what is in the way is a real block (or nothing).
     */
    private boolean clearClutterToward(BlockPos pos) {
        var world = body.getWorld();
        Vec3d eyes = body.getEyePos(), centre = Vec3d.ofCenter(pos);
        BlockHitResult hit = raycast(eyes, centre);
        if (hit.getType() != HitResult.Type.BLOCK || hit.getBlockPos().equals(pos)) return false;
        BlockPos in = hit.getBlockPos();
        BlockState state = world.getBlockState(in);
        if (state.isAir() || !state.getFluidState().isEmpty() || !state.getCollisionShape(world, in).isEmpty()) return false;
        if (state.getHardness(world, in) != 0 || OwnerBlocks.isKept(in) || !world.canEntityModifyAt(body, in)) return false;
        aimAt(hit.getPos());
        body.swingHand(Hand.MAIN_HAND, true);
        body.interactionManager.processBlockBreakingAction(in, Action.START_DESTROY_BLOCK, hit.getSide(), world.getTopYInclusive(), 0);
        return !world.getBlockState(in).equals(state);
    }

    private Outcome failDig(String kind, String reason) {
        cancelDig();
        return Outcome.fail(kind, reason);
    }

    public void cancelDig() {
        thenDig = null;
        if (dig != null) {
            breakAction(dig, Action.ABORT_DESTROY_BLOCK);
            dig = null;
        }
    }

    private void breakAction(Dig action, Action phase) {
        body.interactionManager.processBlockBreakingAction(action.pos, phase, action.face, body.getWorld().getTopYInclusive(), 0);
    }

    // ---- placing and using -----------------------------------------------------------------

    /**
     * Place the held block into {@code cell} by clicking a visible face of a neighbouring solid block.
     * Returns the vanilla result; FAIL when no face is visible.
     */
    public ActionResult placeInto(BlockPos cell, Predicate<ItemStack> item) {
        return placeInto(cell, item, false);
    }

    /** Upright lights and bottom slabs need a click on the floor, even if a wall is closer. */
    public ActionResult placeInto(BlockPos cell, Predicate<ItemStack> item, boolean onTop) {
        if (dig != null || !body.isAlive() || body.isUsingItem()) return ActionResult.FAIL;
        if (!hold(stack -> stack.getItem() instanceof BlockItem && item.test(stack))) return ActionResult.FAIL;
        var world = body.getWorld();
        BlockState here = world.getBlockState(cell);
        if (!onTop && !here.isAir() && here.isReplaceable() && !here.getOutlineShape(world, cell).isEmpty()) {
            // Grass, snow, flowers in the cell: click them and the block replaces them, as for a player.
            BlockHitResult hit = visible(cell, null);
            if (hit != null) {
                aimAt(hit.getPos());
                ActionResult result = body.interactionManager.interactBlock(body, world, body.getMainHandStack(), Hand.MAIN_HAND, hit);
                if (result.isAccepted()) { body.swingHand(Hand.MAIN_HAND, true); return result; }
            }
        }
        Direction[] order = {Direction.DOWN, Direction.NORTH, Direction.SOUTH, Direction.EAST, Direction.WEST, Direction.UP};
        for (Direction toward : order) {
            if (onTop && toward != Direction.DOWN) continue;
            BlockPos support = cell.offset(toward);
            BlockState supportState = world.getBlockState(support);
            if (supportState.isAir() || supportState.isReplaceable() || !supportState.getFluidState().isEmpty() && supportState.getCollisionShape(world, support).isEmpty()) continue;
            BlockHitResult hit = visible(support, toward.getOpposite());
            if (hit == null) continue;
            aimAt(hit.getPos());
            boolean sneaking = body.isSneaking();
            body.setSneaking(true); // click the support's face, never open it
            try {
                ActionResult result = body.interactionManager.interactBlock(body, world, body.getMainHandStack(), Hand.MAIN_HAND, hit);
                if (result.isAccepted()) body.swingHand(Hand.MAIN_HAND, true);
                return result;
            } finally {
                body.setSneaking(sneaking);
            }
        }
        return ActionResult.FAIL;
    }

    /** Press use on a block: doors, gates, beds, chests, crafting tables. */
    public boolean use(BlockPos pos) {
        if (dig != null || !body.isAlive() || body.isUsingItem()) return false;
        BlockHitResult hit = visible(pos, null);
        if (hit == null) return false;
        aimAt(hit.getPos());
        boolean sneaking = body.isSneaking();
        body.setSneaking(false);
        try {
            ActionResult result = body.interactionManager.interactBlock(body, body.getWorld(), body.getMainHandStack(), Hand.MAIN_HAND, hit);
            if (result.isAccepted()) body.swingHand(Hand.MAIN_HAND, true);
            return result.isAccepted();
        } finally {
            body.setSneaking(sneaking);
        }
    }

    /** Use the held item on a block face (hoe on dirt, seeds on farmland, bone meal). */
    public boolean useItemOn(BlockPos pos, Direction face, Predicate<ItemStack> item) {
        if (dig != null || !body.isAlive() || body.isUsingItem() || !hold(item)) return false;
        BlockHitResult hit = visible(pos, face);
        if (hit == null) return false;
        aimAt(hit.getPos());
        boolean sneaking = body.isSneaking();
        body.setSneaking(true);
        try {
            ActionResult result = body.interactionManager.interactBlock(body, body.getWorld(), body.getMainHandStack(), Hand.MAIN_HAND, hit);
            if (result.isAccepted()) body.swingHand(Hand.MAIN_HAND, true);
            return result.isAccepted();
        } finally {
            body.setSneaking(sneaking);
        }
    }

    // ---- chests ----------------------------------------------------------------------------

    public boolean chestOpen() {
        return body.currentScreenHandler instanceof GenericContainerScreenHandler chest && chest.canUse(body);
    }

    /** Bounded chest transfer: ordinary pickup/right clicks keep the rest of the source stack in its slot. */
    public int moveChestExact(Predicate<ItemStack> match, boolean take, int limit) {
        if (!(body.currentScreenHandler instanceof GenericContainerScreenHandler chest) || !chest.canUse(body)
            || !chest.getCursorStack().isEmpty()) return 0;
        return moveContainer(chest, chest.getInventory().size(), match, take, limit);
    }

    /** Only deposit into an empty hopper whose screen she just opened. */
    public int feedHopper(Predicate<ItemStack> match, int limit) {
        if (!(body.currentScreenHandler instanceof net.minecraft.screen.HopperScreenHandler hopper)
            || !hopper.canUse(body) || !hopper.getCursorStack().isEmpty()) return 0;
        for (int index = 0; index < 5; index++) if (hopper.getSlot(index).hasStack()) return 0;
        return moveContainer(hopper, 5, match, false, limit);
    }

    private int moveContainer(net.minecraft.screen.ScreenHandler chest, int containerSlots, Predicate<ItemStack> match,
                              boolean take, int limit) {
        int moved = 0;
        int start = take ? 0 : containerSlots, end = take ? containerSlots : chest.slots.size();
        int destinationStart = take ? containerSlots : 0, destinationEnd = take ? chest.slots.size() : containerSlots;
        for (int source = start; source < end && moved < limit; source++) {
            ItemStack stack = chest.getSlot(source).getStack();
            if (stack.isEmpty() || !match.test(stack)) continue;
            if (stack.getCount() <= limit - moved) {
                int before = stack.getCount();
                chest.onSlotClick(source, 0, SlotActionType.QUICK_MOVE, body);
                moved += before - chest.getSlot(source).getStack().getCount();
                continue;
            }
            chest.onSlotClick(source, 0, SlotActionType.PICKUP, body);
            for (int destination = destinationStart; destination < destinationEnd && moved < limit && !chest.getCursorStack().isEmpty(); destination++) {
                var slot = chest.getSlot(destination);
                ItemStack current = slot.getStack(), cursor = chest.getCursorStack();
                if (!slot.canInsert(cursor) || !current.isEmpty() && !ItemStack.areItemsAndComponentsEqual(current, cursor)) continue;
                int room = slot.getMaxItemCount(cursor) - current.getCount();
                int count = Math.min(Math.min(room, cursor.getCount()), limit - moved);
                for (int i = 0; i < count; i++) {
                    int before = chest.getCursorStack().getCount();
                    chest.onSlotClick(destination, 1, SlotActionType.PICKUP, body);
                    moved += Math.max(0, before - chest.getCursorStack().getCount());
                }
            }
            // The source slot is empty, so the untouched remainder goes back without a dropped cursor stack.
            if (!chest.getCursorStack().isEmpty()) chest.onSlotClick(source, 0, SlotActionType.PICKUP, body);
        }
        return moved;
    }

    public void closeScreen() {
        if (body.currentScreenHandler != body.playerScreenHandler) body.closeHandledScreen();
    }

    // ---- fighting, eating, giving ----------------------------------------------------------

    public boolean attack(Entity target) {
        if (dig != null || !body.isAlive() || !target.isAlive() || target == body || body.isUsingItem()
            || body.getAttackCooldownProgress(0) < 0.95f || !body.canInteractWithEntity(target, 0)
            || target instanceof LivingEntity living && !body.canSee(living)) return false;
        aimAt(target.getBoundingBox().getCenter());
        body.attack(target);
        body.swingHand(Hand.MAIN_HAND, true);
        return true;
    }

    public static boolean goodFood(ItemStack stack) {
        return stack.contains(DataComponentTypes.FOOD) && !stack.isOf(Items.ROTTEN_FLESH) && !stack.isOf(Items.SPIDER_EYE)
            && !stack.isOf(Items.POISONOUS_POTATO) && !stack.isOf(Items.PUFFERFISH) && !stack.isOf(Items.CHICKEN)
            && !stack.isOf(Items.SUSPICIOUS_STEW) && !stack.isOf(Items.CHORUS_FRUIT) && !stack.isOf(Items.GOLDEN_APPLE)
            && !stack.isOf(Items.ENCHANTED_GOLDEN_APPLE);
    }

    public boolean startEating() {
        if (!body.isAlive() || dig != null || body.isUsingItem()) return false;
        var inventory = body.getInventory();
        int best = -1, bestValue = -1;
        for (int slot = 0; slot < PlayerInventory.MAIN_SIZE; slot++) {
            ItemStack stack = inventory.getStack(slot);
            if (!goodFood(stack)) continue;
            int value = stack.get(DataComponentTypes.FOOD).nutrition();
            if (value > bestValue) { bestValue = value; best = slot; }
        }
        if (best < 0) return false;
        final int chosen = best;
        if (!hold(stack -> stack == inventory.getStack(chosen))) return false;
        body.interactionManager.interactItem(body, body.getWorld(), body.getMainHandStack(), Hand.MAIN_HAND);
        return body.isUsingItem();
    }

    /** Hand items to the nearby player. A dropped item can be missed, stolen, or picked up by her again. */
    public int handOver(net.minecraft.entity.player.PlayerEntity owner, Predicate<ItemStack> match, int count) {
        if (!owner.isAlive() || owner.isSpectator() || owner.getWorld() != body.getWorld()
            || owner == body || owner.squaredDistanceTo(body) > 2.8 * 2.8 || !body.canSee(owner)) return 0;
        var inventory = body.getInventory();
        int given = 0;
        for (int slot = 0; slot < PlayerInventory.MAIN_SIZE && given < count; slot++) {
            ItemStack source = inventory.getStack(slot);
            if (source.isEmpty() || !match.test(source)) continue;
            // Only the main inventory and hotbar. Use slots so even a creative player's full
            // inventory cannot silently discard the remainder of an insertStack call.
            for (boolean empty : new boolean[]{false, true}) {
                for (var target : owner.playerScreenHandler.slots) {
                    if (target.inventory != owner.getInventory() || target.getIndex() >= PlayerInventory.MAIN_SIZE
                        || target.getStack().isEmpty() != empty) continue;
                    int before = source.getCount();
                    target.insertStack(source, count - given);
                    given += before - source.getCount();
                    if (source.isEmpty() || given == count) break;
                }
                if (source.isEmpty() || given == count) break;
            }
        }
        if (given > 0) {
            inventory.markDirty();
            owner.currentScreenHandler.sendContentUpdates();
            body.swingHand(Hand.MAIN_HAND, true);
        }
        return given;
    }

    private static final class Dig {
        private final BlockPos pos;
        private final Direction face;
        private BlockState before;
        private final ItemStack tool;
        private int lastTick;
        private int elapsed = 1;
        private float progress;
        private boolean brokeOnStart;

        private Dig(BlockPos pos, Direction face, BlockState before, ItemStack tool, int tick, float progress) {
            this.pos = pos; this.face = face; this.before = before; this.tool = tool.copy(); this.lastTick = tick; this.progress = progress;
        }
    }
}
