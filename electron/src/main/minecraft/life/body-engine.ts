import { initialMinecraftCompanionSnapshot, minecraftCompanionTaskSchema, minecraftStandaloneTaskSchema } from '../../../shared/minecraft-companion';
import type { MinecraftCompanionPolicy, MinecraftCompanionSnapshot, MinecraftCompanionTask, MinecraftCompanionTaskInput } from '../../../shared/minecraft-companion';
import type { OwnerRequest } from './brain';
import { count } from './items';
import type { LifeView, MinecraftLifeService, RequestRecord } from './life-service';
import { toPos } from './protocol';
import type { Pos } from './protocol';

const coordinate = (value: { x: number; y: number; z: number } | undefined): Pos | null => value ? [value.x, value.y, value.z] : null;

/** The model's basic Minecraft tasks, as requests in her own life. */
export function requestFromTask(input: Exclude<MinecraftCompanionTaskInput, { name: 'sequence' }>, homeChest?: Pos | null): OwnerRequest {
  const task = minecraftStandaloneTaskSchema.parse(input);
  switch (task.name) {
    case 'scoutDimension': return { kind: 'scout', dimension: task.parameters.dimension };
    case 'autoSmelter': return { kind: 'station', smelter: true, chest: task.parameters.chest === 'near_home' ? null : coordinate(task.parameters.chest)! };
    case 'collectionStation': return { kind: 'station', chest: task.parameters.chest === 'near_home' ? null : coordinate(task.parameters.chest)! };
    case 'gatherLogs': return { kind: 'logs', count: task.parameters.count };
    case 'gatherMaterials': {
      const chest = task.parameters.chest === 'home' ? homeChest : coordinate(task.parameters.chest);
      if (!chest) throw new Error('还没找到家里的箱子，请告诉我箱子坐标。');
      return { kind: 'materials', chest, items: task.parameters.requirements.map(item => ({ key: item.key, count: item.count })) };
    }
    case 'homestead': return { kind: 'home', anchor: coordinate(task.parameters.anchor), nearOwner: task.parameters.nearOwner === true };
    case 'farm': return { kind: 'farm', centre: coordinate(task.parameters.center), plots: task.parameters.plots ?? 6, bread: task.parameters.bread ?? 0 };
    case 'followOwner': return { kind: 'follow', stay: task.parameters.stay === true };
    case 'giveOwner': return { kind: 'give', key: task.parameters.key, count: task.parameters.count };
  }
}

/** Report inventory, not elapsed steps. Logs already carried also satisfy the requested amount. */
export function currentLogGoal({ request, observation }: LifeView) {
  if (!observation?.present || !observation.inventory || request?.status !== 'running' || request.request.kind !== 'logs') return undefined;
  return { current: count.logs(observation.inventory), target: request.request.count };
}

export function taskFromRecord(record: RequestRecord, logs?: ReturnType<typeof currentLogGoal>): MinecraftCompanionTask {
  return {
    taskId: record.taskId, requestId: record.taskId, name: record.name as MinecraftCompanionTask['name'],
    status: record.status, paused: false, createdAt: record.createdAt, updatedAt: record.updatedAt,
    connectionGeneration: 1, progress: { steps: record.steps, ...logs, ...(record.total ? { total: record.total, completed: record.completed } : {}) }, error: record.error,
  };
}

/**
 * The same surface the app uses for the old network helper, backed by her body in the mod and her
 * brain. Tools, game chat and the status page keep working unchanged.
 */
export class MinecraftBodyEngine {
  constructor(private readonly life: MinecraftLifeService, private readonly identity: () => { port: number; botName: string; ownerName: string; minecraft: string }) {}

  getState(): MinecraftCompanionSnapshot {
    const view = this.life.view();
    const id = this.identity();
    const obs = view.observation;
    const memory = this.life.memory();
    return {
      ...initialMinecraftCompanionSnapshot(),
      runtimeState: view.present ? 'ready' : 'starting',
      connectionState: view.present ? 'ready' : 'connecting',
      connectionGeneration: 1,
      config: { host: '127.0.0.1', port: id.port, username: id.botName, auth: 'offline', version: id.minecraft, ownerName: id.ownerName },
      task: view.request ? taskFromRecord(view.request, currentLogGoal(view)) : null,
      plan: obs?.plan ?? null,
      observation: obs?.present ? {
        at: Date.now(), alive: obs.alive !== false, health: obs.health ?? null, food: obs.food ?? null, dimension: obs.dimension ?? null,
        position: obs.at ? toPos(obs.at) : null, inventory: { ...(obs.inventory ?? {}) },
        home: view.home ? { ...toPos(view.home), finished: !!memory?.home.bed && !memory.home.campBed } : null,
      } : null,
      engine: { running: view.activity, paused: false, blocked: false, disposed: false,
        goal: view.activity ? { name: view.doing, taskId: view.request?.status === 'running' ? view.request.taskId : null, progress: null, stalls: 0 } : null },
      events: view.recent.map(item => ({ at: item.at, type: 'life', taskId: null, summary: item.text })),
      updatedAt: Date.now(),
    };
  }

  async start(input: MinecraftCompanionTaskInput, assertCurrent?: () => void): Promise<MinecraftCompanionSnapshot> {
    assertCurrent?.();
    const task = minecraftCompanionTaskSchema.parse(input);
    const tasks = task.name === 'sequence' ? task.parameters.tasks : [task];
    const [first, ...rest] = tasks.map(step => requestFromTask(step, this.life.memory()?.home.chest));
    const request = first!;
    if (request.kind === 'follow' || (request.kind === 'home' && request.nearOwner)) {
      if (!this.life.view().observation?.owner) throw new Error('The owner is not in sight');
    }
    this.life.ask(request, task.name, rest);
    return this.getState();
  }

  async cancel(): Promise<MinecraftCompanionSnapshot> {
    await this.life.cancelRequest();
    return this.getState();
  }

  /** Her body stays in her world; there is nothing to disconnect. */
  async disconnect(): Promise<MinecraftCompanionSnapshot> { return this.getState(); }

  async setPolicy(policy: MinecraftCompanionPolicy): Promise<Required<MinecraftCompanionPolicy>> {
    return { risk: policy.risk ?? 'normal', guard: policy.guard ?? 'self_first' };
  }

  say(text: string): Promise<void> { return this.life.say(text); }
}
