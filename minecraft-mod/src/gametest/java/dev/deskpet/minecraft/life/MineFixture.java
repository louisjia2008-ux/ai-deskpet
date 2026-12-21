package dev.deskpet.minecraft.life;

import com.google.gson.JsonObject;
import dev.deskpet.minecraft.life.skills.ProspectIron;
import net.minecraft.util.math.BlockPos;

/** Exercise the same argument decoder the brain uses, including with an older server. */
public final class MineFixture {
    private MineFixture() {}

    public static Skill findBank(HerBody body) {
        var args = new JsonObject();
        args.addProperty("findShore", true);
        return LifeChannel.skill(body, "fill_bucket", args);
    }

    public static ProspectIron decode(HerBody body, BlockPos home, JsonObject args) {
        args.addProperty("x", home.getX());
        args.addProperty("y", home.getY());
        args.addProperty("z", home.getZ());
        return (ProspectIron) LifeChannel.skill(body, "prospect_iron", args);
    }
}
