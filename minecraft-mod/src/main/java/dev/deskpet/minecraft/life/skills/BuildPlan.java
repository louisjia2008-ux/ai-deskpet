package dev.deskpet.minecraft.life.skills;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.HerBody;
import dev.deskpet.minecraft.life.Navigator;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.Skill;
import dev.deskpet.minecraft.life.Things;
import dev.deskpet.minecraft.plan.PlanService;
import dev.deskpet.minecraft.wand.PlanCompiler;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.item.BlockItem;
import net.minecraft.item.Item;
import net.minecraft.item.ItemPlacementContext;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.util.Hand;
import net.minecraft.util.Identifier;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

/** Execute the currently approved survey using the same vanilla hands, reach and movement as her other work. */
public final class BuildPlan implements Skill {
    private final String requested;
    private final BlockPos fallbackChest;
    private UUID id;
    private UUID grantId;
    private JsonObject document;
    private JsonObject current;
    private BlockPos cell;
    private Skill child;
    private boolean taking;
    private boolean collecting;
    private boolean digging;
    private final Set<String> chestTried = new HashSet<>();
    private final Set<BlockPos> triedStands = new HashSet<>();
    private BlockPos stand;
    private int settle, walkTicks, placed, remainingCount;
    private String lastWalk = "";
    private Map<String, Integer> needed = new LinkedHashMap<>();

    public BuildPlan(String planId) { this(planId, null); }
    public BuildPlan(String planId, BlockPos chest) {
        requested = planId;
        fallbackChest = chest == null ? null : chest.toImmutable();
    }

    @Override public String name() { return "build_plan"; }

    @Override public Outcome start(HerBody body) {
        var plan = PlanService.bodyPlan(body, requested);
        if (plan == null) return Outcome.fail("target", "这份建造还没有确认，或已经暂停了，请先在预览里确认。");
        id = plan.id();
        grantId = plan.grantId();
        document = plan.document();
        PlanService.bodySupplyChest(body, id, supplyChest());
        return next(body);
    }

    private Outcome safety(HerBody body) {
        if (!PlanService.bodyGrantValid(body, id, grantId)) {
            yieldBody(body);
            return Outcome.fail("interrupted", "这份建造已暂停或更新，请在预览里查看。");
        }
        if (!body.isAlive() || body.isOnFire() || body.isSubmergedInWater() || !Things.threats(body, 10).isEmpty()) {
            yieldBody(body);
            PlanService.bodyState(body, id, "", "danger", new JsonObject());
            return Outcome.waitFor("附近有危险，先躲开，安全后继续建造。", body.getWorld().getTime() + 20);
        }
        long time = body.getWorld().getTimeOfDay() % 24000;
        if (time >= 12542 && time <= 23460) {
            yieldBody(body);
            PlanService.bodyState(body, id, "", "night", new JsonObject());
            return Outcome.waitFor("天黑了，先休息，天亮后继续建造。", body.getWorld().getTime() + 20);
        }
        return null;
    }

