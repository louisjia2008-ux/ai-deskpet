package dev.deskpet.minecraft.gametest;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.FieldInsnNode;
import org.objectweb.asm.tree.IntInsnNode;
import org.objectweb.asm.tree.LdcInsnNode;
import org.objectweb.asm.tree.MethodInsnNode;

/** Read constants inlined by javac in the actual mapped AI. Fail the export if the idiom changes. */
final class GoalCode {
    private static final Map<Class<?>, ClassNode> CLASSES = new HashMap<>();

    private static ClassNode read(Class<?> type) {
        try (var in = type.getResourceAsStream("/" + type.getName().replace('.', '/') + ".class")) {
            if (in == null) throw new IllegalStateException("Missing class " + type);
            var node = new ClassNode();
            new ClassReader(in).accept(node, ClassReader.SKIP_DEBUG | ClassReader.SKIP_FRAMES);
            return node;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static List<AbstractInsnNode> body(Class<?> type, String method) {
        var out = new ArrayList<AbstractInsnNode>();
        var node = CLASSES.computeIfAbsent(type, GoalCode::read);
        for (var fn : node.methods) if (fn.name.equals(method))
            for (var op : fn.instructions) if (op.getOpcode() >= 0) out.add(op);
        return out;
    }

    static boolean daylightIgnites(Class<?> type) {
        for (Class<?> t = type; t != null; t = t.getSuperclass()) {
            boolean exposed = false;
            for (var op : body(t, "tickMovement")) if (op instanceof MethodInsnNode call) {
                if (call.name.equals("isAffectedByDaylight")) exposed = true;
                if (exposed && call.name.equals("setOnFireFor")) return true;
            }
        }
        return false;
    }

    static double distanceLimit(Class<?> type, String method) {
        var ops = body(type, method);
        for (int i = 0; i < ops.size(); i++) {
            if (!(ops.get(i) instanceof MethodInsnNode call) || !call.name.equals("squaredDistanceTo")
                || !call.desc.equals("(Lnet/minecraft/entity/Entity;)D")) continue;
            int limit = ops.get(i + 1).getOpcode() == Opcodes.DSTORE ? i + 3 : i + 1;
            if (ops.get(limit) instanceof LdcInsnNode load && load.cst instanceof Double squared
                && ops.get(limit + 1).getOpcode() == Opcodes.DCMPG)
                return Math.sqrt(squared);
        }
        throw new IllegalStateException("Missing target range " + type);
    }

    static int bowDraw(Class<?> type) {
        var ops = body(type, "tick");
        for (int i = 3; i < ops.size(); i++) if (ops.get(i) instanceof IntInsnNode duration
            && ops.get(i - 3) instanceof MethodInsnNode call && call.name.equals("getItemUseTime"))
            return duration.operand;
        throw new IllegalStateException("Missing bow draw time");
    }

    /** base + nextInt(n) [* step / divisor], as assigned to the attack countdown. */
    static int[] randomDelay(Class<?> type, String method, String field) {
        var ops = body(type, method);
        for (int i = 1; i < ops.size(); i++) {
            if (!(ops.get(i) instanceof FieldInsnNode write) || write.getOpcode() != Opcodes.PUTFIELD
                || !write.name.equals(field) || ops.get(i - 1).getOpcode() != Opcodes.IADD) continue;
            int j = i - 2;
            int step = 1, divisor = 1;
            if (ops.get(j).getOpcode() == Opcodes.IDIV && ops.get(j - 1).getOpcode() == Opcodes.ICONST_2
                && ops.get(j - 2).getOpcode() == Opcodes.IMUL) {
                divisor = 2;
                step = ((IntInsnNode) ops.get(j - 3)).operand;
                j -= 4;
            }
            if (!(ops.get(j) instanceof MethodInsnNode call) || !call.name.equals("nextInt")) continue;
            int bound = ((IntInsnNode) ops.get(j - 1)).operand;
            for (int k = j - 2; k > j - 7; k--) if (ops.get(k) instanceof IntInsnNode base)
                return new int[]{base.operand, base.operand + (bound - 1) * step / divisor};
        }
        throw new IllegalStateException("Missing random delay " + type);
    }

    static double fangLine(Class<?> type) {
        var ops = body(type, "castSpell");
        for (int i = 2; i < ops.size(); i++) {
            if (ops.get(i) instanceof LdcInsnNode step && step.cst instanceof Double spacing
                && ops.get(i - 1).getOpcode() == Opcodes.IF_ICMPGE && ops.get(i - 2) instanceof IntInsnNode count)
                return spacing * count.operand;
        }
        throw new IllegalStateException("Missing fang line");
    }
}
