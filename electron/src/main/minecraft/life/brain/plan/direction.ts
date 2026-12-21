import { focusChoice, focusKeys, type FocusKey, type LifeMemory } from '../../memory';
import type { BrainInput } from '../common';
import { context } from '../context';
import { withSearch } from '../search';
import { estimate } from './estimate';
import { ledger, lineOf, type Need } from './ledger';
import { methods } from './methods';
import { veto } from './shield';

export const menu = { gear: '做铁装备', animals: '养动物', renovate: '整修小屋', expand: '扩种麦田' } as const;
type Focus = NonNullable<LifeMemory['focus']>;
type Digest = {
  ledger: Pick<Need, 'id' | 'tier' | 'missing' | 'why'>[];
  unlocked: { key: FocusKey; name: string; skills: string[] }[];
  recent: string[];
};
export type FocusModel = { enabled: boolean; choose: (input: Digest) => Promise<unknown> };

export function morning(input: BrainInput) {
  const { obs, memory, ownerFresh, request } = input, { day, timeOfDay } = obs.time;
  if (memory.focus?.day === day || memory.focusCheckedDay === day || timeOfDay >= 6000 || ownerFresh || request || obs.sleeping || obs.afloat
      || !memory.home.builtAt || memory.home.repair || obs.dimension && obs.dimension !== 'minecraft:overworld') return;
  // Allow the morning survey to establish whether there is space to plant.
  if (timeOfDay < 1200 && memory.farm && memory.farm.tendedDay < day) return;
  const c = context(input);
  if (c.justHurt || c.health < 14 || c.food < 12) return;
  const needs = ledger(c);
  const options = withSearch(input, () => needs.flatMap(n => {
    const key = lineOf(n, c);
    if (!key) return [];
    return methods(c, n).filter(m => !veto(c, m.action, m.trip) && estimate(c, m).utility > 0)
      .map(m => ({ key, why: n.why, skill: m.action.call.skill }));
  }));
  const start = memory.focus ? focusKeys.indexOf(memory.focus.key) + 1 : 0;
  const order = [...focusKeys.slice(start), ...focusKeys.slice(0, start)];
  const key = order.find(k => options.some(o => o.key === k));
  if (!key) return null;
  const focus: Focus = { key, day, why: options.find(o => o.key === key)!.why };
  const unlocked = focusKeys.flatMap(k => {
    const skills = [...new Set(options.filter(o => o.key === k).map(o => o.skill))];
    return skills.length ? [{ key: k, name: menu[k], skills }] : [];
  });
  return { focus, unlocked, ledger: needs.map(({ id, tier, missing, why }) => ({ id, tier, missing, why })) };
}

// Only household events may leave this boundary. No positions, identifiers, owner chat or actions.
export async function consult(choice: NonNullable<ReturnType<typeof morning>>, recent: string[], model?: FocusModel): Promise<Focus> {
  if (!model?.enabled) return choice.focus;
  const events = recent.filter(t => /^(?:收了 \d+ 株庄稼|修好了小屋|打猎回来了|围好了动物圈|带动物回家了|圈里有了幼崽)$/u.test(t));
  const { ledger, unlocked, focus } = choice;
  try {
    const result = focusChoice.safeParse(await model.choose(structuredClone({ ledger, unlocked, recent: events.slice(-5) })));
    if (result.success && unlocked.some(item => item.key === result.data.key)) return { day: focus.day, ...result.data };
  } catch { /* Keep the rotating choice already in use. */ }
  return focus;
}