    private Outcome next(HerBody body) {
        Outcome danger = safety(body);
        if (danger != null) return danger;
        if (!PlanService.bodyGrantValid(body, id, grantId)) return Outcome.fail("interrupted", "这份建造已更新，请按新的预览继续。");
        var plan = PlanService.bodyPlan(body, id.toString());
        if (plan == null) return Outcome.fail("interrupted", "建造已经暂停，请在预览里查看。");
        JsonArray remaining = plan.remaining();
        remainingCount = remaining.size();
        if (remaining.isEmpty()) return finish(body);
        // Orders include the compiler's high-to-low clearing, foundations, walls, roofing, furnishing and
        // scaffold removal. Never move an operation ahead of its phase or a prior write to the same cell.
        List<JsonObject> ordered = remaining.asList().stream().map(value -> value.getAsJsonObject())
            .sorted(Comparator.comparingInt(op -> op.get("order").getAsInt())).toList();
        String phase = ordered.getFirst().get("phase").getAsString();
        boolean removalBatch = ordered.getFirst().get("target").getAsString().equals("minecraft:air");
        List<JsonObject> batch = new ArrayList<>();
        for (var op : ordered) {
            if (!op.get("phase").getAsString().equals(phase)
                || op.get("target").getAsString().equals("minecraft:air") != removalBatch) break;
            batch.add(op);
        }
        needed = requirements(batch);
        for (var entry : needed.entrySet()) {
            int missing = entry.getValue() - body.hands.count(material(entry.getKey()));
            if (missing <= 0) continue;
            BlockPos chest = supplyChest();
            if (chest != null && chestTried.add(entry.getKey())) {
                // While visiting her chest she is doing a normal life skill. Retain the authorization, but
                // release its construction-only interaction scope until her next block operation.
                PlanService.bodyYield(body, id);
                taking = true;
                child = new SupplyChest(chest, material(entry.getKey()), missing);
                Outcome begun = child.start(body);
                if (begun.running()) return begun;
                child.stop(body);
                child = null;
                taking = false;
                if (begun.failed()) return supplyFailure(body, begun, chest);
                return next(body);
            }
        }
        JsonObject missing = new JsonObject();
        for (var entry : needed.entrySet()) {
            int shortfall = entry.getValue() - body.hands.count(material(entry.getKey()));
            if (shortfall > 0) missing.addProperty(entry.getKey(), shortfall);
        }
        if (!missing.isEmpty()) {
            PlanService.bodyState(body, id, "", "materials", missing);
            PlanService.bodyYield(body, id);
            var first = missing.entrySet().iterator().next();
            var facts = facts(body);
            facts.addProperty("need", first.getKey());
            facts.addProperty("count", needed.get(first.getKey()));
            facts.addProperty("carried", body.hands.count(material(first.getKey())));
            facts.add("missing", missing);
            return Outcome.fail("material", "还缺" + first.getValue().getAsInt() + "个" + label(first.getKey()) + "，准备好后我会继续。", facts);
        }
        current = primary(ordered.getFirst(), ordered);
        cell = position(current.getAsJsonObject("pos"));
        triedStands.clear();
        lastWalk = "";
        PlanService.bodyState(body, id, current.get("phase").getAsString(), null, new JsonObject());
        Outcome valid = validate(body);
        if (valid != null) return valid;
        if (hit(body, body.getEyePos()) != null && !intersects(body, cell)) return act(body);
        return approach(body);
    }

    private static JsonObject primary(JsonObject first, List<JsonObject> operations) {
        String target = first.get("target").getAsString();
        if (!target.contains("half=upper") && !target.contains("part=head")) return first;
        BlockPos at = position(first.getAsJsonObject("pos"));
        BlockPos other = at.down();
        if (target.contains("part=head")) {
            Direction facing = Direction.NORTH;
            for (Direction side : Direction.Type.HORIZONTAL) if (target.contains("facing=" + side.asString())) facing = side;
            other = at.offset(facing.getOpposite());
        }
        String expected = target.replace("half=upper", "half=lower").replace("part=head", "part=foot");
        for (var op : operations) if (position(op.getAsJsonObject("pos")).equals(other)
            && op.get("phase").equals(first.get("phase")) && op.get("target").getAsString().equals(expected)) return op;
        return first;
    }

    private static Map<String, Integer> requirements(List<JsonObject> operations) {
        var result = new LinkedHashMap<String, Integer>();
        // A batch fits two stacks per item. Larger plans refill once a batch has been used rather than
        // demanding the entire house fit into her inventory at once.
        for (var op : operations) {
            String item = materialFor(op.get("target").getAsString());
            if (item != null) result.merge(item, 1, (a, b) -> item.equals("minecraft:wooden_hoe") ? 1 : Math.min(128, a + b));
        }
        return result;
    }

    private static String materialFor(String target) {
        if (target.equals("minecraft:air") || target.contains("half=upper") || target.contains("part=head")) return null;
        String item = target.split("\\[", 2)[0];
        return switch (item) {
            case "minecraft:farmland" -> "minecraft:wooden_hoe";
            case "minecraft:wheat" -> "minecraft:wheat_seeds";
            case "minecraft:water" -> "minecraft:water_bucket";
            default -> item;
        };
    }

