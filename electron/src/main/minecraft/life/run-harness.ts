/**
 * Long-run harness: a real Fabric server with the DeskPet mod, her body, and this brain, for a number of
 * in-game days. Writes a timeline and the measurements the owner agreed on: survival time, deaths, idle
 * minutes, model calls (always 0 here) and what she got done.
 *
 *   node <compiled>/run-harness.js <runDir> <seed> <days> [tickRate]
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, cpSync, existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEDICATED_READY, MinecraftDedicatedConsole } from '../dedicated-console';
import { MinecraftBodyEngine } from './body-engine';
import { MinecraftLifeService } from './life-service';
import { batchSession, finishWorld, segment } from './knowledge/batch';
import { count } from './items';
import type { LifeEvent, LifeResponse, Observation, Pos } from './protocol';

const offlineUuid = (name: string): string => {
  const hash = createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  hash[6] = (hash[6]! & 0x0f) | 0x30; hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

async function main(): Promise<void> {
  if (process.argv[2] === '--finish-knowledge') return finishWorld(process.argv[3]!, process.argv[4] === 'restart');
  const knowledge = batchSession();
  const [runDir, seed = '20261209', daysText = '2', rateText = '40', template = ''] = process.argv.slice(2);
  if (!runDir) throw new Error('usage: run-harness <runDir> <seed> <days> [tickRate] [artifactTemplate]');
  const dir = resolve(runDir), serverDir = join(dir, 'server');
  const days = Number(daysText), tickRate = Number(rateText);
  const station = process.env.DESKPET_HARNESS_STATION;
  if (station && station !== 'autoSmelter' && station !== 'collectionStation') throw new Error('Unknown workshop task');
  const stopAtStation = process.env.DESKPET_HARNESS_STOP_AT_STATION === '1';
  const stopAtFurnace = process.env.DESKPET_HARNESS_STOP_AT_FURNACE === '1';
  const stopInMine = Number(process.env.DESKPET_HARNESS_STOP_IN_MINE ?? 0);
  const port = Number(process.env.DESKPET_HARNESS_PORT ?? 25661);
  if (!Number.isInteger(port) || port < 1 || port >= 65535) throw new Error('DESKPET_HARNESS_PORT must be 1–65534');
  mkdirSync(join(serverDir, 'config'), { recursive: true });
  if (template && !existsSync(join(serverDir, 'server.jar'))) {
    for (const name of ['server.jar', 'fabric-libraries', 'libraries', 'versions']) {
      if (existsSync(join(template, name))) cpSync(join(template, name), join(serverDir, name), { recursive: true, mode: constants.COPYFILE_FICLONE });
    }
    mkdirSync(join(serverDir, 'mods'), { recursive: true });
    for (const mod of ['fabric-api-0.136.1+1.21.8.jar', 'polymer-bundled-0.13.8+1.21.8.jar', 'sgui-1.10.2+1.21.8.jar'])
      if (existsSync(join(template, 'mods', mod))) cpSync(join(template, 'mods', mod), join(serverDir, 'mods', mod));
  }
  // The server runs tickRate/20 times faster than real time, but her cooldowns and waits mean game time:
  // "try again in a minute" must not become thirteen game minutes. Drive her clock by world ticks (50 ms
  // each), interpolated between observations and never running backwards. Fixed epoch, so a restart with the
  // same memory keeps its deadlines. DESKPET_LIFE_CLOCK=wall restores the old wall clock for comparisons.
  const GAME_EPOCH = Date.UTC(2026, 0, 1);
  const clock = { tick: -1, wall: 0, last: GAME_EPOCH };
  const gameNow = () => {
    if (clock.tick >= 0) clock.last = Math.max(clock.last,
      GAME_EPOCH + clock.tick * 50 + Math.min(Date.now() - clock.wall, 2000) * tickRate / 20);
    return clock.last;
  };
  const now = process.env.DESKPET_LIFE_CLOCK === 'wall' ? undefined : gameNow;
  const botName = 'XiaoXingyu';
  writeFileSync(join(serverDir, 'config', 'deskpet-plan.json'), JSON.stringify({ ownerUuid: '', botUuid: offlineUuid(botName), botName }));
  writeFileSync(join(serverDir, 'server.properties'), `level-seed=${seed}\ndifficulty=normal\n`);
  writeFileSync(join(serverDir, '.deskpet-test-server'), 'polymer\n');
  const log = join(dir, 'timeline.jsonl');
  const write = (entry: Record<string, unknown>) => {
    const wall = new Date().toISOString();
    appendFileSync(log, JSON.stringify({ wall, ...entry }) + '\n');
    return wall;
  };

  const mod = process.env.DESKPET_MOD_DIR ?? resolve(__dirname, '../../../../../../minecraft-mod');
  const child = spawn('python3', [join(mod, 'scripts/start-test-server.py'), '--accept-eula', '--jar', join(mod, 'build/libs/deskpet-0.1.0.jar')], {
    cwd: mod, env: { ...process.env, DESKPET_TEST_SERVER_DIR: serverDir, DESKPET_TEST_SERVER_PORT: String(port), DESKPET_TEST_RCON_PORT: String(port + 1) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.on('data', chunk => appendFileSync(join(dir, 'server-stderr.log'), chunk));
  child.stdout.on('data', chunk => appendFileSync(join(dir, 'server-stdout.log'), chunk));
  const console = new MinecraftDedicatedConsole(child, () => undefined);
  await console.waitFor(DEDICATED_READY, 600_000, 'readiness');
  console.send(`tick rate ${tickRate}`);
  console.send('gamerule playersSleepingPercentage 100');

  const started = new Date().toISOString();
  const metrics = { deaths: [] as Array<Record<string, unknown>>, skills: {} as Record<string, { ok: number; failed: number; reasons: Record<string, number> }>,
    idleChecks: 0, checks: 0, aliveChecks: 0, remarks: 0 };
  let lastObservationDay = 0;
  let lastHealth: number | null = null;
  let lastPosition: Pos | null = null;
  let interruptedDoing: string | null = null;
  const recentSkills: Record<string, unknown>[] = [];
  const rememberSkill = (entry: Record<string, unknown>) => {
    recentSkills.push(entry);
    if (recentSkills.length > 8) recentSkills.shift();
  };
  // Capture the first live observation before the brain can issue work or refresh its home.
  const checkpoint = (obs: Observation) => {
    const memory = life.memory();
    return { tick: obs.time.tick, at: obs.at, dimension: obs.dimension, inventory: obs.inventory,
      edible: obs.inventory ? count.food(obs.inventory) : null, health: obs.health,
      food: obs.food, worldId: memory?.worldId, giftCount: memory?.gifts.length, stats: memory?.stats, home: memory?.home, farm: memory?.farm,
      pantry: memory?.pantry ?? null, granary: memory?.granary ?? null, pen: obs.pen ?? null, focus: memory?.focus ?? null,
      ironSearchDay: memory?.ironSearchDay ?? null, stoneSearchDay: memory?.stoneSearchDay ?? null,
      mine: memory?.mine, production: memory?.production, furnaceWork: obs.furnaceWork, stationWork: obs.stationWork };
  };
  let initial: ReturnType<typeof checkpoint> | undefined;
  let removal: Promise<LifeResponse> | undefined;
  const server = {
    getState: () => ({ status: console.closed ? 'stopped' : 'running', startedAt: started }),
    lifeRequest: (input: Parameters<MinecraftDedicatedConsole['lifeRequest']>[0], timeoutMs?: number) => {
      if (input.op === 'say') { metrics.remarks++; write({ say: input.text }); }
      if (input.op === 'do') {
        interruptedDoing = null;
        const wall = write({ do: input.skill, args: input.args });
        rememberSkill({ wall, do: input.skill, args: input.args, taskId: input.taskId });
      }
      const reply = console.lifeRequest(input, timeoutMs);
      if (input.op === 'remove') removal = reply;
      if (input.op !== 'observe') return reply;
      return reply.then(response => {
        const obs = response.state;
        if (response.ok && typeof obs?.time?.tick === 'number') { clock.tick = obs.time.tick; clock.wall = Date.now(); }
        if (response.ok && obs?.present && obs.alive !== false) {
          if (!initial) { initial = checkpoint(obs); write({ initial }); }
          lastHealth = obs.health ?? lastHealth;
          lastPosition = obs.at ?? lastPosition;
        }
        return response;
      });
    },
    onLifeEvent: (listener: (event: LifeEvent) => void) => console.onLifeEvent(event => {
      const wall = write({ event });
      if (event.type === 'done') {
        rememberSkill({ wall, event });
        // The mod can finish the interrupted skill immediately before emitting the death.
        if (event.outcome.reason === 'died') interruptedDoing = life.view().doing;
        const entry = metrics.skills[event.skill] ??= { ok: 0, failed: 0, reasons: {} };
        if (event.outcome.ok) entry.ok++; else { entry.failed++; const reason = `${event.outcome.kind}:${event.outcome.reason}`; entry.reasons[reason] = (entry.reasons[reason] ?? 0) + 1; }
      }
      if (event.type === 'danger') lastHealth = event.health;
      if (event.type === 'died') {
        metrics.deaths.push({ wall, cause: event.cause, attacker: event.attacker, day: lastObservationDay,
          doing: interruptedDoing ?? life.view().doing, lastHealth, lastPosition, recentSkills: recentSkills.slice() });
        interruptedDoing = null;
        lastHealth = null;
        lastPosition = null;
      }
      if (event.type === 'respawned') lastPosition = event.at;
      listener(event);
    }),
    worldRequest: (input: { action: 'state' }) => console.worldRequest(input),
  };
  const life: MinecraftLifeService = new MinecraftLifeService({ server, memoryDirectory: join(dir, 'memory'), pumpMs: 500, knowledge, ...(now && { now }) });
  life.setEnabled(true);
  if (station === 'autoSmelter' || station === 'collectionStation') {
    await life.whenIdle();
    const body = new MinecraftBodyEngine(life, () => ({ port, botName, ownerName: 'OwnerTest', minecraft: '1.21.8' }));
    const snapshot = await body.start({ name: station, parameters: { chest: 'near_home' } });
    write({ accepted: snapshot.task });
  }

  await new Promise<void>((resolveRun, rejectRun) => {
    const timer = setInterval(() => {
      if (console.closed) { clearInterval(timer); rejectRun(new Error('Server exited before the requested duration')); return; }
      const view = life.view();
      const obs = view.observation;
      if (!obs) return;
      metrics.checks++;
      if (obs.alive !== false && obs.present) metrics.aliveChecks++;
      if (!view.activity || view.activity === 'rest' || view.activity === 'wander') metrics.idleChecks++;
      lastObservationDay = obs.time.day;
      if (metrics.checks % 15 === 0) write({ state: { tick: obs.time.tick, day: obs.time.day, tod: obs.time.timeOfDay, at: obs.at,
        health: obs.health, food: obs.food, edible: obs.inventory ? count.food(obs.inventory) : null,
        doing: view.doing, why: view.why, needs: view.needs, inventory: obs.inventory, pen: obs.pen ?? null, focus: view.focus } });
      const digging = stopInMine > 0 && obs.task?.mine?.why === 'working'
        && obs.task.mine.steps >= stopInMine && !obs.task.mine.returned;
      const taskEnded = station && view.request && view.request.status !== 'running';
      if (taskEnded) write({ request: view.request });
      if ((digging || taskEnded || (stopAtFurnace && obs.furnaceWork)
        || (stopAtStation && obs.stationWork) || obs.time.tick >= days * 24_000) && obs.present && obs.alive !== false) { clearInterval(timer); resolveRun(); }
    }, 1000);
  });
  // Minecraft still ticks players during a freeze. Use the mod's atomic last
  // frame at removal, not an earlier observation of a moving player.
  console.send('tick rate 20');
  console.send('tick freeze');
  await life.whenIdle();
  await life.dispose();
  const saved = await removal;
  if (!saved?.ok || saved.state?.present) throw new Error('Could not save the player');
  const final = saved.departed;
  if (!initial || !final?.present || final.alive === false) throw new Error('Missing live checkpoint');
  const end = checkpoint(final);
  write({ end });
  const memory = life.memory();
  const request = station ? life.view().request : undefined;
  console.send('stop');
  await console.exit;
  if (child.exitCode !== 0) throw new Error('Server did not shut down normally');
  const report = {
    ...(knowledge ? { knowledge: segment(knowledge) } : {}),
    seed, days, tickRate, clock: now ? 'game' : 'wall', finishedDay: final.time.day, ticks: end.tick,
    initial, end, request, checks: metrics.checks, idleChecks: metrics.idleChecks, aliveChecks: metrics.aliveChecks,
    deaths: metrics.deaths, idleShare: metrics.checks ? metrics.idleChecks / metrics.checks : null,
    modelCalls: life.focusModelCalls, remarks: metrics.remarks, skills: metrics.skills, stats: memory?.stats, home: memory?.home, farm: memory?.farm,
    fears: memory?.fears, mood: memory?.mood,
  };
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

main().catch(error => { process.stderr.write(String(error instanceof Error ? error.stack : error) + '\n'); process.exit(1); });
