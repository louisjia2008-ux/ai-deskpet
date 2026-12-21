package dev.deskpet.minecraft.gametest;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.Outcome;
import dev.deskpet.minecraft.life.OwnerBlocks;
import dev.deskpet.minecraft.life.skills.BuildPlan;
import dev.deskpet.minecraft.plan.BodyPlanFixture;
import dev.deskpet.minecraft.wand.PlanCompiler;
import java.util.UUID;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.entity.ChestBlockEntity;
import net.minecraft.entity.EntityType;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.test.TestContext;
import net.minecraft.util.math.BlockPos;

/** Real approved grants, vanilla chest transfers and block interactions; no direct writes by the executor. */
public final class PlanBuildTests {
    // Keep the ten-block construction safety check away from mobs in adjoining survival arenas.
    private static final String SITE = "deskpet-gametest:plan_site";
    private static final String YARD = "deskpet-gametest:yard";
    private static final String ARENA = "deskpet-gametest:arena";

    private static JsonObject operation(TestBody her, int x, int y, int z, BlockState expect, BlockState target, String kind, String phase, int order) {
        var op = new JsonObject();
        op.add("pos", pos(her.abs(x, y, z)));
        op.addProperty("expect", PlanCompiler.stateName(expect));
        op.addProperty("target", PlanCompiler.stateName(target));
        op.addProperty("kind", kind);
        op.addProperty("phase", phase);
        op.addProperty("order", order);
        return op;
    }

    private static JsonObject plan(TestBody her, JsonObject... steps) {
        var plan = new JsonObject();
        plan.addProperty("planId", UUID.randomUUID().toString());
        plan.addProperty("revision", 1);
        var selection = new JsonObject();
        int minX = Integer.MAX_VALUE, minY = minX, minZ = minX, maxX = Integer.MIN_VALUE, maxY = maxX, maxZ = maxX;
        for (var step : steps) {
            var at = step.getAsJsonObject("pos");
            minX = Math.min(minX, at.get("x").getAsInt()); maxX = Math.max(maxX, at.get("x").getAsInt());
            minY = Math.min(minY, at.get("y").getAsInt()); maxY = Math.max(maxY, at.get("y").getAsInt());
            minZ = Math.min(minZ, at.get("z").getAsInt()); maxZ = Math.max(maxZ, at.get("z").getAsInt());
        }
        BlockPos min = new BlockPos(minX, minY, minZ), max = new BlockPos(maxX, maxY, maxZ);
        selection.addProperty("minX", min.getX()); selection.addProperty("maxX", max.getX());
        selection.addProperty("minY", min.getY()); selection.addProperty("maxY", max.getY());
        selection.addProperty("minZ", min.getZ()); selection.addProperty("maxZ", max.getZ());
        plan.add("selection", selection);
        var template = new JsonObject(); template.addProperty("id", "starter_house");
        template.addProperty("version", 1); template.addProperty("rotation", 0); template.add("anchor", pos(her.abs(8, 2, 8)));
        plan.add("template", template);
        plan.addProperty("groundY", her.abs(8, 2, 8).getY());
        plan.addProperty("clipTrees", false);
        plan.addProperty("expiresAt", System.currentTimeMillis() + 600000);
        plan.add("protected", new JsonArray()); plan.add("conflicts", new JsonArray());
        var ops = new JsonArray(); for (var step : steps) ops.add(step);
        plan.add("ops", ops);
        return plan;
    }

    private static JsonObject pos(BlockPos p) {
        var result = new JsonObject(); result.addProperty("x", p.getX()); result.addProperty("y", p.getY()); result.addProperty("z", p.getZ()); return result;
    }

    private static void daylight(TestContext context) {
        context.getWorld().setTimeOfDay(1000);
        if (context.getWorld().getGameRules().getBoolean(net.minecraft.world.GameRules.DO_MOB_SPAWNING))
            throw context.createError("uncontrolled spawning in the GameTest world");
    }