    private static Predicate<ItemStack> material(String name) {
        if (name.equals("minecraft:wooden_hoe")) return stack -> stack.isIn(ItemTags.HOES) && !custom(stack);
        Item item = Registries.ITEM.get(Identifier.of(name));
        return stack -> stack.isOf(item) && !custom(stack);
    }

    private static boolean custom(ItemStack stack) {
        return stack.contains(DataComponentTypes.BLOCK_STATE) || stack.contains(DataComponentTypes.BLOCK_ENTITY_DATA)
            || stack.contains(DataComponentTypes.CUSTOM_DATA);
    }

    private static String label(String name) {
        return switch (name) {
            case "minecraft:wooden_hoe" -> "锄头";
            case "minecraft:wheat_seeds" -> "小麦种子";
            case "minecraft:water_bucket" -> "水桶";
            case "minecraft:oak_planks" -> "橡木木板";
            case "minecraft:oak_log" -> "橡木原木";
            case "minecraft:dirt" -> "泥土";
            case "minecraft:cobblestone" -> "圆石";
            case "minecraft:diamond_block" -> "钻石块";
            case "minecraft:oak_door" -> "橡木门";
            case "minecraft:glass_pane" -> "玻璃板";
            case "minecraft:oak_stairs" -> "橡木楼梯";
            case "minecraft:oak_slab" -> "橡木台阶";
            case "minecraft:oak_fence" -> "橡木栅栏";
            case "minecraft:stone_bricks" -> "石砖";
            case "minecraft:red_bed" -> "红色床";
            case "minecraft:torch" -> "火把";
            case "minecraft:chest" -> "箱子";
            case "minecraft:crafting_table" -> "工作台";
            case "minecraft:furnace" -> "熔炉";
            default -> Registries.ITEM.get(Identifier.of(name)).getName().getString();
        };
    }

    private BlockPos supplyChest() {
        if (document.has("supplyChest") && document.get("supplyChest").isJsonObject()) return position(document.getAsJsonObject("supplyChest"));
        return fallbackChest;
    }

    private boolean removing() { return current.get("target").getAsString().equals("minecraft:air"); }

    private Outcome validate(HerBody body) {
        var world = body.getWorld();
        BlockState actual = world.getBlockState(cell);
        if (!PlanCompiler.matchesExpect(world, cell, current.get("kind").getAsString(), current.get("expect").getAsString(),
            current.get("target").getAsString(), actual)) return blocked(body, "expected_block_changed", "这里的方块变了，请重新查看建造预览。", cell);
        if (removing()) {
            if (OwnerBlocks.isKept(cell)) return blocked(body, "owner_block", "这里有你放下的方块，我不会拆掉它，请调整圈选。", cell);
            if (Things.nearFluid(world, cell) || !actual.getFluidState().isEmpty())
                return blocked(body, "adjacent_fluid", "这里紧挨着水或岩浆，拆开可能淹进来，请调整圈选。", cell);
            var remaining = PlanService.bodyPlan(body, id.toString());
            var removals = new HashSet<BlockPos>();
            if (remaining != null) for (var element : remaining.remaining()) {
                var op = element.getAsJsonObject();
                if (op.get("target").getAsString().equals("minecraft:air")) removals.add(position(op.getAsJsonObject("pos")));
            }
            var conflict = PlanCompiler.removalProblem(world, document, cell, removals::contains);
            if (conflict != null) return blocked(body, conflict.reason(), "拆这里会影响圈选外的东西，请调整圈选。", cell);
            if (!body.hands.canHarvest(actual)) return missingTool(body);
        }
        return null;
    }

