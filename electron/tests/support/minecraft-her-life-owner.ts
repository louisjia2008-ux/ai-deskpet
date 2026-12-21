import { appendFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Bot } from '../../minecraft-companion-runtime/node_modules/mineflayer';
import type * as Mineflayer from '../../minecraft-companion-runtime/node_modules/mineflayer';
import type * as Vector from '../../minecraft-companion-runtime/node_modules/vec3';
import type ItemLoader from '../../minecraft-companion-runtime/node_modules/prismarine-item';

export type OwnerPosition = readonly [number, number, number];
export type OwnerEvidence = { at: string; event: string; data: unknown };
export type WandPreparationOptions = { herPosition?: OwnerPosition; homePosition?: OwnerPosition | null };

export interface HerLifeOwner {
  bot: Bot;
  events: OwnerEvidence[];
  sendChat(text: string): Promise<void>;
  snapshot(label: string): Promise<unknown>;
  openPlanStatus(): Promise<unknown>;
  selectWandCorners(corners: readonly [OwnerPosition, OwnerPosition]): Promise<unknown>;
  approveWandPlan(): Promise<unknown>;
  prepareWandPlan(options?: WandPreparationOptions): Promise<unknown>;
  inspectPlanTargets(ops: Array<{ pos: { x: number; y: number; z: number }; target: string }>): Promise<Array<{ at: OwnerPosition; expected: string; actual: string | null; matches: boolean }>>;
  approachHer(position?: OwnerPosition, distance?: number): Promise<unknown>;
  waitForDaylight(): Promise<unknown>;
  placeOwnerChestNearHer(position: OwnerPosition): Promise<OwnerPosition>;
  close(): Promise<void>;
}

