// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { decide, type BrainInput } from './brain';
import { context } from './brain/context';
import { ledger } from './brain/plan/ledger';
import { methods } from './brain/plan/methods';
import { estimate } from './brain/plan/estimate';
import { veto } from './brain/plan/shield';
import { count } from './items';
import { currentMine, nextPassage, prepareShift } from './mining';
import { distance } from './protocol';

/**
 * Diagnostic, skipped unless DESKPET_REST_PROBE points at a batch directory recorded with DESKPET_LIFE_DECISIONS=1.
 * Replays each daytime decision at home that ended in rest and tallies, for every tier-3 need, why none of its
 * methods could run: no method at all (with the iron gates spelled out), blocked, vetoed, or not worth it.
 *   DESKPET_REST_PROBE=<batch dir> vitest run src/main/minecraft/life/rest-probe.test.ts --silent=false
 */
const root = process.env.DESKPET_REST_PROBE;
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
test.skipIf(!root)('why she rests by day', () => {
  const why = new Map<string, number>();
  let rests = 0;
  for (const run of readdirSync(root!)) {
    let rows: BrainInput[];
    try { rows = readFileSync(join(root!, run, 'decisions.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as BrainInput); } catch { continue; }
    for (const input of rows) {
      const tod = input.obs.time.timeOfDay % 24000;
      if (tod > 11000 || !input.memory.home.builtAt) continue;
      const d = decide(structuredClone(input));
      if (d.call.skill !== 'rest' && d.key !== 'go_home') continue;
      rests++;
      const c = context(structuredClone(input));
      for (const n of ledger(c)) {
        if (n.tier !== 3) continue;
        const ms = methods(c, n);
        if (!ms.length) {
          bump(why, `${n.id}: no method`);
          if (n.id === 'iron') {
            const o = c.obs, inv = c.inv, mine = currentMine(c.memory);
            const gates = [
              !o.at || !c.bed || distance(o.at, c.bed) > 40 ? 'away' : '',
              (o.health ?? 0) < 18 ? 'health<18' : '', (o.food ?? 0) < 15 ? 'food<15' : '',
              count.meals(inv) < 8 ? 'meals<8' : count.meals(inv) < 12 ? 'meals<12' : '',
              tod >= 8000 ? 'after8000' : '', (o.freeSlots ?? 0) < 5 ? 'slots<5' : '',
              c.isBlocked('iron:shift') ? 'shiftBlocked' : '',
              mine?.day === o.time.day && (mine.today ?? 2) - (mine.barren ?? 0) / 2 >= 2 ? 'twoShiftsToday' : '',
              o.time.thundering ? 'thunder' : '', c.memory.home.repair ? 'repair' : '',
            ].filter(Boolean);
            if (!gates.length) {
              const shift = prepareShift(o, c.memory, c.ctx, n.missing);
              const shown = shift ? JSON.stringify('call' in shift ? shift.call : shift).slice(0, 80) : 'null';
              gates.push(!nextPassage(mine) ? 'noPassage' : o.food === 15 ? 'food15' : (o.pickUses ?? 0) < 64 ? `pickUses<64 ${shown}`
                : (inv['minecraft:torch'] ?? 0) < 8 ? `torch<8 ${shown}` : `shift ${shown}`);
            }
            bump(why, `  iron gate: ${gates.join('+') || '?'}`);
          }
          continue;
        }
        for (const m of ms) {
          const stop = c.isBlocked(m.action.key) ? 'blocked' : veto(c, m.action, m.trip);
          bump(why, `${n.id} ${m.action.key}: ${stop ?? (estimate(c, m).utility > 0 ? 'positive?' : 'utility<=0')}`);
        }
      }
    }
  }
  globalThis.console.log('daytime rest decisions', rests);
  for (const [k, v] of [...why].sort((a, b) => b[1] - a[1]).slice(0, 40)) globalThis.console.log(String(v).padStart(5), k);
});