    private Outcome missingTool(HerBody body) {
        var missing = new JsonObject();
        BlockState target = body.getWorld().getBlockState(cell);
        String tool = target.isIn(BlockTags.NEEDS_DIAMOND_TOOL) ? "minecraft:diamond_pickaxe"
            : target.isIn(BlockTags.NEEDS_IRON_TOOL) ? "minecraft:iron_pickaxe"
            : target.isIn(BlockTags.NEEDS_STONE_TOOL) ? "minecraft:stone_pickaxe" : "minecraft:wooden_pickaxe";
        missing.addProperty(tool, 1);
        PlanService.bodyState(body, id, current.get("phase").getAsString(), "materials", missing);
        PlanService.bodyYield(body, id);
        var facts = facts(body);
        facts.addProperty("need", tool);
        facts.addProperty("count", 1);
        facts.addProperty("carried", 0);
        return Outcome.fail("material", "拆这里需要合适的镐，准备好后我会继续。", facts);
    }

    private Outcome approach(HerBody body) {
        body.navigator.cancel();
        body.stopMovement();
        if (triedStands.size() >= 12) return blocked(body, "station_unreachable", "我够不到这里，找不到安全的落脚处，请检查建造周围的路。", cell);
        var candidates = new ArrayList<BlockPos>();
        for (BlockPos candidate : BlockPos.iterate(cell.add(-4, -4, -4), cell.add(4, 3, 4))) {
            if (triedStands.contains(candidate) || !Navigator.canStand(body.getWorld(), candidate)) continue;
            Vec3d eyes = Vec3d.ofBottomCenter(candidate).add(0, body.getStandingEyeHeight(), 0);
            if (eyes.squaredDistanceTo(Vec3d.ofCenter(cell)) > 4.5 * 4.5 || intersects(candidate, cell) || hit(body, eyes) == null) continue;
            candidates.add(candidate.toImmutable());
        }
        candidates.sort(Comparator.comparingDouble(pos -> pos.getSquaredDistance(body.getBlockPos())));
        if (candidates.isEmpty()) return blocked(body, "station_unreachable", "我够不到这里，找不到安全的落脚处，请检查建造周围的路。", cell);
        stand = candidates.getFirst();
        triedStands.add(stand);
        settle = walkTicks = 0;
        Outcome walk = body.navigator.start(stand, 0);
        if (walk.failed()) { lastWalk = walk.reason(); return approach(body); }
        return walk.running() ? walk : act(body);
    }

    @Override public Outcome tick(HerBody body) {
        if (PlanService.bodyProgress(body, id)) return finish(body);
        Outcome danger = safety(body);
        if (danger != null) return danger;
        // A pause, cancellation, revoked owner binding or dimension change must stop before the next hand action.
        // Chest visits intentionally yield the construction scope, so do not restart it until they finish.
        if (!PlanService.bodyGrantValid(body, id, grantId) || !taking && PlanService.bodyPlan(body, id.toString()) == null) {
            yieldBody(body);
            return Outcome.fail("interrupted", "建造已经暂停，请在预览里查看。");
        }
        if (child != null) {
            Outcome step = child.tick(body);
            if (step.running()) return step;
            child.stop(body);
            child = null;
            taking = false;
            if (collecting) { collecting = false; return next(body); }
            if (step.failed()) return supplyFailure(body, step, supplyChest());
            return next(body);
        }
        if (digging && body.getWorld().getBlockState(cell).isAir()) {
            body.hands.cancelDig();
            digging = false;
            return applied(body);
        }
        Outcome valid = validate(body);
        if (valid != null) { body.hands.cancelDig(); return valid; }
        if (digging) {
            Outcome step = body.hands.tickDig();
            if (step.running()) return step;
            digging = false;
            if (step.failed()) return blocked(body, "dig_refused", "这里没有拆开，请检查方块和工具。", cell);
            return applied(body);
        }
        if (body.navigator.active()) {
            if (++walkTicks > 180) { lastWalk = "walk_timeout"; return approach(body); }
            Outcome step = body.navigator.tick();
            if (step.running()) return step;
            if (step.failed()) { lastWalk = step.reason(); return approach(body); }
        }
        if (stand != null) {
            Vec3d offset = Vec3d.ofBottomCenter(stand).subtract(body.getPos());
            if (Math.hypot(offset.x, offset.z) > 0.12 && ++settle < 15) {
                body.look((float) Math.toDegrees(Math.atan2(-offset.x, offset.z)), 0);
                body.setMovement(0.35f, 0, false, false, false);
                return Outcome.RUNNING;
            }
        }
        body.stopMovement();
        return act(body);
    }