/** Real offline game client. It never reads an account or contacts an auth service. */
export async function connectHerLifeOwner(options: {
  port: number;
  evidencePath: string;
  username?: string;
  herName?: string;
  version?: string;
  spawnTimeoutMs?: number;
}): Promise<HerLifeOwner> {
  const username = options.username ?? 'OwnerTest';
  if (!/^OwnerTest(?:[A-Za-z0-9_]{0,7})$/u.test(username)) throw new Error('Use a synthetic OwnerTest name.');
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error('Invalid isolated server port.');
  const load = createRequire(join(__dirname, '../../minecraft-companion-runtime/package.json'));
  const mineflayer = load('mineflayer') as typeof Mineflayer;
  const { Vec3 } = load('vec3') as typeof Vector;
  const Item = (load('prismarine-item') as typeof ItemLoader)(options.version ?? '1.21.8');
  await mkdir(dirname(options.evidencePath), { recursive: true });
  const events: OwnerEvidence[] = [];
  let writes: Promise<void> = Promise.resolve();
  const record = (event: string, data: unknown): void => {
    const value = { at: new Date().toISOString(), event, data };
    events.push(value);
    writes = writes.then(() => appendFile(options.evidencePath, JSON.stringify(value) + '\n'));
  };
  const bot = mineflayer.createBot({ host: '127.0.0.1', port: options.port, username,
    version: options.version ?? '1.21.8', auth: 'offline', hideErrors: true, logErrors: false });
  let ended = false;
  bot.on('error', error => record('error', { message: error.message }));
  bot.on('kicked', reason => record('kicked', { reason }));
  bot.on('end', reason => { ended = true; record('end', { reason }); });
  bot.on('messagestr', (text, position) => record('message', { text, position }));
  bot.on('actionBar', message => record('actionBar', { text: message.toString() }));
  bot.on('playerJoined', player => record('playerJoined', { username: player.username, uuid: player.uuid }));
  bot.on('playerLeft', player => record('playerLeft', { username: player.username, uuid: player.uuid }));
  bot.on('entitySpawn', entity => {
    if (entity.type === 'player' || entity.name === 'item') record('entitySpawn', {
      id: entity.id, type: entity.type, name: entity.name, username: entity.username,
      at: [entity.position.x, entity.position.y, entity.position.z],
    });
  });
  bot.on('death', () => record('death', {}));
  bot.on('health', () => record('health', { health: bot.health, food: bot.food }));
  const componentText = (value: unknown, depth = 0): string => {
    if (typeof value === 'string') return value;
    if (!value || typeof value !== 'object' || depth > 6) return '';
    if (Array.isArray(value)) return value.map(item => componentText(item, depth + 1)).join('');
    const object = value as Record<string, unknown>;
    if ('value' in object) return componentText(object.value, depth + 1);
    return componentText(object.text, depth + 1) + componentText(object.extra, depth + 1);
  };
  const itemNameText = (item: Bot['inventory']['slots'][number]): string => componentText(item?.customName);
  const itemEvidence = (item: Bot['inventory']['slots'][number]) => item ? {
    slot: item.slot, name: item.name, displayName: item.displayName, count: item.count,
    customName: item.customName, customNameText: itemNameText(item), customLore: item.customLore,
  } : null;
  const windowEvidence = () => bot.currentWindow ? {
    id: bot.currentWindow.id, title: bot.currentWindow.title,
    slots: bot.currentWindow.slots.slice(0, bot.currentWindow.inventoryStart).map(itemEvidence),
  } : null;
  bot.on('windowOpen', () => record('windowOpen', windowEvidence()));
  bot.on('windowClose', () => record('windowClose', {}));
  const waitFor = async (condition: () => boolean, description: string, timeoutMs = 15_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (ended) throw new Error(`Owner disconnected while ${description}.`);
      if (Date.now() >= deadline) throw new Error(`Timed out ${description}.`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  const close = async (): Promise<void> => {
    if (!ended) {
      const disconnected = new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 3_000);
        bot.once('end', () => { clearTimeout(timer); resolve(); });
      });
      bot.quit('Isolated Minecraft life check finished');
      await disconnected;
      if (!ended) bot.end('Isolated Minecraft life check cleanup');
    }
    await writes;
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const clear = (): void => {
        clearTimeout(timer); bot.off('spawn', spawned); bot.off('error', failed); bot.off('end', disconnected);
      };
      const spawned = (): void => { clear(); record('spawn', { username, port: options.port, version: bot.version }); resolve(); };
      const failed = (error: Error): void => { clear(); reject(error); };
      const disconnected = (reason: string): void => failed(new Error(`Owner ended before spawn: ${reason}`));
      const timer = setTimeout(() => failed(new Error('Owner did not spawn in the isolated server.')), options.spawnTimeoutMs ?? 60_000);
      bot.once('spawn', spawned); bot.once('error', failed); bot.once('end', disconnected);
    });
  } catch (error) {
    await close();
    throw error;
  }
  const snapshot = async (label: string): Promise<unknown> => {
    const position = bot.entity?.position;
    const data = {
      label, username, ended, health: bot.health, food: bot.food,
      worldTime: bot.time ? { day: bot.time.day, timeOfDay: bot.time.timeOfDay, time: bot.time.time } : null,
      position: position ? [position.x, position.y, position.z] : null,
      players: Object.values(bot.players).map(player => ({ username: player.username, uuid: player.uuid,
        at: player.entity ? [player.entity.position.x, player.entity.position.y, player.entity.position.z] : null })),
      entities: Object.values(bot.entities).filter(entity => entity.type === 'player').map(entity => ({
        id: entity.id, username: entity.username, name: entity.name,
        at: [entity.position.x, entity.position.y, entity.position.z],
      })),
      inventory: bot.inventory.items().map(itemEvidence), window: windowEvidence(),
    };
    record('snapshot', data);
    await writes;
    return data;
  };
  const sendChat = async (text: string): Promise<void> => {
    if (ended) throw new Error('Owner is disconnected.');
    record('ownerChat', { text });
    bot.chat(text);
    await writes;
  };
  const openPlanStatus = async (): Promise<unknown> => {
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    await sendChat('/deskpet plan');
    await waitFor(() => bot.currentWindow !== null, 'opening the in-game plan status');
    return snapshot('plan-status');
  };
  const selectWandCorners = async (corners: readonly [OwnerPosition, OwnerPosition]): Promise<unknown> => {
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    const wand = bot.inventory.items().find(item => item.name === 'survey_wand' || itemNameText(item).includes('标注法杖'));
    if (!wand) throw new Error('Owner has no 标注法杖 in inventory; supply it through an owner-supported action first.');
    await bot.equip(wand, 'hand');
    for (const point of corners) {
      const at = new Vec3(...point);
      const block = bot.blockAt(at);
      if (!block || block.name === 'air') throw new Error(`Wand corner is not a loaded solid block: ${point.join(',')}`);
      if (bot.entity.position.distanceTo(at) > 5.5) throw new Error(`Wand corner is out of reach: ${point.join(',')}`);
      await bot.activateBlock(block);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    record('wandCorners', { corners });
    // Looking above the horizon makes this the same right-click-in-air action a player uses.
    await bot.look(bot.entity.yaw, Math.PI / 2, true);
    bot.activateItem();
    await waitFor(() => bot.currentWindow !== null, 'opening the wand preview');
    return snapshot('wand-preview');
  };
  const approveWandPlan = async (): Promise<unknown> => {
    if (!bot.currentWindow) throw new Error('Open the wand preview before approving a plan.');
    const approval = bot.currentWindow.slots[45];
    record('wandApprovalButton', itemEvidence(approval ?? null));
    if (approval?.name !== 'emerald_block') throw new Error(`Wand approval is unavailable: ${itemNameText(approval ?? null) || approval?.name || 'empty slot'}`);
    const start = events.length;
    await bot.clickWindow(45, 0, 0);
    await waitFor(() => bot.currentWindow?.slots[4]?.name === 'clock' || events.slice(start).some(event =>
      ['actionBar', 'message'].includes(event.event) && JSON.stringify(event.data).includes('机器人尚未连接计划频道')),
    'showing the plan approval result');
    // The screenshot/evidence must preserve a denial too; a click is not proof of approval.
    return snapshot('wand-after-approval-attempt');
  };
  const creativeIdentity = async (): Promise<void> => {
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    if (bot.game.gameMode !== 'creative') {
      await sendChat('/deskpet god');
      await waitFor(() => bot.game.gameMode === 'creative', 'entering the owner creative identity');
    }
    record('fixtureBoundary', { kind: 'owner-creative', explanation: 'Owner-supported creative identity and vanilla inventory/placement packets in the isolated world.' });
  };
  const creativeItem = async (name: string, count: number, slot: number): Promise<void> => {
    const entry = bot.registry.itemsByName[name];
    if (!entry) throw new Error(`Unknown vanilla fixture item: ${name}`);
    await bot.creative.setInventorySlot(slot, new Item(entry.id, count));
    record('ownerCreativeItem', { name, count, slot });
  };
  const naturalGround = new Set(['grass_block', 'dirt', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mycelium',
    'stone', 'granite', 'diorite', 'andesite', 'deepslate', 'tuff', 'calcite', 'clay', 'snow_block']);
  const ignoredAboveGround = (name: string): boolean => ['air', 'cave_air', 'void_air', 'snow', 'short_grass', 'tall_grass',
    'fern', 'large_fern', 'dandelion', 'poppy', 'azure_bluet', 'oxeye_daisy', 'cornflower', 'allium', 'pink_petals',
    'leaf_litter', 'wildflowers'].includes(name);
  const surface = (x: number, z: number, aroundY: number, allowCanopy = false): { at: OwnerPosition; clear: boolean } | null => {
    for (let y = Math.min(318, aroundY + 24); y >= Math.max(-63, aroundY - 24); y--) {
      const block = bot.blockAt(new Vec3(x, y, z));
      if (!block) return null;
      if (ignoredAboveGround(block.name)) continue;
      if (!naturalGround.has(block.name) && !(allowCanopy && (block.name.endsWith('_leaves') || block.name.endsWith('_log')))) return null;
      return { at: [x, y, z], clear: true };
    }
    return null;
  };
  const flyTo = async (destination: Vector.Vec3): Promise<void> => {
    if (bot.game.gameMode !== 'creative') throw new Error('Owner flight requires the normal creative identity.');
    const initialDistance = bot.entity.position.distanceTo(destination);
    const deadline = Date.now() + Math.min(60_000, 10_000 + initialDistance * 350);
    let bestDistance = initialDistance;
    let lastProgress = Date.now();
    let reached = false;
    bot.clearControlStates();
    bot.creative.startFlying();
    try {
      while (!ended) {
        const vector = destination.minus(bot.entity.position);
        const gap = vector.norm();
        if (gap <= 0.2) { reached = true; break; }
        if (Date.now() >= deadline) throw new Error(`Owner creative movement exceeded its deadline (${Math.round(gap)} blocks remain).`);
        if (gap < bestDistance - 0.15) { bestDistance = gap; lastProgress = Date.now(); }
        if (Date.now() - lastProgress > 5_000) throw new Error(`Owner creative movement is blocked (${Math.round(gap)} blocks remain).`);
        // Same small-step movement as Mineflayer's creative plugin, with normal physics sending
        // the player positions. No direct position packet, teleport command or unbounded event wait.
        bot.physics.gravity = 0;
        bot.entity.velocity = new Vec3(0, 0, 0);
        bot.entity.position.add(vector.scaled(Math.min(0.3, gap) / gap));
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (ended) throw new Error('Owner disconnected during creative movement.');
    } finally {
      bot.entity.velocity = new Vec3(0, 0, 0);
      bot.clearControlStates();
      bot.creative.stopFlying();
      record('ownerCreativeMovement', { destination: [destination.x, destination.y, destination.z], reached,
        actual: [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z] });
    }
  };
  const flyNear = async (at: OwnerPosition): Promise<void> => {
    const current = bot.entity.position.clone();
    const flightY = Math.min(310, Math.max(current.y, at[1] + 3) + 12);
    let destination: Vector.Vec3 | undefined;
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = at[0] + dx!; const z = at[2] + dz!;
      let clear = true;
      for (let y = at[1] + 3; y <= Math.ceil(flightY) + 1; y++) {
        const block = bot.blockAt(new Vec3(x, y, z));
        if (!block || block.boundingBox !== 'empty' || block.name === 'water' || block.name === 'lava') { clear = false; break; }
      }
      if (clear) { destination = new Vec3(x + 0.5, at[1] + 3, z + 0.5); break; }
    }
    if (!destination) throw new Error('Owner fixture has no clear overhead approach and descent; no straight flight through a hut was attempted.');
    record('ownerFixtureFlightRoute', { at, destination: [destination.x, destination.y, destination.z], flightY, clearVerticalDescent: true });
    await flyTo(new Vec3(current.x, flightY, current.z));
    await flyTo(new Vec3(destination.x, flightY, destination.z));
    await flyTo(destination);
  };
  const visibleHer = (): OwnerPosition | null => {
    const player = options.herName ? bot.players[options.herName] : Object.values(bot.players).find(value => value.username !== username);
    const at = player?.entity?.position;
    return at ? [at.x, at.y, at.z] : null;
  };
  const approachHer = async (position?: OwnerPosition, distance = 6): Promise<unknown> => {
    if (!Number.isInteger(distance) || distance < 2 || distance > 16) throw new Error('Owner approach distance must be 2–16 blocks.');
    let target = position ?? visibleHer();
    if (!target) {
      if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
      await sendChat('/deskpet watch');
      await waitFor(() => bot.game.gameMode === 'spectator' && visibleHer() !== null, 'locating her through the owner watch action', 30_000);
      target = visibleHer();
    }
    if (!target) throw new Error('Her player position was unavailable after the owner watch action.');
    await creativeIdentity();
    record('ownerApproachStart', { target, source: position ? 'app-observation' : 'real-player-entity' });
    // Fly above local terrain before moving horizontally. Identity switching restores the old
    // creative position, so watching alone must never be treated as proof that the owner is near her.
    const current = bot.entity.position.clone();
    const flightY = Math.min(310, Math.max(current.y, target[1]) + 24);
    await flyTo(new Vec3(current.x, flightY, current.z));
    await flyTo(new Vec3(target[0] + Math.max(6, distance), flightY, target[2]));
    target = visibleHer() ?? target;
    const targetForLoad = target;
    await waitFor(() => bot.blockAt(new Vec3(Math.floor(targetForLoad[0]) + Math.max(6, distance), Math.floor(flightY), Math.floor(targetForLoad[2]))) !== null,
      'loading exterior landing terrain');
    let landing: Vector.Vec3 | undefined;
    const clearAir = (x: number, y: number, z: number): boolean => {
      const block = bot.blockAt(new Vec3(x, y, z));
      return !!block && block.boundingBox === 'empty' && block.name !== 'water' && block.name !== 'lava';
    };
    landingSearch: for (let radius = Math.max(6, distance); radius <= Math.max(6, distance) + 12; radius += 2) {
      for (const [dx, dz] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius], [radius, radius], [-radius, -radius]]) {
        const x = Math.floor(target[0]) + dx!; const z = Math.floor(target[2]) + dz!;
        for (let groundY = Math.min(Math.floor(flightY) - 3, Math.floor(target[1]) + 12); groundY >= Math.max(-63, Math.floor(target[1]) - 20); groundY--) {
          const ground = bot.blockAt(new Vec3(x, groundY, z));
          if (!ground || !naturalGround.has(ground.name) || ground.boundingBox !== 'block') continue;
          let clear = true;
          for (let y = groundY + 1; y <= Math.ceil(flightY) + 1; y++) {
            if (!clearAir(x, y, z)) { clear = false; break; }
          }
          if (!clear) continue;
          landing = new Vec3(x + 0.5, groundY + 1, z + 0.5);
          break landingSearch;
        }
      }
    }
    if (!landing) throw new Error('No clear exterior natural-ground landing near her; the owner was not flown into a hut or through a roof.');
    record('ownerExteriorLanding', { target, requestedDistance: distance, landing: [landing.x, landing.y, landing.z],
      minimumSearchRadius: Math.max(6, distance), clearVerticalDescent: true });
    await flyTo(new Vec3(landing.x, flightY, landing.z));
    await flyTo(landing);
    record('ownerApproachEnd', { target, at: [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z],
      distance: bot.entity.position.distanceTo(new Vec3(...target)) });
    return snapshot('owner-near-her');
  };
  const waitForDaylight = async (): Promise<unknown> => {
    await waitFor(() => Number.isFinite(bot.time.timeOfDay), 'reading the real world clock');
    const night = (): boolean => bot.time.timeOfDay >= 12_542 && bot.time.timeOfDay < 23_460;
    if (!night()) return snapshot('already-daylight');
    await creativeIdentity();
    const before = { day: bot.time.day, timeOfDay: bot.time.timeOfDay };
    record('ownerWaitForDaylight', { before, method: 'normal owner watch action; spectator does not join the sleeping vote', maximumWaitMs: 60_000 });
    let watching = false;
    try {
      await sendChat('/deskpet watch');
      await waitFor(() => bot.game.gameMode === 'spectator', 'entering the owner watch identity');
      watching = true;
      await waitFor(() => !night(), 'her normal sleep and daylight', 60_000);
      record('ownerDaylightObserved', { before, after: { day: bot.time.day, timeOfDay: bot.time.timeOfDay },
        dayAdvanced: bot.time.day > before.day });
    } finally {
      if (!ended && (watching || bot.game.gameMode === 'spectator')) {
        await sendChat('/deskpet back');
        await waitFor(() => bot.game.gameMode === 'creative', 'returning to the saved owner creative identity');
        record('ownerDaylightIdentityRestored', { mode: bot.game.gameMode });
      }
    }
    return snapshot('daylight-after-owner-watch');
  };
  const standBesidePlacement = async (target: OwnerPosition, allowHover = false): Promise<() => void> => {
    const current = bot.entity.position.clone();
    const flightY = Math.min(310, Math.max(current.y, target[1] + 3) + 12);
    const clearColumn = (x: number, fromY: number, z: number): boolean => {
      for (let y = fromY; y <= Math.ceil(flightY) + 1; y++) {
        const block = bot.blockAt(new Vec3(x, y, z));
        if (!block || block.boundingBox !== 'empty' || block.name === 'water' || block.name === 'lava') return false;
      }
      return true;
    };
    let stand: Vector.Vec3 | undefined;
    let grounded = true;
    const her = visibleHer();
    const offsets = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
    // Stand on her side of the cell: a following body then stops before the owner instead
    // of crossing the future chest cell to get to the owner on its far side.
    if (her) offsets.sort((a, b) => Math.hypot(target[0] + a[0]! - her[0], target[2] + a[1]! - her[2])
      - Math.hypot(target[0] + b[0]! - her[0], target[2] + b[1]! - her[2]));
    searchStand: for (const [dx, dz] of offsets) {
      const x = target[0] + dx!; const z = target[2] + dz!;
      for (let groundY = target[1]; groundY >= target[1] - 3; groundY--) {
        const support = bot.blockAt(new Vec3(x, groundY, z));
        if (support?.boundingBox !== 'block' || !clearColumn(x, groundY + 1, z)) continue;
        stand = new Vec3(x + 0.5, groundY + 1, z + 0.5);
        break searchStand;
      }
    }
    if (!stand && allowHover) {
      // Only a new pillar has no existing adjacent floor. Stay to its side and keep creative
      // flight active throughout that one placement; never wait above the future block.
      for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
        const x = target[0] + dx!; const z = target[2] + dz!;
        if (!clearColumn(x, target[1] + 1, z)) continue;
        stand = new Vec3(x + 0.5, target[1] + 1, z + 0.5);
        grounded = false;
        break;
      }
    }
    if (!stand) throw new Error('No clear adjacent supported owner stand for this block placement.');
    await flyTo(new Vec3(current.x, flightY, current.z));
    await flyTo(new Vec3(stand.x, flightY, stand.z));
    await flyTo(stand);
    if (!grounded) { bot.creative.startFlying(); bot.entity.velocity = new Vec3(0, 0, 0); }
    record('ownerPlacementStand', { target, at: [stand.x, stand.y, stand.z], grounded,
      outsideTargetFootprint: true, suspendedOnlyDuringPlacement: !grounded });
    return () => { if (!grounded) { bot.entity.velocity = new Vec3(0, 0, 0); bot.creative.stopFlying(); } };
  };
  const assertPlacementGeometry = (target: OwnerPosition): void => {
    const at = bot.entity.position;
    const intersects = at.x + 0.3 > target[0] && at.x - 0.3 < target[0] + 1
      && at.z + 0.3 > target[2] && at.z - 0.3 < target[2] + 1
      && at.y + 1.8 > target[1] && at.y < target[1] + 1;
    record('ownerPlacementGeometry', { target, owner: [at.x, at.y, at.z], intersects });
    if (intersects) throw new Error('Owner stands in the future block space; placement was not attempted.');
    const blockers = Object.values(bot.entities).filter(entity => entity.id !== bot.entity.id && ['player', 'mob', 'hostile'].includes(entity.type))
      .filter(entity => {
        const at = entity.position; const halfWidth = (entity.width || 0.6) / 2; const height = entity.height || 1.8;
        return at.x + halfWidth > target[0] && at.x - halfWidth < target[0] + 1
          && at.z + halfWidth > target[2] && at.z - halfWidth < target[2] + 1
          && at.y + height > target[1] && at.y < target[1] + 1;
      }).map(entity => ({ id: entity.id, name: entity.username ?? entity.name, at: [entity.position.x, entity.position.y, entity.position.z] }));
    record('placementEntityGeometry', { target, blockers });
    if (blockers.length) throw new Error('A player or animal stands in the future block space; placement was not attempted.');
  };
  const placeVanilla = async (name: string, ground: OwnerPosition, allowClearing = true): Promise<OwnerPosition> => {
    const target = new Vec3(ground[0], ground[1] + 1, ground[2]);
    const cell: OwnerPosition = [target.x, target.y, target.z];
    const release = await standBesidePlacement(cell);
    try {
      const old = bot.blockAt(target);
      if (old && old.name !== 'air' && old.name !== 'cave_air') {
        if (!allowClearing) throw new Error(`Owner temporary ${name} placement would clear ${old.name}.`);
        await bot.dig(old, true);
      }
      await creativeItem(name, 1, 44);
      await bot.equip(bot.inventory.slots[44]!, 'hand');
      const reference = bot.blockAt(new Vec3(...ground));
      if (!reference) throw new Error('Creative placement ground is not loaded.');
      assertPlacementGeometry(cell);
      await bot.placeBlock(reference, new Vec3(0, 1, 0));
      await waitFor(() => bot.blockAt(target)?.name === name, `placing owner fixture ${name}`);
      record('ownerPlacedBlock', { name, at: cell });
      return cell;
    } finally { release(); }
  };
  const nearbyGround = (around: OwnerPosition, minDistance: number): OwnerPosition => {
    for (let radius = minDistance; radius <= minDistance + 10; radius++) {
      for (const [dx, dz] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius]]) {
        const found = surface(Math.floor(around[0]) + dx!, Math.floor(around[2]) + dz!, Math.floor(around[1]));
        if (found) return found.at;
      }
    }
    throw new Error('No loaded natural surface for the owner fixture.');
  };
  const placeOwnerChestNearHer = async (position: OwnerPosition): Promise<OwnerPosition> => {
    await creativeIdentity();
    const at = await placeVanilla('chest', nearbyGround(visibleHer() ?? position, 4));
    await snapshot('owner-chest-placed');
    return at;
  };
  const prepareWandPlan = async (preparation: WandPreparationOptions = {}): Promise<unknown> => {
    await creativeIdentity();
    if (preparation.herPosition) await approachHer(preparation.herPosition, 8);
    const start = bot.entity.position.clone();
    const tableExclusions = [preparation.herPosition ?? visibleHer(), preparation.homePosition].filter((point): point is OwnerPosition => !!point);
    let tableSupport: OwnerPosition | undefined;
    tableSearch: for (let radius = 3; radius <= 16; radius++) {
      for (const [dx, dz] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius], [radius, radius], [-radius, -radius]]) {
        const x = Math.floor(start.x) + dx!; const z = Math.floor(start.z) + dz!;
        if (tableExclusions.some(point => Math.hypot(point[0] - x, point[2] - z) < 3)) continue;
        const found = surface(x, z, Math.floor(start.y), true);
        if (!found) continue;
        const above = bot.blockAt(new Vec3(x, found.at[1] + 1, z));
        if (above?.name !== 'air' && above?.name !== 'cave_air') continue;
        tableSupport = found.at;
        break tableSearch;
      }
    }
    if (!tableSupport) throw new Error('No safe loaded natural ground or canopy support for the temporary owner crafting table.');
    record('ownerCraftingSupport', { at: tableSupport, support: bot.blockAt(new Vec3(...tableSupport))?.name,
      exclusions: tableExclusions, minimumHorizontalDistance: 3, existingBlocksBroken: 0 });
    const tableAt = await placeVanilla('crafting_table', tableSupport, false);
    // The server crafts the real custom item; no custom item id/components are forged by the client.
    for (const [index, name] of ['amethyst_shard', 'diamond', 'stick', 'stick'].entries()) await creativeItem(name, 1, 36 + index);
    const table = bot.blockAt(new Vec3(...tableAt));
    if (!table) throw new Error('The owner crafting table is no longer loaded.');
    await bot.openBlock(table);
    await waitFor(() => bot.currentWindow !== null, 'opening the owner crafting table');
    const crafting = bot.currentWindow!;
    if (crafting.type !== 'minecraft:crafting') throw new Error(`Expected the ordinary 3x3 crafting table, got ${crafting.type}.`);
    for (const [name, gridSlot] of [['amethyst_shard', 2], ['diamond', 3], ['stick', 5], ['stick', 7]] as const) {
      const source = crafting.slots.findIndex((item, index) => index >= crafting.inventoryStart && item?.name === name);
      if (source < 0) throw new Error(`Owner crafting ingredient missing: ${name}`);
      await bot.clickWindow(source, 0, 0);
      await bot.clickWindow(gridSlot, 0, 0);
    }
    await waitFor(() => !!crafting.slots[0], 'receiving the server-crafted survey wand');
    record('wandCraftingResult', itemEvidence(crafting.slots[0] ?? null));
    await bot.clickWindow(0, 0, 1);
    bot.closeWindow(crafting);
    await waitFor(() => bot.inventory.items().some(item => itemNameText(item).includes('标注法杖') || item.name === 'survey_wand'), 'receiving the real wand in owner inventory');
    await snapshot('owner-wand-crafted');
    // A starter house occupies 7x7 blocks; its required selection includes a one-block perimeter.
    // Pick a naturally clear 9x9 patch. A server compilation still decides whether it is safe.
    let corners: readonly [OwnerPosition, OwnerPosition] | undefined;
    const baseX = Math.floor(start.x); const baseZ = Math.floor(start.z); const baseY = Math.floor(start.y);
    search: for (let radius = 12; radius <= 36; radius += 6) {
      for (const [dx, dz] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius], [radius, radius], [-radius, -radius]]) {
        const x = baseX + dx!; const z = baseZ + dz!;
        const samples: OwnerPosition[] = [];
        for (let xx = x; xx < x + 9; xx++) for (let zz = z; zz < z + 9; zz++) {
          const found = surface(xx, zz, baseY);
          if (found) samples.push(found.at);
        }
        if (samples.length !== 81) continue;
        const heights = samples.map(at => at[1]);
        if (Math.max(...heights) - Math.min(...heights) > 3) continue;
        const first = samples.find(at => at[0] === x && at[2] === z)!;
        const second = samples.find(at => at[0] === x + 8 && at[2] === z + 8)!;
        corners = [first, second];
        break search;
      }
    }
    let terrain = 'natural-clear-patch';
    if (!corners) {
      // A small high platform lets a forest seed exercise the real compiler and confirmation
      // path. Every block is placed by the owner's ordinary creative client, never a debug command.
      // Require the app's known home coordinate (or explicit null for no home) before changing terrain.
      const herPosition = preparation.herPosition ?? visibleHer();
      if (!herPosition || preparation.homePosition === undefined) throw new Error('Forest fallback needs the current body position and known home position (null if no home) to protect their regions.');
      const exclusions: OwnerPosition[] = [[start.x, start.y, start.z], herPosition];
      if (preparation.homePosition) exclusions.push(preparation.homePosition);
      const distanceFromPad = (point: OwnerPosition, x: number, z: number): number => Math.hypot(
        point[0] - Math.max(x, Math.min(x + 8, point[0])), point[2] - Math.max(z, Math.min(z + 8, point[2])));
      let site: { x: number; z: number; support: OwnerPosition; top: number } | undefined;
      fallback: for (const [dx, dz] of [[40, 0], [-48, 0], [0, 40], [0, -48], [40, 40], [-48, -48]]) {
        const x = baseX + dx!; const z = baseZ + dz!;
        if (exclusions.some(point => distanceFromPad(point, x, z) < 20)) continue;
        let highest = -64;
        let support: OwnerPosition | undefined;
        let valid = true;
        for (let xx = x; xx < x + 9 && valid; xx++) for (let zz = z; zz < z + 9; zz++) {
          let top: number | undefined;
          for (let yy = 310; yy >= -63; yy--) {
            const block = bot.blockAt(new Vec3(xx, yy, zz));
            if (!block) { valid = false; break; }
            if (block.boundingBox === 'block') {
              // Avoid homes, containers and any built structure even in this distant test patch.
              if (!(naturalGround.has(block.name) || block.name.endsWith('_leaves') || block.name.endsWith('_log'))) valid = false;
              top = yy;
              break;
            }
            if (!ignoredAboveGround(block.name)) { valid = false; break; }
          }
          if (!valid || top === undefined) { valid = false; break; }
          highest = Math.max(highest, top);
          if (xx === x && zz === z) support = [xx, top, zz];
        }
        if (valid && support && highest + 5 < 300) { site = { x, z, support, top: highest + 5 }; break fallback; }
      }
      if (!site) throw new Error('No loaded safe fallback site outside the body and home exclusion regions.');
      record('ownerTerrainPreparation', { method: 'ordinary-creative-block-placement', dimensions: [9, 1, 9],
        x: site.x, z: site.z, y: site.top, exclusions, minimumHorizontalDistance: 20,
        existingBlocksBroken: 0, explanation: 'Dirt platform above all existing terrain; solid block directly under each planned foundation cell.' });
      await creativeItem('dirt', 64, 44);
      await bot.equip(bot.inventory.slots[44]!, 'hand');
      const placeDirt = async (referenceAt: OwnerPosition, face: OwnerPosition): Promise<OwnerPosition> => {
        const target: OwnerPosition = [referenceAt[0] + face[0], referenceAt[1] + face[1], referenceAt[2] + face[2]];
        const release = await standBesidePlacement(target, true);
        try {
          const existing = bot.blockAt(new Vec3(...target));
          if (!existing || !ignoredAboveGround(existing.name)) throw new Error(`Fallback placement would touch an existing block at ${target.join(',')}.`);
          const reference = bot.blockAt(new Vec3(...referenceAt));
          if (!reference) throw new Error('Fallback placement reference became unloaded.');
          assertPlacementGeometry(target);
          await bot.placeBlock(reference, new Vec3(...face));
          await waitFor(() => bot.blockAt(new Vec3(...target))?.name === 'dirt', 'placing an owner platform block');
          record('ownerPlacedBlock', { name: 'dirt', at: target, purpose: 'wand-platform' });
          return target;
        } finally { release(); }
      };
      let pillar = site.support;
      while (pillar[1] < site.top) pillar = await placeDirt(pillar, [0, 1, 0]);
      for (let z = site.z; z < site.z + 9; z++) for (let x = site.x; x < site.x + 9; x++) {
        if (x === site.x && z === site.z) continue;
        const reference: OwnerPosition = x > site.x ? [x - 1, site.top, z] : [x, site.top, z - 1];
        await placeDirt(reference, x > site.x ? [1, 0, 0] : [0, 0, 1]);
      }
      corners = [[site.x, site.top, site.z], [site.x + 8, site.top, site.z + 8]];
      terrain = 'owner-creative-dirt-platform';
      await snapshot('owner-wand-platform-prepared');
    }
    const wand = bot.inventory.items().find(item => itemNameText(item).includes('标注法杖') || item.name === 'survey_wand')!;
    await bot.equip(wand, 'hand');
    for (const point of corners) {
      await flyNear(point);
      const block = bot.blockAt(new Vec3(...point));
      if (!block) throw new Error('Wand corner became unloaded.');
      await bot.activateBlock(block);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    record('wandCorners', { corners, acquisition: 'server-shaped-recipe', terrain });
    await bot.look(bot.entity.yaw, Math.PI / 2, true);
    bot.activateItem();
    await waitFor(() => bot.currentWindow !== null, 'opening the crafted wand preview');
    return snapshot('prepared-wand-plan');
  };
  await snapshot('joined');
  const inspectPlanTargets: HerLifeOwner['inspectPlanTargets'] = async ops => {
    const final = new Map<string, typeof ops[number]>();
    for (const op of ops) final.set([op.pos.x, op.pos.y, op.pos.z].join(','), op);
    const result = [...final.values()].map(op => {
      const at: OwnerPosition = [op.pos.x, op.pos.y, op.pos.z];
      const block = bot.blockAt(new Vec3(...at));
      const name = op.target.split('[')[0]!;
      const properties = op.target.match(/\[(.*)\]/u)?.[1]?.split(',').map(pair => pair.split('=')) ?? [];
      const actual = block ? 'minecraft:' + block.name : null;
      const matches = actual === name && properties.every(([key, value]) => String(block?.getProperties()[key!]) === value);
      return { at, expected: op.target, actual, matches };
    });
    record('planPhysicalTargets', result);
    return result;
  };
  return { bot, events, sendChat, snapshot, openPlanStatus, selectWandCorners, approveWandPlan, prepareWandPlan, inspectPlanTargets, approachHer, waitForDaylight, placeOwnerChestNearHer, close };
}
