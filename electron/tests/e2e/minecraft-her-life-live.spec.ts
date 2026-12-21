import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { log } from 'node:console';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { herLifeModel } from '../support/minecraft-her-life-model';
import { connectHerLifeOwner } from '../support/minecraft-her-life-owner';
import { readHerLifeDiaryFacts, readHerLifePersistence, readSavedHerLifeChest, readSavedHuts } from '../support/minecraft-her-life-evidence';
import { seedHerLifeRuntimeCache } from '../support/minecraft-her-life-runtime-cache';

const output = process.env.DESKPET_HER_LIFE_OUTPUT ?? '/private/tmp/deskpet/output/mc-life-e2e-20261211';
const candidate = '/private/tmp/deskpet/output/mc-life-install-20261211/stages/deskpet-daily-yVTK8b/forge/DeskPet Electron-darwin-arm64/DeskPet Electron.app';
const candidateHash = '4e3cf7900f4c5a00f78b75c910e9e9dbf9923eb795076e91930d5961534a3802';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
type Row = { step: string; status: 'pass' | 'fail' | 'blocked'; evidence: unknown; at: string };
test.describe.configure({ retries: 0 });

function listeners(port: number): string {
  try { return execFileSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }); }
  catch (e) { if ((e as { status?: number }).status === 1) return ''; throw e; }
}

function ownedProcessTree(pid: number) {
  const all = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' }).trim().split('\n').map(line => {
    const parts = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line)!;
    return { pid: Number(parts[1]), parent: Number(parts[2]), executable: parts[3]! };
  });
  const ids = new Set([pid]);
  let previous = 0;
  while (ids.size !== previous) { previous = ids.size; for (const row of all) if (ids.has(row.parent)) ids.add(row.pid); }
  return all.filter(row => ids.has(row.pid)).map(row => {
    // Inspect only our descendants. Persist classification, never full process arguments.
    let command = '';
    try { command = execFileSync('/bin/ps', ['-p', String(row.pid), '-o', 'command='], { encoding: 'utf8' }); }
    catch (error) { if ((error as { status?: number }).status !== 1) throw error; }
    return { ...row, exitedBeforeArgumentCheck: !command, minecraftNetworkHelper: command.includes('minecraft-companion-runtime') };
  });
}