    private Outcome act(HerBody body) {
        Outcome valid = validate(body);
        if (valid != null) return valid;
        BlockHitResult hit = hit(body, body.getEyePos());
        if (hit == null || intersects(body, cell)) return approach(body);
        if (removing()) {
            // Seeing the actual operation first prevents Hands from clearing incidental clutter outside it.
            if (body.hands.visible(cell, null) == null || !body.hands.startDig(cell)) return approach(body);
            digging = true;
            return Outcome.RUNNING;
        }
        String material = materialFor(current.get("target").getAsString());
        if (material == null) return blocked(body, "missing_pair", "门或床缺少另一半，请重新查看建造预览。", cell);
        if (!body.hands.hold(material(material))) return next(body);
        body.hands.aimAt(hit.getPos());
        boolean wasSneaking = body.isSneaking();
        body.setSneaking(true);
        try {
            var target = current.get("target").getAsString();
            var result = target.startsWith("minecraft:water[")
                ? body.interactionManager.interactItem(body, body.getWorld(), body.getMainHandStack(), Hand.MAIN_HAND)
                : body.interactionManager.interactBlock(body, body.getWorld(), body.getMainHandStack(), Hand.MAIN_HAND, hit);
            if (result.isAccepted()) body.swingHand(Hand.MAIN_HAND, true);
            if (PlanCompiler.matchesState(target, body.getWorld().getBlockState(cell))) return applied(body);
        } finally { body.setSneaking(wasSneaking); }
        return approach(body);
    }

    private Outcome applied(HerBody body) {
        if (!removing()) placed++;
        remainingCount--;
        stand = null;
        chestTried.clear();
        if (PlanService.bodyProgress(body, id)) return finish(body);
        if (removing()) {
            collecting = true;
            child = new Collect(5);
            Outcome begun = child.start(body);
            if (begun.running()) return begun;
            child.stop(body); child = null; collecting = false;
        }
        return next(body);
    }

    /** A reachable, visible vanilla placement which predicts the exact approved state, including facing/half/axis. */
    private BlockHitResult hit(HerBody body, Vec3d eyes) {
        if (removing()) return visible(body, eyes, cell, null);
        String target = current.get("target").getAsString();
        String itemName = materialFor(target);
        if (itemName == null) return null;
        Item item = itemName.equals("minecraft:wooden_hoe") ? Items.WOODEN_HOE : Registries.ITEM.get(Identifier.of(itemName));
        ItemStack stack = new ItemStack(item);
        boolean hoe = target.startsWith("minecraft:farmland[");
        boolean water = target.startsWith("minecraft:water[");
        for (Direction toward : new Direction[]{Direction.DOWN, Direction.NORTH, Direction.SOUTH, Direction.EAST, Direction.WEST, Direction.UP}) {
            BlockPos support = hoe ? cell : cell.offset(toward);
            Direction face = hoe ? Direction.UP : toward.getOpposite();
            BlockState supportState = body.getWorld().getBlockState(support);
            if (supportState.isAir() || supportState.getCollisionShape(body.getWorld(), support).isEmpty()) continue;
            if (water && (toward == Direction.UP || !waterEnclosed(body))) continue;
            for (BlockHitResult hit : visibleHits(body, eyes, support, face)) {
                if (hoe) return hit;
                float yaw = body.getYaw(), pitch = body.getPitch();
                Vec3d delta = hit.getPos().subtract(eyes);
                body.look((float) Math.toDegrees(Math.atan2(-delta.x, delta.z)), (float) -Math.toDegrees(Math.atan2(delta.y, delta.horizontalLength())));
                try {
                    if (water) return hit;
                    if (item instanceof BlockItem blockItem) {
                        var context = new ItemPlacementContext(body, Hand.MAIN_HAND, stack, hit);
                        BlockState predicted = blockItem.getBlock().getPlacementState(context);
                        if (predicted != null && context.getBlockPos().equals(cell) && PlanCompiler.matchesState(target, predicted)) return hit;
                    }
                } finally { body.look(yaw, pitch); }
            }
            if (hoe) break;
        }
        // Click replaceable grass/snow directly when there is no accessible neighbouring face.
        return null;
    }

