package dev.deskpet.minecraft.god;

import com.google.gson.JsonObject;
import eu.pb4.sgui.api.elements.GuiElementBuilder;
import eu.pb4.sgui.api.gui.AnvilInputGui;
import eu.pb4.sgui.api.gui.SimpleGui;
import java.util.List;
import java.util.Locale;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.item.BlockItem;
import net.minecraft.item.Item;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.screen.ScreenHandlerType;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;

public final class GodMenu extends SimpleGui {
    private final ServerPlayerEntity owner;
    private String target = "near_her";
    private String category = "all";
    private String search = "";
    private int page;
    private int count = 16;
    private String delivery = "direct";
    private Item selected = Items.BREAD;
    public GodMenu(ServerPlayerEntity owner) {
        super(ScreenHandlerType.GENERIC_9X6, owner, false); this.owner = owner;
        setLockPlayerInventory(true); home();
    }
    private void reset(String title) { for (int i = 0; i < 54; i++) clearSlot(i); setTitle(Text.literal(title)); }
    private void item(int slot, Item icon, String name, Runnable action) {
        setSlot(slot, new GuiElementBuilder(icon).setName(Text.literal(name)).setCallback((index, click, type, gui) -> {
            if (!GodWorldService.isOwner(owner)) { close(); return; }
            try { action.run(); } catch (Exception error) { owner.sendMessage(Text.literal(GodWorldService.human(error)), false); }
        }));
    }
    private void home() {
        reset("标注法杖 · 上帝");
        item(10, Items.SPYGLASS, "看她", () -> identity("watch"));
        item(11, Items.GRASS_BLOCK, "上帝 · 创造", () -> identity("god"));
        item(12, Items.IRON_PICKAXE, "作为玩家 · 生存", () -> identity("play"));
        item(13, Items.COMPASS, "结束看她，回到原来的身份", () -> identity("back"));
        item(19, Items.OAK_DOOR, "生成建筑", this::structures);
        item(20, Items.COW_SPAWN_EGG, "召唤动物和怪物", this::creatures);
        item(21, Items.LIGHTNING_ROD, "雷电", this::lightning);
        item(22, Items.CHEST, "给她物资", this::supplies);
        item(28, Items.ENDER_PEARL, "把她带到我身边", () -> prepare(request("teleport_owner", "her", "")));
        item(29, Items.RED_BED, "送她回家", () -> prepare(request("teleport_home", "her", "")));
        item(30, Items.GLISTERING_MELON_SLICE, "恢复全部血量", () -> prepare(request("heal", "her", "")));
        item(31, Items.BREAD, "让她吃饱", () -> prepare(request("feed", "her", "")));
        item(53, Items.BARRIER, "收起", this::close);
    }
    private void identity(String mode) { try { close(); GodWorldService.switchIdentity(owner, mode); }
        catch (Exception error) { owner.sendMessage(Text.literal(GodWorldService.human(error)), false); } }
    private void location(Runnable render) {
        item(49, Items.COMPASS, "位置 · " + (target.equals("near_her") ? "她附近" : "准星所指"), () -> {
            target = target.equals("near_her") ? "crosshair" : "near_her"; render.run(); });
        item(53, Items.ARROW, "返回上帝菜单", this::home);
    }
    private void structures() {
        reset("上帝 · 选择建筑"); int i = 9;
        for (var entry : GodOperations.STRUCTURES.entrySet().stream().sorted(java.util.Map.Entry.comparingByKey()).toList()) {
            String kind = entry.getKey(); item(i++, Items.BRICKS, entry.getValue(), () -> prepare(request("structure", target, kind)));
        }
        location(this::structures);
    }
    private void creatures() {
        reset("上帝 · 选择动物或怪物"); int i = 9;
        for (var entry : GodOperations.CREATURES.entrySet().stream().sorted(java.util.Map.Entry.comparingByKey()).toList()) {
            String kind = entry.getKey(); Item icon = Registries.ITEM.get(net.minecraft.util.Identifier.ofVanilla(kind + "_spawn_egg"));
            item(i++, icon, entry.getValue(), () -> prepare(request("summon", target, kind)));
        }
        location(this::creatures);
    }
    private void lightning() {
        reset("上帝 · 雷电");
        item(20, Items.LIGHTNING_ROD, "在她附近打雷", () -> prepare(request("lightning", "near_her", "")));
        item(22, Items.TARGET, "在准星所指的位置打雷", () -> prepare(request("lightning", "crosshair", "")));
        item(24, Items.RED_CONCRETE, "直接打她 · 会伤到她", () -> prepare(request("lightning", "her", "")));
        item(53, Items.ARROW, "返回", this::home);
    }
    private void supplies() {
        reset("上帝 · 选物品（" + (page + 1) + "）");
        var list = Registries.ITEM.stream().filter(i -> i != Items.AIR).filter(i -> {
            var id = Registries.ITEM.getId(i).toString();
            if (!search.isEmpty() && !id.contains(search) && !i.getName().getString().toLowerCase(Locale.ROOT).contains(search)) return false;
            return switch (category) {
                case "food" -> i.getDefaultStack().contains(DataComponentTypes.FOOD);
                case "blocks" -> i instanceof BlockItem;
                case "tools" -> i.getDefaultStack().getMaxDamage() > 0;
                default -> true;
            };
        }).toList();
        page = Math.min(page, Math.max(0, (list.size() - 1) / 36));
        for (int i = 0; i < 36 && page * 36 + i < list.size(); i++) {
            var choice = list.get(page * 36 + i); item(i, choice, choice.getName().getString(), () -> { selected = choice; supplyChoice(); });
        }
        item(36, Items.APPLE, "食物", () -> { category = "food"; page = 0; supplies(); });
        item(37, Items.BRICKS, "方块", () -> { category = "blocks"; page = 0; supplies(); });
        item(38, Items.IRON_PICKAXE, "工具和装备", () -> { category = "tools"; page = 0; supplies(); });
        item(39, Items.CHEST, "全部", () -> { category = "all"; page = 0; supplies(); });
        item(40, Items.OAK_SIGN, "搜索物品名称或英文名称", () -> {
            var input = new AnvilInputGui(owner, false); input.setTitle(Text.literal("输入物品名称")); input.setDefaultInputValue(search);
            input.setSlot(2, new GuiElementBuilder(Items.PAPER).setName(Text.literal("搜索")).setCallback((a,b,c,d) -> {
                search = input.getInput().trim().toLowerCase(Locale.ROOT); page = 0; supplies(); open(); })); input.open();
        });
        item(45, Items.ARROW, "上一页", () -> { page = Math.max(0, page - 1); supplies(); });
        item(46, Items.ARROW, "下一页", () -> { page++; supplies(); });
        item(53, Items.ARROW, "返回", this::home);
    }
    private void supplyChoice() {
        reset("上帝 · 给她物资");
        item(13, selected, selected.getName().getString(), () -> {});
        item(20, Items.PAPER, "数量 · " + count + "（点击更换）", () -> { count = count == 1 ? 16 : count == 16 ? 64 : count == 64 ? 256 : 1; supplyChoice(); });
        item(22, Items.CHEST, "放在哪里 · " + (delivery.equals("direct") ? "直接给她" : delivery.equals("chest") ? "她家附近的箱子" : "扔在她附近"), () -> {
            delivery = delivery.equals("direct") ? "chest" : delivery.equals("chest") ? "drop" : "direct"; supplyChoice(); });
        item(31, Items.EMERALD_BLOCK, "预览并确认", () -> {
            var request = request("give", "her", ""); request.addProperty("item", Registries.ITEM.getId(selected).toString());
            request.addProperty("count", count); request.addProperty("delivery", delivery); prepare(request); });
        item(53, Items.ARROW, "重新选物品", this::supplies);
    }
    private void prepare(JsonObject request) {
        var preview = GodOperations.prepare(owner, request); confirmation(preview, false);
    }
    private void confirmation(JsonObject preview, boolean second) {
        reset(second ? "再确认一次 · 雷电会伤到她" : "确认上帝操作");
        String description = preview.get("description").getAsString();
        setSlot(13, new GuiElementBuilder(Items.PAPER).setName(Text.literal("将会发生什么"))
            .setLore(List.of(Text.literal(description))));
        item(29, second ? Items.RED_CONCRETE : Items.EMERALD_BLOCK, second ? "我知道会伤到她，仍然打雷" : "确认", () -> {
            if (!second && preview.get("requiresSecondConfirmation").getAsBoolean()) { confirmation(preview, true); return; }
            var request = new JsonObject(); request.addProperty("token", preview.get("token").getAsString()); request.addProperty("secondConfirmation", second);
            try {
                owner.sendMessage(Text.literal("正在准备，请稍等一会儿"),false); close();
                GodOperations.confirmAsync(owner, request).whenComplete((completed,error)-> {
                    if(error==null) owner.sendMessage(Text.literal(completed),false);
                    else owner.sendMessage(Text.literal(GodWorldService.human(error instanceof Exception e?e:new Exception(error))),false);
                });
            }
            catch (Exception error) { owner.sendMessage(Text.literal(GodWorldService.human(error)), false); home(); }
        });
        item(33, Items.BARRIER, "取消", this::home);
    }
    private static JsonObject request(String operation, String target, String kind) {
        var request = new JsonObject(); request.addProperty("operation", operation); request.addProperty("target", target); request.addProperty("kind", kind); return request;
    }
}