    // BuildPlan pauses for danger within ten blocks. Keep the tuple test away from neighbouring arenas.
    @GameTest(structure = ARENA, maxTicks = 500, environment = SITE)
    public void dispatchesTupleSupplyChestThroughLifeChannel(TestContext context) {
        daylight(context);
        context.setBlockState(new BlockPos(12, 2, 12), Blocks.CHEST);
        var chest = context.getBlockEntity(new BlockPos(12, 2, 12), ChestBlockEntity.class);
        chest.setStack(0, new ItemStack(Items.OAK_PLANKS, 7));
        var her = TestBody.spawn(context, new BlockPos(10, 2, 10));
        UUID id = BodyPlanFixture.approve(her.body, plan(her,
            operation(her, 14, 2, 14, Blocks.AIR.getDefaultState(), Blocks.OAK_PLANKS.getDefaultState(), "build", "walls", 0)));
        var args = new JsonObject();
        args.addProperty("planId", id.toString());
        BlockPos supply = her.abs(12, 2, 12);
        var tuple = new JsonArray();
        tuple.add(supply.getX()); tuple.add(supply.getY()); tuple.add(supply.getZ());
        args.add("chest", tuple);
        // The plan has no supplyChest: construction must use the brain's actual tuple argument.
        her.run(BodyPlanFixture.dispatch(her.body, "build_plan", args), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "body request did not build from its tuple supply chest");
            test.expect(context.getBlockState(new BlockPos(14, 2, 14)).isOf(Blocks.OAK_PLANKS), "body request left the target empty");
            test.expect(chest.getStack(0).getCount() == 6, "body request did not take exactly one material from the supplied chest");
            test.expect(BodyPlanFixture.status(test.body).get("status").getAsString().equals("completed"),
                "body request did not expose completion");
        });
    }

    @GameTest(structure = YARD, maxTicks = 500, environment = SITE)
    public void buildsApprovedPlanFromChest(TestContext context) {
        daylight(context);
        context.setBlockState(new BlockPos(6, 2, 6), Blocks.CHEST);
        var chest = context.getBlockEntity(new BlockPos(6, 2, 6), ChestBlockEntity.class);
        chest.setStack(0, new ItemStack(Items.OAK_PLANKS, 7));
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3));
        var document = plan(her,
            operation(her, 8, 2, 8, Blocks.AIR.getDefaultState(), Blocks.OAK_PLANKS.getDefaultState(), "build", "walls", 0),
            operation(her, 9, 2, 8, Blocks.AIR.getDefaultState(), Blocks.OAK_PLANKS.getDefaultState(), "build", "walls", 1),
            operation(her, 8, 3, 8, Blocks.AIR.getDefaultState(), Blocks.OAK_PLANKS.getDefaultState(), "build", "roof", 2));
        document.add("supplyChest", pos(her.abs(6, 2, 6)));
        UUID id = BodyPlanFixture.approve(her.body, document);
        her.run(BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString())), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK, "plan did not finish");
            test.expect(context.getBlockState(new BlockPos(8, 2, 8)).isOf(Blocks.OAK_PLANKS)
                && context.getBlockState(new BlockPos(9, 2, 8)).isOf(Blocks.OAK_PLANKS)
                && context.getBlockState(new BlockPos(8, 3, 8)).isOf(Blocks.OAK_PLANKS), "plan blocks missing");
            test.expect(chest.getStack(0).getCount() == 4, "expected four planks left in chest, found " + chest.getStack(0).getCount());
            JsonObject status = BodyPlanFixture.status(test.body);
            test.expect(status.get("status").getAsString().equals("completed") && status.get("completed").getAsInt() == 3,
                "status disagrees with the world: " + status);
        });
    }

    @GameTest(structure = YARD, maxTicks = 250, environment = SITE)
    public void reportsFullBackpackWithoutDrainingSupplyChest(TestContext context) {
        daylight(context);
        context.setBlockState(new BlockPos(6, 2, 6), Blocks.CHEST);
        var chest = context.getBlockEntity(new BlockPos(6, 2, 6), ChestBlockEntity.class);
        chest.setStack(0, new ItemStack(Items.OAK_PLANKS, 2));
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3));
        for (int slot = 0; slot < 36; slot++) her.give(new ItemStack(Items.COBBLESTONE, 64));
        var document = plan(her, operation(her, 8, 2, 8, Blocks.AIR.getDefaultState(), Blocks.OAK_PLANKS.getDefaultState(), "build", "walls", 0));
        document.add("supplyChest", pos(her.abs(6, 2, 6)));
        UUID id = BodyPlanFixture.approve(her.body, document);
        her.run(BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString())), test -> {
            test.expect(test.outcome.failed() && test.outcome.reason().contains("背包"), "did not explain the full backpack");
            test.expect(chest.getStack(0).getCount() == 2 && test.count(Items.COBBLESTONE) == 36 * 64,
                "lost supplies while the backpack was full");
            test.expect(test.count(Items.OAK_PLANKS) == 0 && test.body.currentScreenHandler.getCursorStack().isEmpty(),
                "left materials on the cursor or invented inventory room");
            JsonObject status = BodyPlanFixture.status(test.body);
            test.expect(status.get("status").getAsString().equals("paused")
                && status.getAsJsonObject("blocked").get("reason").getAsString().equals("inventory_full"),
                "full backpack did not pause instead of retrying material acquisition");
            test.expect(context.getBlockState(new BlockPos(8, 2, 8)).isAir(), "built without room for materials");
        });
    }

    @GameTest(structure = YARD, maxTicks = 250, environment = SITE)
    public void removesGrassedScaffoldAfterResume(TestContext context) {
        daylight(context);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8)).give(new ItemStack(Items.DIRT));
        var air = Blocks.AIR.getDefaultState();
        var dirt = Blocks.DIRT.getDefaultState();
        var at = new BlockPos(8, 2, 8);
        UUID id = BodyPlanFixture.approve(her.body, plan(her,
            operation(her, 8, 2, 8, air, dirt, "scaffold", "scaffold", 0),
            operation(her, 8, 2, 8, dirt, air, "scaffold", "remove_scaffold", 1)));
        var first = BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString()));
        her.outcome = first.start(her.body);
        her.expect(her.outcome.running() && context.getBlockState(at).isOf(Blocks.DIRT), "did not build the scaffold");
        first.stop(her.body);
        // Simulate the overnight random tick, then resume the same approved plan.
        context.setBlockState(at, Blocks.GRASS_BLOCK);
        her.run(BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString())), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && context.getBlockState(at).isAir(),
                "did not take down the grassed scaffold");
            var status = BodyPlanFixture.status(test.body);
            test.expect(status.get("completed").getAsInt() == 2 && status.get("status").getAsString().equals("completed"),
                "the plan did not account for both scaffold operations");
        });
    }

    @GameTest(structure = YARD, maxTicks = 400, environment = SITE)
    public void pausesForCreeperAndResumesApprovedPlan(TestContext context) {
        daylight(context);
        var her = TestBody.spawn(context, new BlockPos(6, 2, 8)).give(new ItemStack(Items.OAK_PLANKS, 2));
        var document = plan(her,
            operation(her, 8, 2, 8, Blocks.AIR.getDefaultState(), Blocks.OAK_PLANKS.getDefaultState(), "build", "walls", 0),
            operation(her, 3, 2, 3, Blocks.AIR.getDefaultState(), Blocks.OAK_PLANKS.getDefaultState(), "build", "walls", 1));
        UUID id = BodyPlanFixture.approve(her.body, document);
        var first = BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString()));
        her.outcome = first.start(her.body);
        her.expect(her.outcome.running() && context.getBlockState(new BlockPos(8, 2, 8)).isOf(Blocks.OAK_PLANKS),
            "first operation did not start before the encounter");
        var creeper = context.spawnMob(EntityType.CREEPER, new BlockPos(5, 2, 8));
        creeper.setAiDisabled(true);
        her.outcome = first.tick(her.body);
        her.expect(her.outcome.status() == Outcome.Status.WAIT, "kept building beside a creeper");
        first.stop(her.body);
        her.expect(context.getBlockState(new BlockPos(3, 2, 3)).isAir(), "placed the second block during danger");
        JsonObject waiting = BodyPlanFixture.status(her.body);
        her.expect(waiting.get("waiting").getAsString().equals("danger") && waiting.get("completed").getAsInt() == 1,
            "did not preserve truthful progress during the danger pause");
        creeper.discard();
        her.run(BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString())), test -> {
            test.expect(test.outcome.status() == Outcome.Status.OK && context.getBlockState(new BlockPos(3, 2, 3)).isOf(Blocks.OAK_PLANKS),
                "did not resume the same approval after danger passed");
            JsonObject done = BodyPlanFixture.status(test.body);
            test.expect(done.get("completed").getAsInt() == 2 && done.get("status").getAsString().equals("completed"),
                "the resumed plan did not finish both operations");
        });
    }

    @GameTest(structure = YARD, maxTicks = 40, environment = SITE)
    public void reportsUnmakeableMissingMaterial(TestContext context) {
        daylight(context);
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3));
        UUID id = BodyPlanFixture.approve(her.body, plan(her,
            operation(her, 8, 2, 8, Blocks.AIR.getDefaultState(), Blocks.DIAMOND_BLOCK.getDefaultState(), "build", "walls", 0)));
        her.run(BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString())), test -> {
            test.expect(test.outcome.failed() && "material".equals(test.outcome.kind()), "did not report a material failure");
            test.expect(test.outcome.facts().get("need").getAsString().equals("minecraft:diamond_block"), "wrong missing material");
            test.expect(test.outcome.reason().contains("钻石块"), "missing reason was not plain text");
            JsonObject status = BodyPlanFixture.status(test.body);
            test.expect(status.get("waiting").getAsString().equals("materials") && status.get("completed").getAsInt() == 0,
                "missing materials not visible in plan status");
            test.expect(context.getBlockState(new BlockPos(8, 2, 8)).isAir(), "invented a missing block");
        });
    }

    @GameTest(structure = YARD, maxTicks = 400, environment = SITE)
    public void keepsOwnerBlockOutsidePlanWhileBuilding(TestContext context) {
        daylight(context);
        var her = TestBody.spawn(context, new BlockPos(3, 2, 3)).give(new ItemStack(Items.OAK_PLANKS));
        // The grass lies on the direct sight line; Hands' incidental clutter clearing must not break it.
        context.setBlockState(new BlockPos(6, 2, 6), Blocks.SHORT_GRASS);
        BlockPos owner = her.abs(6, 2, 6);
        OwnerBlocks.placed(owner);
        var document = plan(her, operation(her, 8, 2, 8, Blocks.AIR.getDefaultState(), Blocks.OAK_PLANKS.getDefaultState(), "build", "walls", 0));
        // This one-cell selection excludes the owner's grass and every approach cell.
        var selection = document.getAsJsonObject("selection");
        BlockPos target = her.abs(8, 2, 8);
        selection.addProperty("minX", target.getX()); selection.addProperty("maxX", target.getX());
        selection.addProperty("minY", target.getY()); selection.addProperty("maxY", target.getY());
        selection.addProperty("minZ", target.getZ()); selection.addProperty("maxZ", target.getZ());
        UUID id = BodyPlanFixture.approve(her.body, document);
        her.run(BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString())), test -> {
            OwnerBlocks.removed(owner);
            test.expect(test.outcome.status() == Outcome.Status.OK && context.getBlockState(new BlockPos(8, 2, 8)).isOf(Blocks.OAK_PLANKS), "did not build around the owner's block");
            test.expect(context.getBlockState(new BlockPos(6, 2, 6)).isOf(Blocks.SHORT_GRASS), "broke owner block outside selection");
            test.expect(BodyPlanFixture.status(test.body).get("violations").getAsInt() == 0, "attempted a write outside the approval");
        });
    }

    @GameTest(structure = ARENA, maxTicks = 80, environment = SITE)
    public void doesNotDigWhenWaterAppearsBesidePlan(TestContext context) {
        daylight(context);
        context.setBlockState(new BlockPos(10, 2, 10), Blocks.DIRT);
        var her = TestBody.spawn(context, new BlockPos(7, 2, 10));
        UUID id = BodyPlanFixture.approve(her.body, plan(her,
            operation(her, 10, 2, 10, Blocks.DIRT.getDefaultState(), Blocks.AIR.getDefaultState(), "cut", "terrain", 0)));
        // Approval was safe; water arrived afterwards. Recheck at the moment of the operation.
        context.setBlockState(new BlockPos(11, 2, 10), Blocks.WATER);
        her.run(BodyPlanFixture.scoped(her.body, new BuildPlan(id.toString())), test -> {
            test.expect(test.outcome.failed() && test.outcome.reason().contains("水"), "did not explain the flooding risk");
            test.expect(context.getBlockState(new BlockPos(10, 2, 10)).isOf(Blocks.DIRT), "dug open the water");
            JsonObject status = BodyPlanFixture.status(test.body);
            test.expect(status.get("status").getAsString().equals("paused") && status.getAsJsonObject("blocked").get("reason").getAsString().equals("adjacent_fluid"),
                "unsafe plan did not pause with the correct reason");
        });
    }
}