    private boolean waterEnclosed(HerBody body) {
        var world = body.getWorld();
        if (!world.getBlockState(cell).isReplaceable()) return false;
        for (Direction direction : new Direction[]{Direction.DOWN, Direction.NORTH, Direction.SOUTH, Direction.EAST, Direction.WEST}) {
            BlockPos pos = cell.offset(direction);
            if (world.getBlockState(pos).getCollisionShape(world, pos).isEmpty()) return false;
        }
        return true;
    }

    private static List<BlockHitResult> visibleHits(HerBody body, Vec3d eyes, BlockPos pos, Direction side) {
        var world = body.getWorld();
        var shape = world.getBlockState(pos).getOutlineShape(world, pos);
        var result = new ArrayList<BlockHitResult>();
        for (var box : shape.getBoundingBoxes()) for (double u : new double[]{0.5, 0.2, 0.8}) for (double v : new double[]{0.5, 0.2, 0.8}) {
            double x = box.minX + (box.maxX - box.minX) * u, y = box.minY + (box.maxY - box.minY) * v, z = box.minZ + (box.maxZ - box.minZ) * v;
            switch (side) {
                case UP -> y = box.maxY - 0.001;
                case DOWN -> y = box.minY + 0.001;
                case NORTH -> z = box.minZ + 0.001;
                case SOUTH -> z = box.maxZ - 0.001;
                case EAST -> x = box.maxX - 0.001;
                case WEST -> x = box.minX + 0.001;
            }
            Vec3d point = Vec3d.of(pos).add(x, y, z);
            if (eyes.squaredDistanceTo(point) > 4.5 * 4.5) continue;
            Vec3d ray = point.subtract(eyes);
            if (ray.lengthSquared() < 0.00001) continue;
            var hit = world.raycast(new RaycastContext(eyes, eyes.add(ray.normalize().multiply(4.5)),
                RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.NONE, body));
            if (hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(pos) && hit.getSide() == side) result.add(hit);
        }
        return result;
    }

    private static BlockHitResult visible(HerBody body, Vec3d eyes, BlockPos pos, Direction face) {
        if (face != null) return visibleHits(body, eyes, pos, face).stream().findFirst().orElse(null);
        for (Direction side : Direction.values()) {
            var hits = visibleHits(body, eyes, pos, side);
            if (!hits.isEmpty()) return hits.getFirst();
        }
        return null;
    }

    private boolean intersects(HerBody body, BlockPos pos) {
        return !removing() && solidTarget() && body.getBoundingBox().intersects(new Box(pos));
    }
    private boolean intersects(BlockPos feet, BlockPos pos) {
        return !removing() && solidTarget() && new Box(feet.getX() + 0.2, feet.getY(), feet.getZ() + 0.2,
            feet.getX() + 0.8, feet.getY() + 1.8, feet.getZ() + 0.8).intersects(new Box(pos));
    }
    private boolean solidTarget() {
        String target = current.get("target").getAsString();
        return !target.startsWith("minecraft:farmland[") && !target.startsWith("minecraft:water[")
            && !target.startsWith("minecraft:wheat[") && !target.equals("minecraft:torch");
    }