// This is a real network/download/server test. The default suite must never start it.
// eslint-disable-next-line no-empty-pattern
test('her life through the real isolated app, server, console and synthetic owner', async ({}, testInfo) => {
  test.skip(process.env.DESKPET_HER_LIFE_LIVE !== '1', 'Opt in with DESKPET_HER_LIFE_LIVE=1.');
  test.setTimeout(65 * 60_000);
  const packaged = process.env.DESKPET_HER_LIFE_TARGET === 'packaged';
  await mkdir(output, { recursive: true });
  const resumeRoot = process.env.DESKPET_HER_LIFE_RESUME_ROOT;
  const focus = process.env.DESKPET_HER_LIFE_FOCUS;
  const realChat = focus === 'owner-real';
  const localModel = realChat ? process.env.DESKPET_HER_LIFE_OLLAMA_MODEL : undefined;
  if (realChat && !localModel) throw Error('Choose an installed Ollama model explicitly.');
  const autonomous = focus === 'wand-auto';
  const finishHouse = focus === 'wand-finish' || autonomous;
  const wandOnly = focus === 'wand' || finishHouse;
  const errands = focus === 'errands';
  const focused = realChat || focus === 'chest-wand' || focus === 'chest' || wandOnly || errands;
  if (focused && !resumeRoot) throw Error('Focused checks require a previously observed isolated profile.');
  const run = await realpath(await mkdtemp(join(output, resumeRoot ? 'continuation-' : packaged ? 'packaged-' : 'dev-')));
  let root = resumeRoot ? await realpath(resumeRoot) : join(run, 'isolated');
  let profile = join(root, 'profile');
  let phase = process.env.DESKPET_HER_LIFE_WARM_CACHE === '1' ? 'warm' : 'cold';
  if (resumeRoot) {
    const marker = JSON.parse(await readFile(join(root, 'isolated-candidate.json'), 'utf8'));
    if (!root.startsWith((await realpath(output)) + '/') || marker.purpose !== 'deskpet-isolated-candidate') throw Error('Continuation must use an existing isolated test profile under the evidence directory.');
    phase = 'continuation';
  }
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'isolated-candidate.json'), JSON.stringify({ version: 1, purpose: 'deskpet-isolated-candidate' }), { mode: 0o600 });
  const rows: Row[] = [];
  const model = await herLifeModel(join(run, 'model-requests.jsonl'), localModel);
  let app: ElectronApplication | undefined;
  let page: Page | undefined;
  let owner: Awaited<ReturnType<typeof connectHerLifeOwner>> | undefined;
  let savedChestBefore: Awaited<ReturnType<typeof readSavedHerLifeChest>> | undefined;
  let hutsBefore: Record<string, string> | undefined;
  let existingChest: readonly [number, number, number] | undefined;
  const add = async (step: string, status: Row['status'], evidence: unknown) => {
    rows.push({ step, status, evidence, at: new Date().toISOString() });
    await writeFile(join(run, 'scenario.json'), JSON.stringify({ target: packaged ? 'packaged' : 'dev', root, rows }, null, 2) + '\n');
    log(`[her-life] ${step}: ${status} ${JSON.stringify(evidence).slice(0, 900)}`);
  };
  const capture = async (label: string) => {
    if (!page || page.isClosed()) return;
    await page.screenshot({ path: join(run, phase + '-' + label + '.png'), fullPage: true });
    await writeFile(join(run, phase + '-' + label + '.txt'), await page.locator('body').innerText());
  };
  const readState = async () => page!.evaluate(async () => ({
    dedicated: await window.deskpet.minecraftDedicated!.getState(),
    companion: await window.deskpet.minecraftCompanion!.getState(),
    world: await window.deskpet.minecraftWorld!.getState(),
  }));
  const saveState = async (label: string) => {
    const state = await readState();
    await writeFile(join(run, label + '.json'), JSON.stringify(state, null, 2) + '\n');
    return state;
  };
  const wait = async (condition: () => Promise<boolean>, timeout: number, label: string) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) { if (await condition()) return; await delay(1000); }
    throw Error('Timed out: ' + label);
  };
  const launch = async () => {
    const env: Record<string, string> = {};
    for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'DISPLAY']) if (process.env[key]) env[key] = process.env[key]!;
    const executablePath = join(candidate, 'Contents/MacOS/deskpet-electron');
    if (packaged) expect(hash(await readFile(join(candidate, 'Contents/Resources/app.asar')))).toBe(candidateHash);
    app = await electron.launch({
      ...(packaged ? { executablePath } : {}),
      args: [...(packaged ? [] : [process.env.DESKPET_HER_LIFE_DEV_APP ?? join(output, 'dev-app')]), '--use-mock-keychain', '--deskpet-isolated-profile=' + root],
      env, cwd: process.cwd(), timeout: 60_000,
    });
    app.process().stdout?.on('data', bytes => { void appendFile(join(run, 'main.stdout.log'), bytes); });
    app.process().stderr?.on('data', bytes => { void appendFile(join(run, 'main.stderr.log'), bytes); });
    const identity = await app.evaluate(({ app }) => ({ profile: app.getPath('userData'), packaged: app.isPackaged, appPath: app.getAppPath(), pid: process.pid }));
    expect(identity.profile).toBe(profile);
    expect(identity.packaged).toBe(packaged);
    await appendFile(join(run, 'identity.jsonl'), JSON.stringify({ ...identity, phase, source: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), candidateHash: packaged ? candidateHash : null }) + '\n');
    const proxy = await app.evaluate(({ session }) => session.defaultSession.resolveProxy('https://github.com/adoptium/temurin21-binaries/'));
    await appendFile(join(run, 'proxy.jsonl'), JSON.stringify({ at: new Date().toISOString(), phase, proxy }) + '\n');
    // Observe destinations without recording signed URL queries, credentials or request bodies.
    await app.evaluate(({ net }) => {
      const original = net.fetch.bind(net);
      const observations: unknown[] = [];
      (globalThis as unknown as { herLifeNetwork: unknown[] }).herLifeNetwork = observations;
      net.fetch = (input: string, options?: object) => {
        const url = new URL(String(input));
        observations.push({ at: new Date().toISOString(), destination: url.origin + url.pathname,
          model: /chat\/completions|\/responses|\/api\/chat|\/messages/u.test(url.pathname) });
        return original(input, options);
      };
    });
    await wait(async () => !!app!.windows().find(w => w.url().includes('/main_window/')), 60_000, 'console window');
    page = app.windows().find(w => w.url().includes('/main_window/'))!;
    page.on('pageerror', e => { void appendFile(join(run, 'renderer-errors.log'), String(e) + '\n'); });
    await expect(page.locator('.app-shell')).toBeVisible({ timeout: 30_000 });
    await capture('launch');
  };
  const settingsPage = async () => {
    await page!.locator('nav').getByRole('button', { name: '设置', exact: true }).click();
    await capture('settings-navigation');
    await page!.getByRole('tab', { name: 'Minecraft', exact: true }).click();
    await expect(page!.locator('.dedicated-settings')).toBeVisible();
  };
  const worldPage = async () => {
    await page!.locator('nav').getByRole('button', { name: '工具', exact: true }).click();
    await page!.locator('.page-tabs').getByRole('tab', { name: '陪玩', exact: true }).click();
    await expect(page!.getByRole('tab', { name: '她的世界', exact: true })).toBeVisible();
    await page!.getByRole('tab', { name: '她的世界', exact: true }).click();
    await expect(page!.locator('.minecraft-world')).toBeVisible();
  };
  const safely = async (step: string, work: () => Promise<unknown>) => {
    try {
      const evidence = await work();
      const blocked = evidence !== null && typeof evidence === 'object' && 'fixtureBlocked' in evidence && evidence.fixtureBlocked;
      await add(step, blocked ? 'blocked' : 'pass', evidence); return !blocked;
    }
    catch (e) { await capture(step.replace(/[^a-z0-9]/giu, '-') + '-failure').catch(() => undefined); await add(step, 'fail', String(e)); return false; }
  };
  try {
    for (const port of [25565, 38271]) if (listeners(port)) throw Error(`Required local port ${port} is occupied; no process was stopped.`);
    if (focused) {
      const saved = await readHerLifePersistence(profile, join(profile, 'minecraft-dedicated/server/world'), 'DeskPetCore');
      if (autonomous) hutsBefore = await readSavedHuts(profile, join(profile, 'minecraft-dedicated/server/world'));
      existingChest = saved.life.memory.home.chest ?? undefined;
      if (existingChest) {
        savedChestBefore = await readSavedHerLifeChest(profile, join(profile, 'minecraft-dedicated/server/world'), existingChest);
        await writeFile(join(run, 'chest-before.json'), JSON.stringify(savedChestBefore, null, 2));
      }
    }
    if (phase === 'warm') await add('runtime cache diagnostic', 'pass', await seedHerLifeRuntimeCache(profile, join(run, 'runtime-cache.json')));
    if (wandOnly || errands || realChat) {
      // Operator rights only for the synthetic owner in the explicitly marked test profile.
      // Preview compilation and owner approval still go through the ordinary wand/menu handlers.
      const opsPath = join(profile, 'minecraft-dedicated/server/ops.json');
      const ops = JSON.parse(await readFile(opsPath, 'utf8')) as Array<{ uuid: string }>;
      const ownerUuid = 'aed63cf4-56bf-3aa7-b6f2-1047f8a22c30';
      await writeFile(opsPath, JSON.stringify([...ops.filter(op => op.uuid !== ownerUuid),
        { uuid: ownerUuid, name: 'OwnerTest', level: 4, bypassesPlayerLimit: false }], null, 2) + '\n');
      await add('isolated owner fixture', 'pass', { syntheticOperator: 'OwnerTest',
        purpose: realChat ? 'Set morning before the first message so local model loading cannot use up daylight.'
          : autonomous ? 'Export only and speed up ticks. No material grants.' : finishHouse ? 'Export plan, stock empty chest slots after shortage and accelerate game ticks.' : errands ? 'Prepare a small irrigated plot in the isolated world.' : 'Read-only plan export.' });
    }
    await launch();
    await add('isolation', 'pass', { profile, mockKeychain: true, candidateHash: packaged ? candidateHash : null });
    const setup = async () => {
      const setupStarted = Date.now();
      await settingsPage();
      const panel = page!.locator('.dedicated-settings');
      await capture('setup-fresh');
      await panel.getByLabel('主人玩家名', { exact: true }).fill('OwnerTest');
      await panel.getByRole('button', { name: '保存玩家名', exact: true }).click();
      await wait(async () => (await readState()).dedicated.ownerName === 'OwnerTest', 15_000, 'saved synthetic identity');
      await capture('setup-owner-saved');
      const start = Date.now();
      await panel.getByRole('button', { name: '同意 EULA', exact: true }).click();
      let previous = '';
      while (Date.now() - start < 12 * 60_000) {
        const state = await page!.evaluate(() => window.deskpet.minecraftDedicated!.getState());
        const stage = JSON.stringify({ status: state.status, error: state.error, versions: state.versions });
        if (stage !== previous) {
          await appendFile(join(run, 'setup-stages.jsonl'), JSON.stringify({ at: new Date().toISOString(), phase, elapsedMs: Date.now() - setupStarted, ...state }) + '\n');
          await capture('setup-' + state.status); previous = stage;
        }
        if (state.status === 'running') return { elapsedMs: Date.now() - setupStarted, state };
        if (['error', 'gave_up', 'unpackaged'].includes(state.status)) throw Error(stage);
        await delay(2000);
      }
      throw Error('Local-world setup exceeded 12 minutes; see stages and download destinations.');
    };
    let ready = resumeRoot ? await safely('1 resume previously observed isolated world', async () => {
      await wait(async () => (await readState()).dedicated.status === 'running', 120_000, 'continued world startup');
      const state = await saveState('continued-world');
      expect(state.dedicated.ownerName).toBe('OwnerTest');
      return { root, priorColdAndNaturalLifeEvidence: 'Preserved in the original run; this continuation does not repeat or replace it.', worldId: state.world.status?.worldId };
    }) : await safely(phase === 'warm' ? '1 warm-cache diagnostic setup' : '1 local-world setup', setup);
    if (!ready && phase === 'cold' && process.env.DESKPET_HER_LIFE_CONTINUE_WITH_CACHE === '1') {
      const network = await app!.evaluate(() => (globalThis as unknown as { herLifeNetwork: unknown[] }).herLifeNetwork);
      await writeFile(join(run, 'cold-network.json'), JSON.stringify(network ?? [], null, 2));
      await app!.close(); app = undefined;
      root = join(run, 'warm-isolated'); profile = join(root, 'profile'); phase = 'warm';
      await mkdir(root, { mode: 0o700 });
      await writeFile(join(root, 'isolated-candidate.json'), JSON.stringify({ version: 1, purpose: 'deskpet-isolated-candidate' }), { mode: 0o600 });
      await add('runtime cache diagnostic', 'pass', await seedHerLifeRuntimeCache(profile, join(run, 'runtime-cache.json')));
      await launch();
      ready = await safely('1 warm-cache diagnostic setup', setup);
    }
    if (!ready) {
      for (const step of ['2 mod body and full day', '3 console/map/diary', '4 owner game chat and tasks', '5 pause/resume/relaunch', '6 wand plans']) await add(step, 'blocked', `The app could not start this ${phase === 'warm' ? 'cache-assisted diagnostic' : 'cold'} local world. No alternate server was substituted.`);
    } else {
      await worldPage();
      const body = await safely('2 mod body joins', async () => {
        await wait(async () => (await readState()).companion.connectionState === 'ready', 120_000, 'mod body ready');
        const state = await saveState('body-joined');
        expect(state.dedicated.settings.herBody ?? 'mod').toBe('mod');
        expect(state.world.status?.herOnline).toBe(true);
        const processes = ownedProcessTree(app!.process().pid!);
        await writeFile(join(run, 'mod-body-processes.json'), JSON.stringify(processes, null, 2));
        expect(processes.filter(p => p.minecraftNetworkHelper)).toHaveLength(0);
        const lifeFiles = await readdir(join(profile, 'minecraft-dedicated/life'));
        expect(lifeFiles.some(p => p.endsWith('.json'))).toBe(true);
        return { lifeFiles, state };
      });
      if (body) {
        if (resumeRoot) await add('2 prior natural-life observation', 'pass', { continuedProfile: root, note: 'Use the original scenario.json and life-timeline.jsonl for the completed normal-speed observation. No duration is claimed by this continuation.' });
        else await safely('2 natural life at normal speed', async () => {
          const start = Date.now();
          const before = await readState();
          const initialDay = before.world.status!.gameDay;
          const initialTime = before.world.status!.gameTime;
          const required = Math.max(900_000, Number(process.env.DESKPET_HER_LIFE_OBSERVE_MS ?? 1_210_000));
          if (!Number.isFinite(required)) throw Error('Observation duration must be a finite number of milliseconds.');
          let state = before;
          while (Date.now() - start < required) {
            state = await readState();
            await appendFile(join(run, 'life-timeline.jsonl'), JSON.stringify({ at: new Date().toISOString(), elapsedMs: Date.now() - start, ...state }) + '\n');
            if (state.dedicated.status !== 'running') throw Error('World stopped during natural life');
            if (Math.floor((Date.now() - start) / 60_000) > Math.floor((Date.now() - start - 10_000) / 60_000)) log(`[her-life] living ${Math.floor((Date.now() - start) / 60_000)}m: ${state.world.activity}`);
            await delay(10_000);
          }
          const ticks = (state.world.status!.gameDay - initialDay) * 24000 + state.world.status!.gameTime - initialTime;
          await saveState('life-after-observation'); await capture('life-after-observation');
          expect(model.requests).toHaveLength(0);
          return { elapsedMs: Date.now() - start, gameTicks: ticks, fullDay: ticks >= 24000, modelRequests: model.requests.length };
        });
        await safely('3 console map and timeline', async () => {
          const state = await saveState('console');
          if (state.world.status?.surface) {
            await expect(page!.locator('.mc-surface canvas')).toBeVisible();
            await page!.locator('.minecraft-world-map-view').screenshot({ path: join(run, 'map-snapshot.png') });
          } else {
            expect(state.world.mapImage?.dataUrl).toMatch(/^data:image\/png;base64,/u);
            if (state.world.mapImage) await writeFile(join(run, 'map-snapshot.png'), Buffer.from(state.world.mapImage.dataUrl.split(',')[1]!, 'base64'));
          }
          await page!.getByRole('button', { name: '看看她的世界', exact: true }).click();
          await expect(page!.getByTitle('她的世界地图')).toBeVisible();
          await capture('console-map');
          const timeline = state.world.events.filter(e => e.type === 'life');
          await writeFile(join(run, 'diary-life-facts.json'), JSON.stringify(timeline, null, 2));
          const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
          const diary = { facts: await readHerLifeDiaryFacts(state.dedicated.worldPath, date, 'Asia/Shanghai'),
            preferences: await page!.evaluate(() => window.deskpet.journal!.preferences()),
            entries: await page!.evaluate(() => window.deskpet.journal!.list()) };
          await writeFile(join(run, 'diary.json'), JSON.stringify(diary, null, 2));
          expect(state.world.activity).not.toMatch(/provider|\bJob\b|回执|投递|去重证据/u);
          return { activity: state.world.activity, lifeEvents: timeline.length, mapAt: state.world.status?.surface?.at ?? state.world.mapImage?.at };
        });
        if (!wandOnly) await safely('4 owner joins and no-model chat', async () => {
          const state = await readState();
          owner = await connectHerLifeOwner({ port: state.dedicated.port, evidencePath: join(run, 'owner.jsonl') });
          const position = state.companion.observation!.position!;
          await owner.approachHer([position.x, position.y, position.z]);
          if (resumeRoot && (await page!.evaluate(() => window.deskpet.app.getState())).activeProviderId) {
            return { syntheticOwner: 'OwnerTest', priorNoModelCheck: 'Already recorded in the original/earlier continuation; the resumed profile now has a test model configured.' };
          }
          await owner.sendChat('过来找我');
          await wait(async () => (await readFile(join(run, 'owner.jsonl'), 'utf8')).includes('桌宠还没有可用的模型'), 30_000, 'in-game no-model reply');
          expect(model.requests).toHaveLength(0);
          return { syntheticOwner: 'OwnerTest', reply: '桌宠还没有可用的模型。', modelRequests: 0 };
        });
        if (owner) {
          await safely(realChat ? '4 configure local Ollama' : '4 configure local fake model', async () => {
            await page!.evaluate(async ({ base, localModel }) => {
              const provider = await window.deskpet.providers.upsert({ id: crypto.randomUUID(), kind: localModel ? 'ollama' : 'lm-studio',
                ...(localModel ? { ollamaNumCtx: 16384 } : {}), name: 'Isolated her-life test', baseUrl: base + '/v1',
                model: localModel ?? 'her-life-fixture', enabled: true, supportsTools: true, localExecutionConfirmed: true,
                contextWindowTokens: 16384, maxOutputTokens: 512 });
              await window.deskpet.providers.select(provider.id);
            }, { base: model.base, localModel });
            const count = model.requests.length;
            const idleMs = focused ? 1000 : 60_000;
            await delay(idleMs);
            expect(model.requests.length).toBe(count);
            return { base: model.base, idleMs, idleRequests: model.requests.length - count };
          });
          await safely('4 daylight for bounded owner requests', async () => {
            if (realChat) {
              await owner!.sendChat('/time set day');
              await wait(async () => owner!.bot.time.timeOfDay < 2000, 10_000, 'morning in isolated chat fixture');
            }
            return owner!.waitForDaylight();
          });
          const conversations = realChat
            ? [['collect', '帮我砍五块原木，先放在你自己背包里'], ['logs', '把三块原木拿给我吧'], ['chest', '先给我一块原木，然后把一块原木存进家里的箱子']] as const
            : [['follow', '过来跟着我'], ['logs', '给我三个原木'], ['chest', '把一块原木存进箱子'], ['farm', '准备一格农田']] as const;
          for (const [name, text] of conversations) {
            if (focused && !errands && !realChat && name !== 'chest') continue;
            await safely('4 request ' + name, async () => {
              if (!realChat) await owner!.sendChat('取消 Minecraft 任务');
              const herPosition = (await readState()).companion.observation!.position!;
              await owner!.approachHer([herPosition.x, herPosition.y, herPosition.z], name === 'follow' ? 12 : 2);
              let chestAt: readonly [number, number, number] | undefined;
              if (name === 'chest') {
                const current = await readState();
                const memory = JSON.parse(await readFile(join(profile, 'minecraft-dedicated/life', current.world.status!.worldId + '.json'), 'utf8'));
                const position = current.companion.observation!.position!;
                if (realChat) expect(existingChest).toBeTruthy();
                chestAt = existingChest ?? memory.home.chest ?? await owner!.placeOwnerChestNearHer([position.x, position.y, position.z]);
                if (!chestAt) throw Error('No actual chest position is available for the storage request.');
                model.setChest({ x: chestAt[0], y: chestAt[1], z: chestAt[2] });
              }
              const wheat = () => owner!.bot.findBlocks({ matching: owner!.bot.registry.blocksByName.wheat!.id, maxDistance: 64, count: 256 });
              const previousWheat = new Set<string>();
              if (name === 'farm') {
                const bot = owner!.bot;
                if (errands) {
                  // Add only the water. The body must locate soil, till it and plant her own seeds.
                  const soil = bot.findBlocks({ matching: [bot.registry.blocksByName.dirt!.id, bot.registry.blocksByName.grass_block!.id],
                    maxDistance: 18, count: 800 });
                  const open = (pos: typeof soil[number]) => bot.blockAt(pos.offset(0, 1, 0))?.name === 'air'
                    && bot.blockAt(pos.offset(0, 2, 0))?.name === 'air';
                  const water = soil.find(pos => open(pos) && pos.distanceTo(bot.entity.position) > 2 &&
                    (!existingChest || Math.hypot(pos.x - existingChest[0], pos.z - existingChest[2]) > 7)
                    && [[1,0],[-1,0],[0,1],[0,-1]].every(([dx,dz]) => {
                      const near = pos.offset(dx!, 0, dz!);
                      return open(near) && ['dirt', 'grass_block'].includes(bot.blockAt(near)?.name ?? '');
                    }) && bot.blockAt(pos.offset(0, -1, 0))?.boundingBox === 'block');
                  if (!water) throw Error('No safe natural irrigation site in this isolated save.');
                  await owner!.sendChat(`/setblock ${water.x} ${water.y} ${water.z} water`);
                  await wait(async () => bot.blockAt(water)?.name === 'water', 5000, 'irrigation appeared');
                  model.setFarm({ x: water.x, y: water.y + 1, z: water.z });
                  await writeFile(join(run, 'irrigation.json'), JSON.stringify(water));
                }
                for (const pos of wheat()) previousWheat.add(pos.toString());
              }
              const ownerLogs = () => owner!.bot.inventory.items().filter(i => i.name.endsWith('_log')).reduce((sum, i) => sum + i.count, 0);
              const logsBefore = ownerLogs();
              const beforeRequest = await readState();
              const initialHer = Object.values(owner!.bot.entities).find(e => e.username === beforeRequest.dedicated.botName);
              const distanceBefore = initialHer ? owner!.bot.entity.position.distanceTo(initialHer.position) : null;
              const previousTask = (await readState()).companion.task?.taskId;
              const count = model.requests.length;
              await owner!.snapshot('before-' + name);
              await owner!.sendChat(text);
              // An owner-only turn that ended without a card cannot start a job later.
              let sawInteraction = false;
              const until = Date.now() + (realChat ? 180_000 : 90_000);
              let approved = false;
              while (Date.now() < until) {
                const sessions = await page!.evaluate(() => window.deskpet.chat.listSessions());
                const session = sessions.find(s => s.title === 'Minecraft');
                if (session) {
                  const interaction = await page!.evaluate(id => window.deskpet.chat.getInteraction(id), session.id);
                  if (realChat && !approved && sawInteraction && !interaction && model.requests.length > count)
                    throw Error('The model finished without an approvable task for ' + name);
                  if (interaction) sawInteraction = true;
                  if (interaction?.approval) {
                    if (realChat) {
                      expect(interaction.approval.toolId).toBe('minecraft.start');
                      expect(approved).toBe(false);
                      const proposed = JSON.parse(interaction.approval.inputPreview);
                      await writeFile(join(run, 'proposed-' + name + '.json'), JSON.stringify(proposed, null, 2));
                      const give = (count: number) => ({ name: 'giveOwner', parameters: { key: 'log', count } });
                      expect(proposed).toEqual(name === 'collect' ? { name: 'gatherLogs', parameters: { count: 5 } }
                        : name === 'logs' ? give(3) : { name: 'sequence', parameters: { tasks: [
                          give(1), { name: 'gatherMaterials', parameters: { chest: 'home', requirements: [{ key: 'log', count: 1 }] } },
                        ] } });
                    }
                    // Open the actual conversation and approve through its visible card.
                    const row = page!.locator(`[data-session-id="${session.id}"] .session-item`);
                    const allow = page!.getByRole('button', { name: /^(仅允许这一次|Allow once)$/u });
                    if (!(await allow.isVisible())) {
                      if (await row.isVisible() && await row.isEnabled()) await row.click();
                      else await page!.locator('nav').getByRole('button', { name: '聊天', exact: true }).click();
                    }
                    if (await allow.isVisible()) { await allow.click(); approved = true; }
                  }
                }
                const state = await readState();
                if (state.companion.task && state.companion.task.taskId !== previousTask) {
                  await writeFile(join(run, 'request-' + name + '.json'), JSON.stringify(state, null, 2));
                  if (state.companion.task.status !== 'running' && (!realChat || (session &&
                    !await page!.evaluate(id => window.deskpet.chat.getInteraction(id), session.id)))) break;
                }
                await delay(1500);
              }
              const state = await saveState('request-' + name + '-end');
              await owner!.snapshot('after-' + name); await capture('request-' + name);
              const physical: Record<string, unknown> = { ownerLogsBefore: logsBefore, ownerLogsAfter: ownerLogs(), distanceBefore };
              if (name === 'follow') {
                const her = Object.values(owner!.bot.entities).find(e => e.username === state.dedicated.botName);
                physical.distance = her ? owner!.bot.entity.position.distanceTo(her.position) : null;
              }
              if (realChat) {
                expect(approved).toBe(true);
                expect(model.requests.length).toBe(count + 1);
                if (name === 'collect') {
                  const held = Object.entries(state.companion.observation?.inventory ?? {}).reduce((n, [id, amount]) =>
                    n + (id.endsWith('_log') ? amount : 0), 0);
                  expect(held).toBeGreaterThanOrEqual(5);
                  expect(ownerLogs()).toBe(logsBefore);
                  physical.held = held;
                }
                if (name === 'chest') {
                  expect(ownerLogs() - logsBefore).toBe(1);
                  expect(state.companion.task?.progress).toMatchObject({ total: 2, completed: 2 });
                }
              }
              if (name === 'chest' && chestAt) {
                // Flush the actual world and read its chest block entity; the owner need not
                // stand close enough to open a distant home chest to establish storage.
                await owner!.close(); owner = undefined;
                await page!.evaluate(() => window.deskpet.minecraftDedicated!.stop());
                const saved = await readSavedHerLifeChest(profile, state.dedicated.worldPath, chestAt);
                physical.chestItems = saved.items;
                physical.savedChestBefore = savedChestBefore?.items ?? null;
                await writeFile(join(run, 'chest-after.json'), JSON.stringify(saved, null, 2));
                await page!.evaluate(() => window.deskpet.minecraftDedicated!.start());
                await wait(async () => (await readState()).world.status?.herOnline === true, 120_000, 'resume after saved chest verification');
                owner = await connectHerLifeOwner({ port: state.dedicated.port, evidencePath: join(run, 'owner.jsonl') });
              }
              if (name === 'farm') {
                physical.farmland = owner!.bot.findBlocks({ matching: owner!.bot.registry.blocksByName.farmland!.id, maxDistance: 64, count: 30 }).map(p => [p.x, p.y, p.z]);
                physical.wheat = wheat().filter(p => !previousWheat.has(p.toString()) &&
                  owner!.bot.blockAt(p.offset(0, -1, 0))?.name === 'farmland').map(p => [p.x, p.y, p.z]);
              }
              await writeFile(join(run, 'physical-' + name + '.json'), JSON.stringify(physical, null, 2));
              expect(state.companion.task?.taskId).not.toBe(previousTask);
              expect(state.companion.task?.status).toBe('completed');
              if (name === 'follow') { expect(distanceBefore).toBeGreaterThanOrEqual(8); expect(physical.distance).toBeLessThan(5); }
              if (name === 'logs') expect(ownerLogs() - logsBefore, 'requested logs actually reach the owner').toBe(3);
              if (name === 'chest') {
                const countLogs = (items: Array<{ id: string; count: number }>) => items.filter(i => i.id.endsWith('_log')).reduce((sum, i) => sum + i.count, 0);
                expect(countLogs(physical.chestItems as Array<{ id: string; count: number }>)).toBe(countLogs(savedChestBefore?.items ?? []) + 1);
              }
              if (name === 'farm') expect((physical.wheat as unknown[]).length, 'new wheat on actual farmland').toBe(1);
              return { approved, task: state.companion.task, requests: model.requests.length - count, physical };
            });
          }
          await owner.close(); owner = undefined;
        }
        if (focused) await add('5 prior persistence check', 'pass', { note: 'Previously observed in the source isolated profile; this focused continuation does not repeat persistence acceptance.' });
        else await safely('5 pause resume and same-profile relaunch', async () => {
          await worldPage();
          const before = await saveState('before-pause');
          await page!.getByRole('switch', { name: '暂停她的世界', exact: true }).click();
          await wait(async () => !(await readState()).world.running, 60_000, 'paused world');
          await capture('paused');
          expect(listeners(before.dedicated.port)).toBe('');
          const saved = await readHerLifePersistence(profile, before.dedicated.worldPath, before.dedicated.botName);
          await writeFile(join(run, 'persistence-before.json'), JSON.stringify(saved, null, 2));
          await page!.getByRole('switch', { name: '暂停她的世界', exact: true }).click();
          await wait(async () => (await readState()).world.status?.herOnline === true, 120_000, 'resumed body');
          await capture('resumed');
          const memoryPath = join(profile, 'minecraft-dedicated/life', before.world.status!.worldId + '.json');
          const memory = JSON.parse(await readFile(memoryPath, 'utf8'));
          const previousNetwork = await app!.evaluate(() => (globalThis as unknown as { herLifeNetwork: unknown[] }).herLifeNetwork);
          await writeFile(join(run, 'before-relaunch-network.json'), JSON.stringify(previousNetwork ?? [], null, 2));
          await app!.close(); app = undefined;
          await launch();
          await wait(async () => (await readState()).world.status?.herOnline === true, 150_000, 'relaunch same world');
          const after = await saveState('after-relaunch');
          const restored = JSON.parse(await readFile(memoryPath, 'utf8'));
          expect(after.world.status!.worldId).toBe(before.world.status!.worldId);
          for (const key of ['trees', 'meals', 'nights', 'deaths', 'built', 'harvests']) expect(restored.stats[key]).toBeGreaterThanOrEqual(memory.stats[key]);
          if (memory.home.origin) expect(restored.home.origin).toEqual(memory.home.origin);
          if (memory.home.bed) expect(restored.home.bed).toEqual(memory.home.bed);
          await worldPage(); await capture('relaunch-world');
          await page!.getByRole('switch', { name: '暂停她的世界', exact: true }).click();
          await wait(async () => !(await readState()).world.running, 60_000, 'pause restored player for disk comparison');
          const reloaded = await readHerLifePersistence(profile, after.dedicated.worldPath, after.dedicated.botName);
          await writeFile(join(run, 'persistence-after.json'), JSON.stringify(reloaded, null, 2));
          expect(reloaded.player.bed).toEqual(saved.player.bed);
          // The brain runs between pauses: food, logs and crafting materials may change legitimately.
          // Preserve full snapshots and require continuity of already-owned durable items.
          const durable = saved.player.inventory?.filter(i => /:(?:.*_(?:sword|pickaxe|axe|shovel|hoe)|diamond|emerald|spyglass)$/u.test(i.id)) ?? [];
          for (const item of durable) expect(reloaded.player.inventory?.some(i => i.id === item.id)).toBe(true);
          await page!.getByRole('switch', { name: '暂停她的世界', exact: true }).click();
          await wait(async () => (await readState()).world.status?.herOnline === true, 120_000, 'resume after persistence comparison');
          return { worldId: after.world.status!.worldId, memory, restored, beforeInventory: saved.player.inventory, afterInventory: reloaded.player.inventory };
        });
        if (focus === 'chest' || errands || realChat) log('Owner requests only.');
        else await safely('6 wand plans', async () => {
          await settingsPage();
          const approval = page!.getByRole('switch', { name: '允许游戏内确认施工', exact: true });
          if (!(await approval.isChecked())) await approval.click();
          const state = await readState();
          owner = await connectHerLifeOwner({ port: state.dedicated.port, evidencePath: join(run, 'wand-owner.jsonl') });
          const position = state.companion.observation!.position!;
          const memory = JSON.parse(await readFile(join(profile, 'minecraft-dedicated/life', state.world.status!.worldId + '.json'), 'utf8'));
          try {
            await owner.prepareWandPlan({ herPosition: [position.x, position.y, position.z], homePosition: memory.home.origin ?? memory.home.bed ?? memory.home.chest ?? null });
          } catch (error) {
            await add('6 wand fixture preparation', 'blocked', String(error));
            return { fixtureBlocked: true, note: 'No approval result was inferred from a failed fixture preparation.' };
          }
          if (finishHouse) await owner.sendChat(autonomous ? '/tick rate 80' : '/tick rate 40');
          await owner.approveWandPlan();
          // The corner the owner clicked can itself need filling. Watch without occupying that cell.
          if (owner.bot.currentWindow) owner.bot.closeWindow(owner.bot.currentWindow);
          await owner.sendChat('/deskpet watch');
          await wait(async () => owner!.bot.game.gameMode === 'spectator', 10_000, 'owner watches without blocking construction');
          await worldPage();
          let finalPlan = (await readState()).dedicated.plan;
          await wait(async () => {
            const next = await readState();
            finalPlan = next.dedicated.plan;
            await appendFile(join(run, 'wand-progress.jsonl'), JSON.stringify({ at: new Date().toISOString(),
              plan: finalPlan, activity: next.world.activity, body: next.companion.observation }) + '\n');
            return !!finalPlan && (finalPlan.status === 'completed' || !!finalPlan.blocked ||
              finalPlan.status === 'failed' || finalPlan.status === 'cancelled');
          }, 180_000, 'plan completion or a concrete reason it cannot continue');
          const debugPath = join((await readState()).dedicated.worldPath, 'deskpet-debug/plans.json');
          if (finishHouse) {
            expect(finalPlan!.waiting, 'must encounter a genuine shortage before restocking').toBe('materials');
            const initial = finalPlan!;
            await capture('shortage');
            await owner.sendChat('/deskpet debug plans');
            await wait(async () => {
              const value = JSON.parse(await readFile(debugPath, 'utf8').catch(() => '{"plans":[]}'));
              return value.plans.some((p: { id: string }) => p.id === initial.planId);
            }, 10_000, 'shortage plan export');
            const exported = JSON.parse(await readFile(debugPath, 'utf8'));
            const required = exported.plans.find((p: { id: string }) => p.id === initial.planId).plan.materials.required;
            expect(existingChest).toBeTruthy();
            const slots = new Set(savedChestBefore!.items.map(item => item.slot));
            let slot = 26;
            await writeFile(join(run, 'supplies.json'), JSON.stringify({ initial, chest: existingChest, required, autoGather: autonomous }, null, 2));
            if (!autonomous) for (const [item, count] of Object.entries<number>(required)) {
              while (slots.has(slot)) slot--;
              expect(slot).toBeGreaterThanOrEqual(0);
              expect(item).toMatch(/^minecraft:[a-z_]+$/u);
              expect(count).toBeGreaterThan(0);
              expect(count).toBeLessThanOrEqual(64);
              await owner.sendChat(`/item replace block ${existingChest!.join(' ')} container.${slot--} with ${item} ${count}`);
              await delay(200);
            }
            await wait(async () => {
              const next = await readState();
              finalPlan = next.dedicated.plan;
              await appendFile(join(run, 'wand-progress.jsonl'), JSON.stringify({ at: new Date().toISOString(),
                plan: finalPlan, activity: next.world.activity, body: next.companion.observation }) + '\n');
              if (!finalPlan) return false;
              expect(finalPlan.planId).toBe(initial.planId);
              return ['completed', 'failed', 'cancelled', 'paused'].includes(finalPlan.status) ||
                (!!finalPlan.blocked && finalPlan.waiting !== 'materials' && finalPlan.waiting !== 'danger' && finalPlan.waiting !== 'night');
            }, autonomous ? 840_000 : 300_000, 'same approved plan finishes after acquiring materials');
            await owner.sendChat('/tick rate 20');
            expect(finalPlan!.status, JSON.stringify(finalPlan)).toBe('completed');
            for (const key of ['violations', 'misplacements', 'siteChanges', 'lateAttempts'] as const) expect(finalPlan![key]).toBe(0);
          }
          await owner.snapshot('wand-result');
          await expect(page!.getByRole('progressbar', { name: '施工进度' })).toHaveAttribute('value',
            String(finalPlan!.completed), { timeout: 15_000 });
          if (finalPlan!.blocked?.detail) await expect(page!.locator('.minecraft-world .dedicated-plan')
            .getByText(finalPlan!.blocked.detail, { exact: true })).toBeVisible({ timeout: 15_000 });
          await capture('wand-app-status');
          await saveState('wand-app-status');
          expect(finalPlan, 'the mod must supply the console plan').toBeTruthy();
          expect(finalPlan!.total).toBeGreaterThan(0);
          expect(finalPlan!.status).not.toBe('failed');
          expect(finalPlan!.status).not.toBe('cancelled');
          await owner.sendChat('/deskpet debug plans');
          await wait(async () => {
            const value = JSON.parse(await readFile(debugPath, 'utf8').catch(() => '{"plans":[]}'));
            return value.plans.some((p: { id: string; completed: number }) => p.id === finalPlan!.planId && p.completed === finalPlan!.completed);
          }, 10_000, 'authoritative server plan export');
          const exported = JSON.parse(await readFile(debugPath, 'utf8'));
          await writeFile(join(run, 'wand-server-plans.json'), JSON.stringify(exported, null, 2));
          const serverPlan = exported.plans.find((p: { id: string }) => p.id === finalPlan!.planId);
          expect(serverPlan.status).toBe(finalPlan!.status);
          const physical = await owner.inspectPlanTargets(serverPlan.plan.ops);
          await writeFile(join(run, 'wand-physical-targets.json'), JSON.stringify(physical, null, 2));
          const consumed = { ...serverPlan.consumed } as Record<string, number>;
          const appliedOps = serverPlan.plan.ops.filter((op: { pos: { x: number; y: number; z: number } }) => {
            const { x, y, z } = op.pos;
            const key = BigInt.asIntN(64, ((BigInt(x) & 0x3ffffffn) << 38n)
              | ((BigInt(z) & 0x3ffffffn) << 12n) | (BigInt(y) & 0xfffn)).toString();
            const remaining = consumed[key] ?? 0;
            if (remaining <= 0) return false;
            consumed[key] = remaining - 1; return true;
          });
          const appliedPhysical = await owner.inspectPlanTargets(appliedOps);
          await writeFile(join(run, 'wand-physical-applied.json'), JSON.stringify(appliedPhysical, null, 2));
          // Match PlanCompiler.matchesFinalTarget only for foundation soil below ground.
          // Keep raw mismatches in both JSON files so this exception stays auditable.
          const agrees = (block: typeof physical[number]) => block.matches || (block.expected === 'minecraft:dirt'
            && block.at[1] < serverPlan.plan.groundY && block.actual === 'minecraft:grass_block');
          expect(appliedPhysical.every(agrees), 'applied steps agree with actual client-world blocks').toBe(true);
          if (finalPlan!.status === 'completed') {
            expect(finalPlan!.completed).toBe(finalPlan!.total);
            expect(physical.length).toBeGreaterThan(0);
            expect(appliedOps).toHaveLength(serverPlan.plan.ops.length);
            expect(physical.every(agrees), 'every final target is present in the game client world').toBe(true);
          }
          else {
            expect(finalPlan!.waiting, 'the accepted alternative is a concrete missing-material result').toBe('materials');
            const reason = finalPlan!.blocked?.detail ?? finalPlan!.blocked?.reason ?? finalPlan!.waiting ?? '';
            expect(reason, 'the owner sees a plain explanation').toMatch(/[\u3400-\u9fff]/u);
            expect(reason).not.toMatch(/频道|协议|grant|provider|\bJob\b|回执|投递|去重证据/u);
          }
          return { plan: finalPlan, events: owner.events.filter(e => /wand|windowOpen|message|actionBar/u.test(e.event)) };
        });
      } else {
        for (const step of ['2 natural life at normal speed', '3 console/map/diary', '4 owner chat/tasks', '5 pause/resume/relaunch', '6 wand plans']) await add(step, 'blocked', 'Mod body never became ready.');
      }
    }
  } catch (e) {
    await add('test infrastructure', 'fail', String(e));
    await capture('infrastructure-failure').catch(() => undefined);
  } finally {
    await owner?.close().catch(() => undefined);
    if (app) {
      const network = await app.evaluate(() => (globalThis as unknown as { herLifeNetwork: unknown[] }).herLifeNetwork).catch(() => []);
      await writeFile(join(run, 'network.json'), JSON.stringify(network ?? [], null, 2));
      // Stop only the dedicated server owned by this isolated app, then close that app.
      await page?.evaluate(() => window.deskpet.minecraftDedicated!.stop()).catch(() => undefined);
      await app.close().catch(() => undefined);
    }
    await model.close();
    await add('7 model request total', model.requests.some(r => r.kind === 'event' || r.kind === 'summary') ? 'fail' : 'pass', { count: model.requests.length, kinds: model.requests.map(r => r.kind),
      background: model.requests.filter(r => r.kind === 'event' || r.kind === 'summary').length });
    const cleanup = { gamePort: listeners(25565), mapPort: listeners(38271), completedAt: new Date().toISOString() };
    await writeFile(join(run, 'cleanup.json'), JSON.stringify(cleanup, null, 2));
    await add('cleanup', cleanup.gamePort || cleanup.mapPort ? 'fail' : 'pass', cleanup);
    if (hutsBefore && !cleanup.gamePort) await safely('8 existing huts', async () => {
      const after = await readSavedHuts(profile, join(profile, 'minecraft-dedicated/server/world'));
      const changed = Object.entries(hutsBefore!).filter(([at, was]) => after[at] !== was
        && !(was === 'minecraft:dirt' && after[at] === 'minecraft:grass_block'));
      await writeFile(join(run, 'existing-huts.json'), JSON.stringify({ before: hutsBefore, after, changed }, null, 2));
      expect(changed, 'protect the existing hut, including its floor, walls and doorstep').toEqual([]);
      return { checked: Object.keys(hutsBefore!).length, changed: changed.length };
    });
    await testInfo.attach('scenario', { path: join(run, 'scenario.json'), contentType: 'application/json' });
  }
  if (realChat) for (const task of ['collect', 'logs', 'chest']) {
    expect(rows.some(row => row.step === '4 request ' + task && row.status === 'pass'), task).toBe(true);
  }
  if (errands) for (const task of ['logs', 'chest', 'farm']) {
    expect(rows.some(row => row.step === '4 request ' + task && row.status === 'pass'), 'physical result for ' + task).toBe(true);
  }
  if (wandOnly) expect(rows.some(row => row.step === '6 wand plans' && row.status === 'pass'),
    'Focused wand acceptance must exercise approval and its authoritative result.').toBe(true);
  expect(rows.filter(row => row.status === 'fail'), 'See scenario.json for actual product failures and blocked steps.').toEqual([]);
});
