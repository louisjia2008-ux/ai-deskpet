import { distance } from '../../protocol';
import { nextPlanMaterial } from '../../plan-materials';
import type { Intention } from '../common';
import { isDusk, fear, call } from '../common';
import { fromStep } from '../search';
import type { Context } from '../context';
export function wand(context: Context): Intention | null {
  const { ctx, obs, memory, inv, isBlocked, night, evening, plan } = context;
  // The owner's approved wand plan: safety, meals and sleep still come first; her own projects can wait.
  if (!night && !obs.sleeping && plan && (plan.status === 'confirmed' || plan.status === 'running')) {
    // Once home for the night, don't start a new trip to the worksite before bed.
    if (evening && obs.at && isDusk(obs, fear(memory, 'night')) && distance(obs.at, evening) <= 12)
      return call('rest', 'plan:dusk', { skill: 'rest', args: { ticks: 100 } }, '在家休息', '天快黑了，明天接着盖', 58);
    const key = `plan:${plan.planId}`, supplyKey = `plan-supplies:${plan.planId}`;
    const missing = Object.entries(obs.planMissing ?? {}).filter(([, amount]) => amount > 0);
    // A previously reported shortage must not keep her gathering after the owner restocks.
    if (!memory.blocked[supplyKey] || isBlocked(supplyKey)) {
      for (const [id, amount] of missing) {
        const step = nextPlanMaterial(id, amount, inv, { ...ctx, furnace: memory.home.furnace, charcoalFurnace: memory.home.charcoalFurnace, table: memory.home.craftingTable });
        if (step && 'blocked' in step) continue;
        const preparation = fromStep('plan', step, '准备你选好的建筑所需的材料', 56);
        if (preparation) return preparation;
      }
    }
    if (!isBlocked(key) && (!missing.length || !isBlocked(supplyKey))) return call('plan', key,
      { skill: 'build_plan', args: { planId: plan.planId, ...(memory.home.chest ? { chest: memory.home.chest } : {}) } },
      '建造你选好的建筑', '你已经确认了这个设计', 56);
    if (missing.length) return call('plan', `plan-wait:${plan.planId}`, { skill: 'rest', args: { ticks: 100 } },
      '等待建筑材料', plan.blocked?.detail && /[\u4e00-\u9fff]/u.test(plan.blocked.detail)
        ? plan.blocked.detail : '材料还不够，请把缺少的材料放进她的箱子', 56);
  }
  return null;
}
