// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { currentLogGoal, MinecraftBodyEngine } from './body-engine';
import { observationSchema } from './protocol';
import type { MinecraftLifeService } from './life-service';

describe('the mod body status', () => {
  it('measures current logs across wood types independently of steps and drops stale goals', () => {
    const view = { request: { status: 'running', steps: 3, request: { kind: 'logs', count: 21 } },
      observation: { present: true, inventory: { 'minecraft:birch_log': 5, 'minecraft:oak_log': 11, 'minecraft:oak_planks': 8 } },
    } as unknown as ReturnType<MinecraftLifeService['view']>;
    expect(currentLogGoal(view)).toEqual({ current: 16, target: 21 });
    view.observation!.inventory!['minecraft:oak_log'] = 12;
    expect(currentLogGoal(view)?.current).toBe(17);
    view.request!.status = 'completed';
    expect(currentLogGoal(view)).toBeUndefined();
  });
  it('preserves authoritative plan progress and plain blocked detail through observation and app snapshot', () => {
    const plan = {
      planId: '11111111-1111-4111-8111-111111111111', revision: 1, template: 'starter_house', status: 'confirmed',
      completed: 3, total: 20, violations: 0, misplacements: 0, siteChanges: 0, lateAttempts: 0, started: true,
      blocked: { reason: 'missing_materials', detail: '还缺 8 块橡木木板，请放进她的箱子。' },
    };
    const observation = observationSchema.parse({ present: true, time: { tick: 1, day: 1, timeOfDay: 3000, raining: false, thundering: false },
      plan, planMissing: { 'minecraft:oak_planks': 8 } });
    const life = { view: () => ({ present: true, observation, home: null, request: null, activity: null, recent: [] }), memory: () => null };
    const engine = new MinecraftBodyEngine(life as unknown as MinecraftLifeService, () => ({ port: 25565, botName: 'Her', ownerName: 'Owner', minecraft: '1.21.8' }));
    expect(engine.getState().plan).toEqual(plan);
    expect(observation.planMissing).toEqual({ 'minecraft:oak_planks': 8 });
  });
});
