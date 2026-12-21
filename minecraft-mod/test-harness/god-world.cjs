'use strict';

// Uses fabricated offline players and a dedicated loopback world only. Never targets a daily server.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { runtimeRequire, serverDir, serverSettings, createRcon, newBot, ready, closeBot, until, stabilize } = require('./common.cjs');
const nbt = runtimeRequire('prismarine-nbt');
const output = path.dirname(serverDir);
const names = { owner: 'TestOwner', her: 'TestHer', visitor: 'TestVisitor' };
let child, rcon, owner, her, visitor, buffer = '', serial = 0;
const responses = new Map();
const checks = [];
let logHandle;
function uuid(name) { const b = crypto.createHash('md5').update('OfflinePlayer:' + name).digest(); b[6] = (b[6] & 15) | 48; b[8] = (b[8] & 63) | 128; const h = b.toString('hex'); return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-'); }
function record(check, details = {}) { const row = { at: new Date().toISOString(), check, ...details }; checks.push(row); console.log(JSON.stringify(row)); }
async function start() {
  await fs.copyFile(path.resolve(__dirname, '../build/libs/deskpet-0.1.0.jar'), path.join(serverDir, 'mods/deskpet-0.1.0.jar'));
  child = spawn('/opt/homebrew/opt/openjdk@21/bin/java', ['-Xmx3G', '-Dfabric.gameJarPath=server.jar', '-cp', 'fabric-libraries/*', 'net.fabricmc.loader.impl.launch.knot.KnotServer', 'nogui'], { cwd: serverDir, detached: true, stdio: ['pipe','pipe','pipe'] });
  let started = false;
  const consume = chunk => {
    logHandle.write(chunk); buffer += chunk.toString();
    const lines = buffer.split('\n'); buffer = lines.pop();
    for (const line of lines) {
      if (line.includes('Done (')) started = true;
      const match = line.match(/\[Server thread\/INFO\]: DeskPet world response (\{.*\})$/);
      if (match) { const response = JSON.parse(match[1]); responses.set(response.requestId, response); }
    }
  };
  child.stdout.on('data', consume); child.stderr.on('data', consume);
  await until(() => { if (child.exitCode !== null) throw new Error('Acceptance server exited: ' + child.exitCode); return started; }, 'isolated server startup', 120000);
  rcon = await createRcon(await serverSettings());
}
async function stop(crash = false) {
  for (const client of [owner, her, visitor]) closeBot(client); owner = her = visitor = undefined;
  if (rcon) { rcon.close(); rcon = undefined; }
  if (!child || child.exitCode !== null) return;
  const began=performance.now(); const stopping=child;
  let exitAt;
  stopping.once('exit',(code,signal)=>{exitAt=performance.now();record('server-exit-event',{pid:stopping.pid,milliseconds:Math.round(exitAt-began),code,signal});});
  const diagnostic=setTimeout(()=>{
    let exists;try{process.kill(stopping.pid,0);exists=true;}catch(error){exists=error.code==='ESRCH'?false:'unknown';}
    record('server-stop-wait-diagnostic',{pid:stopping.pid,exists,exitCode:stopping.exitCode,signal:stopping.signalCode});
    if(exists===true && stopping.exitCode===null) {
      const dump=spawn('/opt/homebrew/opt/openjdk@21/bin/jcmd',[String(stopping.pid),'Thread.print'],{stdio:['ignore','pipe','pipe']});
      const dumpFile=path.join(output,'stop-threads-'+stopping.pid+'.txt');
      dump.stdout.on('data',bytes=>fs.appendFile(dumpFile,bytes).catch(()=>{}));dump.stderr.on('data',bytes=>fs.appendFile(dumpFile,bytes).catch(()=>{}));
      dump.on('error',error=>fs.appendFile(dumpFile,String(error)).catch(()=>{}));
    }
  },10000);diagnostic.unref();
  const exited = new Promise(resolve => child.once('close', resolve));
  if (crash) process.kill(-child.pid, 'SIGKILL'); else child.stdin.write('stop\n');
  await Promise.race([exited, delay(60000, null, { ref:false }).then(() => { throw new Error('Server did not stop within the product 60-second limit'); })]);
  clearTimeout(diagnostic);
  record('server-process-exited',{crash,pid:stopping.pid,milliseconds:Math.round(performance.now()-began),exitToCloseMilliseconds:exitAt?Math.round(performance.now()-exitAt):null,exitCode:stopping.exitCode,signal:stopping.signalCode}); child = undefined;
}
async function connect() {
  const settings = await serverSettings(); owner = newBot(settings, names.owner); her = newBot(settings, names.her); visitor = newBot(settings, names.visitor);
  await Promise.all([ready(owner), ready(her), ready(visitor)]);
  await until(async () => (await world('state')).state.ownerOnline, 'owner visible');
}
async function world(action, extra = {}) {
  const requestId = 'test_' + (++serial); const request = { requestId, action, ...extra };
  child.stdin.write('deskpet world ' + Buffer.from(JSON.stringify(request)).toString('base64url') + '\n');
  return until(() => { const result = responses.get(requestId); if (result) responses.delete(requestId); return result; }, 'world response ' + requestId, action==='confirm'?120000:60000);
}
async function command(command) { return rcon.command(command); }
async function snapshot() {
  await command('save-all flush');
  const bytes = await fs.readFile(path.join(serverDir, 'world/playerdata', uuid(names.owner) + '.dat'));
  return nbt.simplify((await nbt.parse(bytes)).parsed);
}
function inventory(state) { return JSON.stringify([state.Inventory, state.equipment, state.EnderItems]); }
async function success(action, extra) { const response = await world(action, extra); assert.equal(response.ok, true, JSON.stringify(response)); return response; }
async function operate(operation, extra = {}) {
  const prepared = await success('prepare', { operation, target: 'near_her', ...extra });
  assert.ok(prepared.preview.token); const completed = await success('confirm', { token: prepared.preview.token, secondConfirmation: !!prepared.preview.requiresSecondConfirmation });
  const replay = await world('confirm', { token: prepared.preview.token, secondConfirmation: true }); assert.equal(replay.ok, false);
  return completed;
}
async function changeOwner(name) {
  await fs.writeFile(path.join(serverDir,'config/deskpet-plan.json'),JSON.stringify({enabled:false,ownerUuid:name?uuid(name):'',botUuid:uuid(names.her),botName:names.her}));
  child.stdin.write('deskpet planreload\n'); await world('state');
}
async function revocationChecks() {
  await success('play'); const before=inventory(await snapshot()); await success('god');
  await changeOwner(names.visitor);
  assert.match(await command('data get entity TestOwner playerGameType'),/: 0$/);
  assert.equal(inventory(await snapshot()),before);
  closeBot(owner); owner=undefined; owner=newBot(await serverSettings(),names.owner); await ready(owner);
  assert.match(await command('data get entity TestOwner playerGameType'),/: 0$/);
  const messages=[]; owner.bot.on('messagestr',text=>messages.push(text)); owner.bot.chat('/deskpet god');
  await until(()=>messages.some(text=>text.includes('只有主人')),'former owner command denial');
  assert.match(await command('data get entity TestOwner playerGameType'),/: 0$/);
  record('online-god-owner-revoked-and-rejoin-remains-survival');
  await changeOwner(names.owner); await success('watch'); closeBot(owner); owner=undefined;
  await until(async()=>!(await world('state')).state.ownerOnline,'watching owner leaves'); await changeOwner(names.visitor);
  owner=newBot(await serverSettings(),names.owner); await ready(owner);
  assert.match(await command('data get entity TestOwner playerGameType'),/: 0$/); assert.equal(inventory(await snapshot()),before);
  record('offline-watching-owner-revoked-and-rejoin-restores-survival');
  await changeOwner(names.owner); await success('god'); closeBot(owner); owner=undefined;
  await until(async()=>!(await world('state')).state.ownerOnline,'god owner leaves'); await changeOwner('');
  owner=newBot(await serverSettings(),names.owner); await ready(owner);
  assert.match(await command('data get entity TestOwner playerGameType'),/: 0$/); assert.equal(inventory(await snapshot()),before);
  record('cleared-owner-cannot-return-with-creative-inventory'); await changeOwner(names.owner);
}
async function pickupChecks() {
  await command('fill -4 64 -4 4 64 4 stone'); await command('fill -4 65 -4 4 68 4 air');
  await command('tp TestHer 0 65 0');
  await until(()=>Math.abs(her.bot.entity.position.x-.5)<.2&&Math.abs(her.bot.entity.position.y-65)<.2&&Math.abs(her.bot.entity.position.z-.5)<.2,'pickup actor settles on the verified flat platform');
  const directory=path.join(serverDir,'world/deskpet/events');
  const countEvents=async()=>{let n=0;for(const file of await fs.readdir(directory))if(file.endsWith('.jsonl'))for(const line of (await fs.readFile(path.join(directory,file),'utf8')).split('\n'))if(line&&JSON.parse(line).type==='important_pickup')n++;return n;};
  await command('kill @e[type=item]'); await command('clear TestHer');
  const fullBefore=await countEvents();
  await command('execute at TestHer run summon item ~ ~ ~ {Item:{id:"minecraft:diamond",count:1},PickupDelay:0s}');
  await until(()=>her.bot.inventory.items().some(i=>i.name==='diamond'&&i.count===1),'full one-item pickup');
  assert.equal(await countEvents(),fullBefore+1); record('important-pickup-full-transfer-to-empty-inventory');
  await command('clear TestHer');
  for(let i=0;i<36;i++) await command('item replace entity TestHer '+(i<9?'hotbar.'+i:'inventory.'+(i-9))+' with minecraft:stone 64');
  await command('item replace entity TestHer hotbar.0 with minecraft:diamond 63');
  await until(()=>her.bot.inventory.items().filter(i=>i.name==='diamond').reduce((n,i)=>n+i.count,0)===63,'partial pickup inventory fixture');
  const before=await countEvents();
  await command('execute at TestHer run summon item ~ ~ ~ {Item:{id:"minecraft:diamond",count:3},PickupDelay:0s}');
  await until(()=>her.bot.inventory.items().filter(i=>i.name==='diamond').reduce((n,i)=>n+i.count,0)===64,'partial transfer of exactly one diamond');
  assert.equal(await countEvents(),before+1);
  assert.match(await command('execute if entity @e[type=item,nbt={Item:{id:"minecraft:diamond",count:2}},limit=1]'),/Test passed/);
  await command('kill @e[type=item]'); const noRoomBefore=await countEvents();
  await command('execute at TestHer run summon item ~ ~ ~ {Item:{id:"minecraft:diamond",count:1},PickupDelay:0s}');
  await until(async()=>{const r=await command('data get entity @e[type=item,nbt={Item:{id:"minecraft:diamond",count:1}},limit=1] Age');const m=r.match(/: (\d+)s$/);return m&&Number(m[1])>=10;},'uncollectable item has ticked beside a full inventory');
  assert.equal(await countEvents(),noRoomBefore); await command('kill @e[type=item]'); await command('clear TestHer');
  record('important-pickup-partial-transfer-and-no-capacity-regressions');
}
async function cursorCheck() {
  await success('play'); await command('kill @e[type=item]'); await command('clear TestOwner'); await command('give TestOwner diamond 1');
  await until(()=>owner.bot.inventory.items().some(i=>i.name==='diamond'),'cursor test diamond visible');
  const slot=owner.bot.inventory.items().find(i=>i.name==='diamond').slot;
  await owner.bot.clickWindow(slot,0,0); await until(()=>owner.bot.inventory.selectedItem?.name==='diamond','real window cursor holds diamond');
  const rejected=await world('god'); assert.equal(rejected.ok,false); assert.match(rejected.error,/鼠标/); assert.equal(rejected.state,undefined);
  assert.match(await command('execute unless entity @e[type=item,nbt={Item:{id:"minecraft:diamond"}},limit=1]'),/Test passed/);
  await owner.bot.clickWindow(slot,0,0);
  await until(()=>!owner.bot.inventory.selectedItem,'cursor returned to inventory'); await success('god'); await success('play');
  assert.match(inventory(await snapshot()),/diamond/); record('cursor-rejects-switch-without-dropping-diamond');
}
async function main() {
  assert.ok(serverDir.includes('/god-acceptance/server'), 'Only the dedicated god acceptance directory is permitted');
  assert.equal((await fs.readFile(path.join(serverDir, '.deskpet-test-server'), 'utf8')).trim(), 'polymer');
  await fs.mkdir(output, { recursive: true }); logHandle = await fs.open(path.join(output, 'server-transcript.log'), 'a');
  await fs.mkdir(path.join(serverDir, 'config'), { recursive: true });
  await fs.writeFile(path.join(serverDir, 'config/deskpet-plan.json'), JSON.stringify({ enabled:false, ownerUuid:uuid(names.owner), botUuid:uuid(names.her), botName:names.her }));
  await fs.rm(path.join(serverDir,'world/deskpet/hostile-summons.json'),{force:true});
  const resultsFile=path.join(output,process.env.DESKPET_GOD_EVENTS_ONLY==='1'?'events-results.json':'results.json');
  try {
    await start(); await connect(); await stabilize(rcon);
    if(process.env.DESKPET_GOD_REVOCATION_ONLY==='1') {
      await revocationChecks(); await fs.writeFile(path.join(output,'revocation-results.json'),JSON.stringify({passed:true,checks},null,2)+'\n');return;
    }
    await command('difficulty normal');
    await success('play');
    await command('gamerule keepInventory false'); await command('gamerule doImmediateRespawn true');
    await command('forceload add -40 -40 120 40');
    await until(async () => /Test passed/.test(await command('execute if loaded 120 64 40')), 'acceptance ground chunks loaded', 30000, 250);
    await command('fill -40 64 -40 120 64 40 minecraft:stone');
    await command('fill -20 65 -20 20 80 20 minecraft:air');
    await command('tp TestOwner 4 65 0'); await command('tp TestHer 0 65 0'); await command('tp TestVisitor -20 65 0');
    if(process.env.DESKPET_GOD_EVENTS_ONLY==='1') await cursorCheck();
    if(process.env.DESKPET_GOD_PICKUP_ONLY==='1') {
      await pickupChecks(); await stop(); await fs.writeFile(path.join(output,'pickup-results.json'),JSON.stringify({passed:true,checks},null,2)+'\n');return;
    }
    if(process.env.DESKPET_GOD_EVENTS_ONLY!=='1') {
    await command('clear TestOwner'); await command('give TestOwner minecraft:diamond 3');
    await command('item replace entity TestOwner armor.head with minecraft:diamond_helmet');
    await command('item replace entity TestOwner weapon.offhand with minecraft:shield');
    await command('item replace entity TestOwner enderchest.0 with minecraft:emerald 5');
    await command('experience set TestOwner 7 levels'); await command('experience set TestOwner 3 points');
    await command('effect give TestOwner minecraft:hunger 10 255 true');
    await until(()=>owner.bot.food<=10,'survival hunger fixture'); await command('effect clear TestOwner minecraft:hunger');
    await until(async()=>{const raw=await command('data get entity TestOwner foodExhaustionLevel');const m=raw.match(/: ([0-9.Ee+-]+)f$/);return m&&Number(m[1])<4;},'survival exhaustion has finished draining');
    await command('damage TestOwner 5 minecraft:generic');
    await command('effect give TestOwner minecraft:resistance 100000 0 true');
    const before = await snapshot();
    for (let i=0; i<5; i++) {
      await success('god'); if (i===0) { await command('give TestOwner minecraft:bedrock 4'); await command('item replace entity TestOwner enderchest.0 with minecraft:barrier 2'); }
      await success('play'); const restored = await snapshot(); assert.equal(inventory(restored), inventory(before));
      assert.equal(restored.XpLevel, before.XpLevel); assert.equal(restored.XpTotal, before.XpTotal);
      assert.equal(restored.Health,before.Health); assert.equal(restored.foodLevel,before.foodLevel);
      assert.deepEqual(restored.Pos,before.Pos); assert.deepEqual(restored.Rotation,before.Rotation);
      assert.ok(restored.active_effects?.some(e=>e.id==='minecraft:resistance'));
    }
    record('identity-repeated-switch-5', { inventoryEquipmentEnderExperienceRestored:true });
    const watched = await success('watch'); assert.equal(watched.state.ownerMode, 'watch');
    const back = await success('back'); assert.equal(back.state.ownerMode, 'play'); assert.equal(inventory(await snapshot()), inventory(before));
    record('watch-back-restores-player');
    visitor.bot.chat('/deskpet god'); await delay(250); assert.match(await command('data get entity TestVisitor playerGameType'), /0/);
    const spoof = await command('deskpet world ' + Buffer.from(JSON.stringify({requestId:'spoof',action:'god'})).toString('base64url'));
    assert.match(spoof, /Unknown|Incorrect|未知|不正确/); record('non-owner-and-rcon-world-spoof-rejected');
    await success('watch'); closeBot(owner); owner=undefined; await until(async () => !(await world('state')).state.ownerOnline, 'owner disconnected');
    owner=newBot(await serverSettings(),names.owner); await ready(owner);
    await until(async () => (await world('state')).state.ownerMode==='play','watch disconnect restores identity');
    assert.equal(inventory(await snapshot()), inventory(before)); record('disconnect-during-watch-restores-original');
    await success('god'); await stop(); await start(); await connect();
    assert.equal((await world('state')).state.ownerMode,'god'); await success('play'); assert.equal(inventory(await snapshot()), inventory(before));
    record('normal-server-restart-preserves-both-identities');
    // A killed server at a completed switch must still preserve the durable source and target.
    await success('god'); await stop(true); await start(); await connect(); await success('play');
    assert.equal(inventory(await snapshot()), inventory(before)); record('sigkill-restart-preserves-identities');
    // Force a real failure after the durable source snapshot and apply, before player.dat can be saved.
    const blockedStage=path.join(serverDir,'world/playerdata',uuid(names.owner)+'.deskpet-next');
    await fs.mkdir(blockedStage);
    const interrupted=await world('god'); assert.equal(interrupted.ok,false);
    const archiveFile=path.join(serverDir,'world/deskpet/identities',uuid(names.owner)+'.json');
    const pending=JSON.parse(await fs.readFile(archiveFile,'utf8')); assert.equal(pending.pending.mode,'god');
    await fs.rmdir(blockedStage); await stop(true); await start(); await connect();
    assert.equal((await world('state')).state.ownerMode,'god');
    assert.equal(JSON.parse(await fs.readFile(archiveFile,'utf8')).pending,undefined);
    await success('play'); assert.equal(inventory(await snapshot()),inventory(before));
    record('real-mid-switch-save-failure-disconnect-sigkill-and-recovery');
    await command('effect clear TestOwner');
    const autoRespawn=owner.bot.respawn; owner.bot.respawn=()=>{};
    let died=false, respawned=false;
    owner.bot.once('death',()=>{died=true;}); owner.bot.once('respawn',()=>{respawned=true;});
    await command('kill TestOwner'); await until(()=>died,'death packet observed',10000);
    const deadSwitch=await world('god'); assert.equal(deadSwitch.ok,false); assert.match(deadSwitch.error,/复活/);
    owner.bot.respawn=autoRespawn;
    owner.bot.respawn();
    await until(()=>respawned&&owner.bot.health>0,'new respawn entity and positive health',10000);
    await success('god'); await success('play');
    assert.doesNotMatch(inventory(await snapshot()), /bedrock|barrier/); record('death-never-carries-god-items-to-survival');
    // Prepare a stable home, then test all three material routes and four direct actions.
    await command('tp TestOwner 4 65 0'); await command('tp TestHer 0 65 0');
    await command('effect give TestHer minecraft:resistance 1000000 255 true');
    await command('effect give TestHer minecraft:fire_resistance 1000000 0 true');
    await command('spawnpoint TestHer 0 65 0'); await command('setblock 2 65 0 minecraft:chest');
    await operate('give',{target:'her',item:'minecraft:bread',count:16,delivery:'direct'});
    assert.match(await command('data get entity TestHer Inventory'),/bread/);
    await operate('give',{target:'her',item:'minecraft:iron_ingot',count:8,delivery:'chest'});
    assert.match(await command('data get block 2 65 0 Items'),/iron_ingot/);
    await operate('give',{target:'her',item:'minecraft:apple',count:5,delivery:'drop'});
    assert.match(await command('execute if entity @e[type=item,nbt={Item:{id:"minecraft:apple"}},limit=1]'),/Test passed/);
    for (const op of ['heal','feed','teleport_owner','teleport_home']) await operate(op,{target:'her'});
    assert.match(await command('data get entity TestHer Health'),/20/); record('three-supply-routes-and-four-direct-actions');
    for (const kind of ['cow','sheep','pig','chicken','horse','wolf','cat']) {
      await operate('summon',{kind}); assert.match(await command('execute if entity @e[type=minecraft:'+kind+',limit=1]'),/Test passed/);
    }
    const tooClose=await world('prepare',{operation:'summon',target:'her',kind:'zombie'}); assert.equal(tooClose.ok,false); assert.match(tooClose.error,/12/);
    for (const kind of ['zombie','skeleton','spider','creeper','witch','zombie','skeleton','spider']) await operate('summon',{kind});
    const capped=await world('prepare',{operation:'summon',target:'near_her',kind:'zombie'}); assert.equal(capped.ok,false); assert.match(capped.error,/八只/);
    record('seven-animals-five-monsters-and-eight-per-five-minute-limit');
    const direct=await success('prepare',{operation:'lightning',target:'her'}); assert.equal(direct.preview.requiresSecondConfirmation,true);
    const noSecond=await world('confirm',{token:direct.preview.token}); assert.equal(noSecond.ok,false);
    await success('confirm',{token:direct.preview.token,secondConfirmation:true});
    await operate('lightning'); record('lightning-near-her-and-direct-second-confirmation');
    await success('god'); // Keep the actor safe from the hostile creatures that were deliberately summoned above.
    const structures=['village_plains','village_desert','village_savanna','village_taiga','village_snowy','mansion','pillager_outpost','ruined_portal','shipwreck','igloo','desert_pyramid','jungle_pyramid','swamp_hut'];
    const structureResults=[];
    for(let i=0;i<structures.length;i++) {
      if(structures[i]==='desert_pyramid') {
        const located=await command('execute at TestHer run locate biome minecraft:desert');
        const position=located.match(/\[(-?\d+), (?:~|-?\d+), (-?\d+)\]/); assert.ok(position,'Locate a real desert for the temple positive case');
        record('desert-temple-location',{x:Number(position[1]),z:Number(position[2]),method:'vanilla locate biome minecraft:desert'});
        await command('tp TestHer '+(Number(position[1])-80)+' 100 '+Number(position[2]));
      } else await command('tp TestHer '+(1000+i*600)+' 100 1000');
      const prep=await world('prepare',{operation:'structure',target:'near_her',kind:structures[i]});
      assert.equal(prep.ok,true,JSON.stringify(prep)); assert.ok(prep.preview.bounds);
      const result=await world('confirm',{token:prep.preview.token}); structureResults.push({kind:structures[i],ok:result.ok,error:result.error});
    }
    record('all-thirteen-structures-executed', { generated:structureResults.filter(r=>r.ok).length,rejected:structureResults.filter(r=>!r.ok).length,results:structureResults });
    assert.ok(structureResults.some(r=>r.ok),'At least one real structure must be generated; rejection alone is not success');
    }
    await command('difficulty peaceful'); await command('tp TestHer 0 65 0');
    await command('give TestHer bread 16');
    await until(()=>Math.abs(her.bot.entity.position.x-.5)<2,'her returns to the event fixture');
    her.bot.chat('这是编造的本机验收聊天');
    await command('give TestHer diamond_pickaxe 1'); await command('setblock 1 65 0 stone');
    await until(()=>her.bot.inventory.items().some(i=>i.name==='diamond_pickaxe')&&her.bot.blockAt(new (require('./common.cjs').Vec3)(1,65,0))?.name==='stone','pickaxe and block visible');
    await her.bot.equip(her.bot.inventory.items().find(i=>i.name==='diamond_pickaxe'),'hand');
    await her.bot.dig(her.bot.blockAt(new (require('./common.cjs').Vec3)(1,65,0)));
    await command('give TestHer cobblestone 1');
    await until(()=>her.bot.inventory.items().some(i=>i.name==='cobblestone'),'building item visible');
    await her.bot.equip(her.bot.inventory.items().find(i=>i.name==='cobblestone'),'hand');
    await command('tp TestHer 0 65 -1');
    await until(async()=>{
      const selected=await command('data get entity TestHer SelectedItem.id');
      return selected.includes('minecraft:cobblestone')&&Math.abs(her.bot.entity.position.x-.5)<.2&&Math.abs(her.bot.entity.position.z+.5)<.2
        && /Test passed/.test(await command('execute if block 1 65 0 air'));
    },'server-held cobblestone, empty target, and settled position outside the placement');
    await her.bot.placeBlock(her.bot.blockAt(new (require('./common.cjs').Vec3)(1,64,0)),new (require('./common.cjs').Vec3)(0,1,0));
    await command('give TestHer oak_log 1'); await until(()=>her.bot.inventory.items().some(i=>i.name==='oak_log'),'crafting ingredient visible');
    const recipe=her.bot.recipesFor(her.bot.registry.itemsByName.oak_planks.id,null,1,null)[0]; assert.ok(recipe); await her.bot.craft(recipe,1,null);
    await command('setblock 3 65 0 furnace[facing=north]{Items:[{Slot:2b,id:"minecraft:iron_ingot",count:1}]}');
    await until(()=>her.bot.blockAt(new (require('./common.cjs').Vec3)(3,65,0))?.name==='furnace','furnace visible');
    const furnace=await her.bot.openFurnace(her.bot.blockAt(new (require('./common.cjs').Vec3)(3,65,0))); await furnace.takeOutput(); furnace.close();
    await command('difficulty normal');
    await command('effect give TestHer hunger 10 255 true'); await until(()=>her.bot.food<=18,'her is hungry',10000);
    await command('effect clear TestHer hunger'); await her.bot.equip(her.bot.inventory.items().find(i=>i.name==='bread'),'hand'); await her.bot.consume();
    await command('setblock 4 65 0 red_bed[part=foot,facing=east]'); await command('setblock 5 65 0 red_bed[part=head,facing=east]');
    await command('tp TestHer 3 65 2'); await command('time set 13000');
    await until(()=>her.bot.blockAt(new (require('./common.cjs').Vec3)(4,65,0))?.name==='red_bed','bed visible');
    await her.bot.sleep(her.bot.blockAt(new (require('./common.cjs').Vec3)(4,65,0))); await her.bot.wake();
    await command('effect clear TestHer resistance'); await command('damage TestHer 1 minecraft:generic');
    await pickupChecks();
    await command('spawnpoint TestHer 0 65 0');
    let herDied=false,herRespawned=false; her.bot.once('death',()=>{herDied=true;}); her.bot.once('respawn',()=>{herRespawned=true;});
    await command('kill TestHer'); await until(()=>herDied&&herRespawned&&her.bot.health>0,'her death and new respawn');
    record('real-her-events-break-place-craft-smelt-eat-sleep-wake-pickup-chat');
    await revocationChecks();
    closeBot(owner); owner=undefined; await until(async()=>!(await world('state')).state.ownerOnline,'desktop owner offline');
    await operate('give',{target:'her',item:'bread',count:1,delivery:'direct'}); await operate('lightning');
    const offlineWatch=await world('watch'); assert.equal(offlineWatch.ok,false); record('desktop-god-actions-work-with-owner-offline-watch-explains');
    owner=newBot(await serverSettings(),names.owner); await ready(owner);
    await until(async()=>(await world('state')).state.ownerOnline,'owner rejoins for missing-her watch check');
    const awaitingMonster=await success('prepare',{operation:'summon',target:'near_her',kind:'zombie'});
    closeBot(her); her=undefined; await until(async()=>!(await world('state')).state.herOnline,'companion offline');
    const unsafePreparation=await world('prepare',{operation:'summon',target:'crosshair',kind:'zombie'}); assert.equal(unsafePreparation.ok,false); assert.match(unsafePreparation.error,/安全距离/);
    const unsafeConfirm=await world('confirm',{token:awaitingMonster.preview.token}); assert.equal(unsafeConfirm.ok,false); assert.match(unsafeConfirm.error,/安全距离/);
    record('hostile-summons-reject-unknown-distance-before-and-after-preview');
    const missing=await world('watch'); assert.equal(missing.ok,false); assert.match(missing.error,/不在线/); record('watch-absent-companion-explains');
    await command('weather rain'); await command('time set 48000');
    await until(async()=>{const s=JSON.parse(await fs.readFile(path.join(serverDir,'world/deskpet/world-state.json'),'utf8'));return s.gameDay===3;},'world time recorded while her is offline');
    const map=await fetch('http://127.0.0.1:38271/'); assert.equal(map.status,200); record('squaremap-loopback-http-200');
    await stop();
    const files=await fs.readdir(path.join(serverDir,'world/deskpet/events')); const rows=[];
    for(const f of files.filter(f=>f.endsWith('.jsonl'))) for(const line of (await fs.readFile(path.join(serverDir,'world/deskpet/events',f),'utf8')).trim().split('\n')) if(line) rows.push(JSON.parse(line));
    assert.ok(rows.some(r=>r.type==='god_action'&&r.actor==='god')); assert.ok(rows.some(r=>r.type==='identity_switch')); assert.ok(rows.every(r=>r.version===1&&r.worldId&&r.at&&r.position));
    for(const type of ['block_break','block_place','craft','smelt','eat','sleep','wake','important_pickup','chat','weather','new_day'])
      assert.ok(rows.some(r=>r.type===type),'Missing real event '+type);
    record('real-server-event-journal-schema',{rows:rows.length,types:[...new Set(rows.map(r=>r.type))]});
    await fs.writeFile(resultsFile,JSON.stringify({passed:true,checks},null,2)+'\n');
  } catch(error) {
    record('FAILED',{message:error.stack}); await fs.writeFile(resultsFile,JSON.stringify({passed:false,checks},null,2)+'\n'); throw error;
  } finally { await stop(); await logHandle.close(); }
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