    private Outcome supplyFailure(HerBody body, Outcome failure, BlockPos chest) {
        if ("inventory_full".equals(failure.reason())) return blocked(body, "inventory_full",
            "我的背包装不下建造材料了，请先腾出一些位置，再继续建造。", chest);
        if ("no_chest".equals(failure.reason()))
            return blocked(body, "supply_chest_unreachable", "原来的材料箱不在这里了，请检查它的位置。", chest);
        if ("chest_not_openable".equals(failure.reason()) || "chest_blocked".equals(failure.reason()))
            return blocked(body, "supply_chest_unreachable", "我到了材料箱旁边，但打不开，请检查箱子上方。", chest);
        lastWalk = failure.reason();
        return blocked(body, "supply_chest_unreachable", "我还没走到材料箱旁边，请检查回去的路。", chest);
    }

    private Outcome blocked(HerBody body, String reason, String message, BlockPos at) {
        yieldBody(body);
        PlanService.bodyBlocked(body, id, reason, message, at);
        var facts = facts(body);
        facts.add("at", Things.pos(at));
        if (!lastWalk.isEmpty()) facts.addProperty("lastWalk", lastWalk);
        return Outcome.fail("target", message, facts);
    }

    private Outcome finish(HerBody body) {
        PlanService.bodyProgress(body, id);
        remainingCount = 0;
        return Outcome.ok(placed > 0, facts(body));
    }

    private JsonObject facts(HerBody body) {
        var facts = new JsonObject();
        facts.addProperty("planId", id.toString());
        facts.addProperty("placed", placed);
        facts.addProperty("remaining", remainingCount);
        return facts;
    }

    private void yieldBody(HerBody body) {
        if (child != null) child.stop(body);
        child = null;
        digging = false;
        body.navigator.cancel();
        body.hands.cancelDig();
        body.hands.closeScreen();
        body.stopMovement();
        if (id != null && PlanService.bodyGrantValid(body, id, grantId)) PlanService.bodyYield(body, id);
    }

    @Override public void stop(HerBody body) {
        yieldBody(body);
        Skill.super.stop(body);
    }

    /** Supplies use bounded vanilla clicks; the general chest skill's historic shift-click limit is stack-sized. */
    private static final class SupplyChest implements Skill {
        private final BlockPos chest;
        private final Predicate<ItemStack> items;
        private final int limit;
        private int waited;
        SupplyChest(BlockPos chest, Predicate<ItemStack> items, int limit) { this.chest = chest; this.items = items; this.limit = limit; }
        @Override public String name() { return "chest_take"; }
        @Override public Outcome start(HerBody body) {
            if (!(body.getWorld().getBlockState(chest).getBlock() instanceof net.minecraft.block.ChestBlock)) return Outcome.fail("target", "no_chest");
            Outcome walk = body.navigator.start(chest, 3.4);
            return walk.failed() || walk.running() ? walk : open(body);
        }
        @Override public Outcome tick(HerBody body) {
            if (body.navigator.active()) {
                Outcome walk = body.navigator.tick();
                if (walk.failed() || walk.running()) return walk;
            }
            return open(body);
        }
        private Outcome open(HerBody body) {
            if (!body.hands.chestOpen() && !body.hands.use(chest)) {
                return ++waited > 3 ? Outcome.fail("target", "chest_not_openable") : Outcome.RUNNING;
            }
            if (!body.hands.chestOpen()) return Outcome.fail("target", "chest_blocked");
            int moved = body.hands.moveChestExact(items, true, limit);
            boolean stockLeft = false;
            if (body.currentScreenHandler instanceof net.minecraft.screen.GenericContainerScreenHandler open) {
                for (int slot = 0; slot < open.getInventory().size(); slot++) {
                    ItemStack stack = open.getSlot(slot).getStack();
                    if (!stack.isEmpty() && items.test(stack)) { stockLeft = true; break; }
                }
            }
            body.hands.closeScreen();
            // The exact clicks leave stock behind only when her main inventory has no accepting slot.
            if (moved < limit && stockLeft) return Outcome.fail("target", "inventory_full").withFact("moved", moved);
            return Outcome.ok(moved > 0).withFact("moved", moved);
        }
    }

    private static BlockPos position(JsonObject pos) {
        return new BlockPos(pos.get("x").getAsInt(), pos.get("y").getAsInt(), pos.get("z").getAsInt());
    }
}
