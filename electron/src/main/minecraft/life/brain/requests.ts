import { count, farmHoeStep, has, nextStep } from '../items';
import type { Inventory, Step, Want } from '../items';
import type { LifeMemory } from '../memory';
import { distance } from '../protocol';
import type { Observation } from '../protocol';
import { currentMine, nextPassage } from '../mining';
import type { OwnerRequest, Material, RequestBlocked, Intention } from './common';
import { RETRY_LATER, homePoint, planContext, call } from './common';
import { fromStep } from './search';
import { ironStep, homeProject } from './projects';
/**
 * The next step for the owner's request; null when it is done (the service then reports it finished); blocked when
 * she cannot do it (the service reports it failed, with why). Never "done" for something she did not do (her-life
 * e2e: a farm with no ground by water, logs she had no way to hand over, all reported "弄好了").
 */
export function requestStep(request: OwnerRequest, obs: Observation, memory: LifeMemory, now: number, ctx = planContext(obs, memory, now)): Intention | RequestBlocked | null {
  const inv: Inventory = obs.inventory ?? {};
  const why = '你让我做的';
  // Gathering or making what the request needs. A step in its back-off for now waits; it is not done.
  const plan = (step: Step | null): Intention | RequestBlocked | null => {
    if (!step) return null;
    return fromStep('request', step, why, 75) ?? { blocked: 'blocked' in step ? step.blocked : RETRY_LATER };
  };
  const want = (key: Material): Want => key;
  const id = (key: Material): string => key === 'log' ? '#minecraft:logs' : key === 'planks' ? '#minecraft:planks' : `minecraft:${key}`;
  if (request.kind !== 'scout' && obs.dimension && obs.dimension !== 'minecraft:overworld') return { blocked: 'return_first' };
  switch (request.kind) {
    case 'scout': {
      const target = request.dimension === 'the_nether' ? '下界' : request.dimension === 'the_end' ? '末地' : '主世界';
      if (request.dimension === 'overworld' && (!obs.dimension || obs.dimension === 'minecraft:overworld')) return { blocked: 'already_home' };
      if (request.dimension !== 'overworld' && ((obs.health ?? 0) < 16 || (obs.food ?? 0) < 14)) return { blocked: 'not_ready' };
      const label = obs.dimension === 'minecraft:' + request.dimension ? '探查' + target + '落脚点' : '找传送门去' + target;
      return { ...call('request', 'portal:' + request.dimension, { skill: 'portal_scout', args: { dimension: request.dimension } }, label, why, 75), finishesRequest: true };
    }
    case 'station': return stationStep(request, obs, memory, inv, plan, why, ctx);
    case 'follow':
      return { ...call('request', 'follow', { skill: 'follow', args: { distance: 3, ticks: request.stay ? 20 * 60 * 10 : 20 * 20 } }, request.stay ? '跟着你、保护你' : '到你身边', why, 75), finishesRequest: !request.stay };
    case 'logs':
      return plan(nextStep('log', request.count, inv, ctx));
    case 'materials': {
      const left = request.items.slice(request.stored ?? 0);
      for (const item of left) {
        const step = nextStep(want(item.key), item.count, inv, ctx);
        if (step) return plan(step);
      }
      const next = left[0];
      if (!next) return null;
      // One material at a time, only as many as asked for (her-life e2e: asked for one log, she put in all fourteen).
      return call('request', `request:store:${next.key}`, { skill: 'chest_store', args: { x: request.chest[0], y: request.chest[1], z: request.chest[2], items: [id(next.key)], count: next.count } },
        '把材料放进箱子', why, 75);
    }
    case 'give': {
      const step = nextStep(want(request.key), request.count, inv, ctx);
      if (step) return plan(step);
      if (!obs.owner) return { blocked: 'owner_away' };
      return { ...call('request', 'request:give', { skill: 'give', args: { items: [id(request.key)], count: request.count } }, '把东西拿给你', why, 75), finishesRequest: true };
    }
    case 'home': {
      if (memory.home.bed && !memory.home.campBed && memory.home.builtAt) return null;
      const site = request.nearOwner && obs.owner ? obs.owner.at : request.anchor;
      const step = homeProject(inv, memory, ctx, site, obs);
      return step ? { ...step, activity: 'request', priority: 75, why, finishesRequest: step.call.skill === 'build_hut' } : null;
    }
    case 'farm': {
      if (request.planted) return plan(nextStep('bread', request.bread, inv, ctx));
      const centre = request.centre ?? homePoint(obs, memory) ?? obs.at ?? null;
      if (!centre) return { blocked: 'no_farm_ground' };
      if (!has.hoe(inv)) { const step = farmHoeStep(inv, ctx); if (step) return plan(step); }
      if (count.seeds(inv) < request.plots) { const step = nextStep('seeds', request.plots, inv, ctx); if (step) return plan(step); }
      return { ...call('request', 'farm', { skill: 'farm', args: { x: centre[0], y: centre[1] - 1, z: centre[2], radius: 5, till: request.plots, plantingOnly: true } }, '开田种地', why, 75), finishesRequest: request.bread === 0 };
    }
  }
}
export function stationStep(request: Extract<OwnerRequest, {kind: 'station'}>, obs: Observation, memory: LifeMemory, inv: Inventory, plan: (step: Step | null) => Intention | RequestBlocked | null, why: string, ctx: ReturnType<typeof planContext>): Intention | RequestBlocked | null {
      const auto = !request.chest || request.automatic;
      const bed = memory.home.bed;
      if (auto && (!memory.home.builtAt || !bed || memory.home.campBed)) return { blocked: 'station_no_home' };
      if (auto && (obs.task?.skill === 'prospect_iron' || !obs.at)) return { blocked: RETRY_LATER };
      const hopper = inv['minecraft:hopper'] ?? 0;
      const needed = request.smelter ? 3 : 1;
      const toCraft = Math.max(0, needed - hopper);
      const needsIron = (inv['minecraft:iron_ingot'] ?? 0) < 5 * toCraft;
      // While gathering, her farm and the mine can both be further from the house
      // than the site. A previous path failure must not cancel a later, different walk.
      if (request.chest && auto && needsIron && memory.home.furnace && memory.home.craftingTable && obs.pickUses !== undefined
        && (nextPassage(currentMine(memory), false) || inv['minecraft:raw_iron'])) return { blocked: RETRY_LATER };
      if (auto && bed && obs.at && distance(obs.at, bed) > 12) {
        if (distance(obs.at, bed) > 64) return { blocked: RETRY_LATER };
        if (ctx.blocked('station:home')) return { blocked: RETRY_LATER };
        const [x, y, z] = bed;
        return call('request', 'station:home', { skill: 'go_to', args: { x, y, z, reach: 3 } }, '回家准备搭装置', why, 75);
      }
      if (!request.chest) {
        const [x, y, z] = bed!;
        return call('request', 'station:site', { skill: 'station_survey', args: { x, y, z, smelter: !!request.smelter } },
          '在家附近找一块平整的空地', why, 75);
      }
      if (!obs.at || distance(obs.at, request.chest) > 32) return { blocked: 'station_out_of_range' };
      if (needsIron) {
        const step = ironStep(inv, memory, obs.time.day, ctx.blocked, needed, (obs.pickUses ?? 1) > 0);
        if (!step || !memory.home.furnace || distance(request.chest, memory.home.furnace) > 24) return { blocked: request.smelter ? 'smelter_iron' : 'station_iron' };
        return { ...step, activity: 'request', priority: 75 };
      }
      const stock = (id: string) => inv['minecraft:' + id] ?? 0;
      const chests = 1 + toCraft - stock('chest');
      const stones = request.smelter ? (stock('furnace') ? 3 : 11) : (stock('lever') ? 1 : 2);
      if (auto && stock('cobblestone') < stones && (obs.pickUses ?? 0) > 0 && !ctx.blocked('station:stone')) {
        return call('request', 'station:stone', { skill: 'mine', args: {
          blocks: ['minecraft:stone', 'minecraft:cobblestone'], count: stones - stock('cobblestone'), radius: 24,
        } }, '给装置备圆石', why, 75);
      }
      if (request.smelter && stock('cobblestone') < stones) return { blocked: 'smelter_parts' };
      // Craft searches for a nearby workbench, including one the owner just placed.
      if (chests > 0 && count.planks(inv) >= chests * 8)
        return plan({ call: { skill: 'craft', args: { item: 'minecraft:chest', count: chests } }, label: '做收集箱和漏斗用的箱子' });
      if (chests > 0) return plan(nextStep('planks', chests * 8, inv, ctx));
      if (toCraft) return plan({ call: { skill: 'craft', args: { item: 'minecraft:hopper', count: toCraft } }, label: '合成漏斗' });
      if (request.smelter) {
        if (!stock('furnace')) return plan({ call: { skill: 'craft', args: { item: 'minecraft:furnace', count: 1 } }, label: '给自动装置做熔炉' });
        const [x, y, z] = request.chest;
        return { ...call('request', 'smelter', { skill: 'auto_smelter', args: { x, y, z } }, '搭建自动熔炉', why, 75), finishesRequest: true };
      }
      if (!stock('lever') && !stock('stick')) return plan(nextStep('stick', 1, inv, ctx));
      if (stock('cobblestone') < (stock('lever') ? 1 : 2)) return { blocked: 'station_stone' };
      if (!stock('lever')) return plan({ call: { skill: 'craft', args: { item: 'minecraft:lever', count: 1 } }, label: '合成拉杆' });
      const [x, y, z] = request.chest;
      return { ...call('request', 'station', { skill: 'collection_station', args: { x, y, z } }, '搭建并测试漏斗收集箱', why, 75), finishesRequest: true };
}
