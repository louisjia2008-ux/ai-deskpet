/* global __dirname, process, console */
// Compile this worktree for the live Electron check without creating a package.
// Everything generated stays in the requested evidence directory.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('node:net');
const { execFileSync } = require('node:child_process');

const project = path.resolve(__dirname, '../..');
const evidence = path.resolve(process.argv[2] || '/private/tmp/deskpet/output/mc-life-e2e-20261211');
const candidate = process.argv[3] || '/private/tmp/deskpet/output/mc-life-install-20261211/stages/deskpet-daily-yVTK8b/forge/DeskPet Electron-darwin-arm64/DeskPet Electron.app';
// An explicit branch-built mod is needed when the live check changes server code.
const branchMod = process.argv[4] ? fs.realpathSync(process.argv[4]) : null;
const root = path.join(evidence, 'dev-app');
const build = path.join(root, '.webpack');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function main() {
  if (fs.existsSync(root)) throw new Error('Choose a fresh build evidence directory; dev-app already exists.');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  // Only configuration TypeScript is evaluated here; webpack still performs the
  // repository's normal checked ts-loader compilation for application sources.
  const ts = require('typescript');
  require.extensions['.ts'] = (loaded, filename) => {
    const source = fs.readFileSync(filename, 'utf8');
    const transformed = ts.transpileModule(source, { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
    }, fileName: filename }).outputText;
    loaded._compile(transformed, filename);
  };
  const { mainConfig } = require(path.join(project, 'webpack.main.config.ts'));
  const { rendererConfig } = require(path.join(project, 'webpack.renderer.config.ts'));
  const Generator = require('@electron-forge/plugin-webpack/dist/WebpackConfig').default;
  const renderer = { config: rendererConfig, entryPoints: [
    { html: './src/renderer/console/index.html', js: './src/renderer/console/index.tsx', name: 'main_window', preload: { js: './src/preload/index.ts' } },
    { html: './src/renderer/overlay/index.html', js: './src/renderer/overlay/index.tsx', name: 'overlay_window', preload: { js: './src/preload/index.ts' } },
  ] };
  // Match normal Forge development origins: the product intentionally refuses
  // IPC from file:// renderers. Reserve a free loopback port for this build; the
  // generated launcher fails safely if somebody takes it before app launch.
  const reservation = createServer();
  await new Promise((resolve, reject) => reservation.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = reservation.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve development renderer port.');
  const rendererPort = address.port;
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const generator = new Generator({ mainConfig, renderer }, project, false, rendererPort);
  generator.rendererEntryPoint = (entry, basename) => JSON.stringify(`http://127.0.0.1:${rendererPort}/${entry.name}/${basename}`);
  generator.webpackDir = build;
  const configs = [await generator.getMainConfig(), ...await generator.getRendererConfig(renderer)];
  for (const config of configs) {
    config.mode = 'development';
    config.context = project;
    config.optimization = { ...config.optimization, minimize: false };
    config.resolve = { ...config.resolve, modules: [path.join(project, 'node_modules'), 'node_modules'] };
    config.resolveLoader = { ...config.resolveLoader, modules: [path.join(project, 'node_modules'), 'node_modules'] };
    // The live spec is developed alongside this build. Check the application
    // module graph here; the separate tsc gate covers the test/support graph.
    for (const rule of config.module?.rules || []) {
      if (rule && typeof rule === 'object' && rule.use && !Array.isArray(rule.use)
          && typeof rule.use === 'object' && rule.use.loader === 'ts-loader') {
        rule.use = { ...rule.use, options: { ...rule.use.options, onlyCompileBundledFiles: true } };
      }
    }
  }
  const webpack = require('webpack');
  // Independent checked ts-loader programs are large; serial compilation avoids
  // three TypeScript heaps growing at the same time on a normal desktop.
  fs.writeFileSync(path.join(evidence, 'dev-build.log'), '');
  for (const config of configs) {
    const compiler = webpack(config);
    const stats = await new Promise((resolve, reject) => compiler.run((error, result) => error ? reject(error) : resolve(result)));
    fs.appendFileSync(path.join(evidence, 'dev-build.log'), stats.toString({ colors: false, all: false, errors: true, warnings: true, timings: true }) + '\n');
    await new Promise((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()));
    if (stats.hasErrors()) throw new Error('Dev compilation failed; see dev-build.log.');
  }

  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'deskpet-electron', productName: 'DeskPet Electron', version: '0.1.0',
    main: 'launch.cjs', deskpetBuild: { version: 1, mode: 'daily' },
  }, null, 2) + '\n');
  // A static server replaces only Forge's asset-serving dev server. Application
  // code, its origin checks and IPC implementation are unchanged. The server
  // belongs to the Electron process and closes with that process.
  fs.writeFileSync(path.join(root, 'launch.cjs'), [
    "const {app}=require('electron');",
    "const http=require('node:http'),fs=require('node:fs'),path=require('node:path');",
    "const root=fs.realpathSync(path.join(__dirname,'.webpack/renderer'));",
    "const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.map':'application/json','.png':'image/png','.svg':'image/svg+xml','.woff':'font/woff','.woff2':'font/woff2'};",
    "const server=http.createServer((request,response)=>{try{const pathname=decodeURIComponent(new URL(request.url,'http://127.0.0.1').pathname);if(pathname.includes('\\0')||pathname.includes('\\\\'))throw Error('Invalid path');const file=fs.realpathSync(path.join(root,pathname));const relative=path.relative(root,file);if(relative.startsWith('..')||path.isAbsolute(relative)||!fs.statSync(file).isFile())throw Error('Outside renderer root');response.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream','cache-control':'no-store'});fs.createReadStream(file).pipe(response);}catch{response.writeHead(404);response.end();}});",
    "server.on('error',error=>{console.error('Isolated dev renderer server failed:',error.code);app.exit(78);});",
    `server.listen(${rendererPort},'127.0.0.1');`,
    "app.on('will-quit',()=>server.close());",
    "require('./.webpack/main/index.js');",
  ].join('\n') + '\n');
  for (const directory of ['node_modules', 'minecraft-companion-runtime', 'resources', 'voice-runtime', 'wechat-runtime', 'playwright-mcp-runtime']) {
    const source = path.join(project, directory);
    if (fs.existsSync(source)) fs.symlinkSync(source, path.join(root, directory), 'dir');
  }
  const candidateResources = path.join(candidate, 'Contents/Resources');
  const packagedResources = path.join(root, '.minecraft-package');
  fs.mkdirSync(packagedResources);
  fs.cpSync(path.join(candidateResources, 'minecraft-dedicated'), path.join(packagedResources, 'minecraft-dedicated'), { recursive: true });
  const mod = path.join(packagedResources, 'minecraft-dedicated/deskpet-mod.jar');
  const manifest = JSON.parse(fs.readFileSync(path.join(packagedResources, 'minecraft-dedicated/manifest.json'), 'utf8'));
  if (hash(mod) !== manifest.sha256) throw new Error('Copied candidate mod does not match its manifest.');
  if (branchMod) {
    const modOutput = fs.realpathSync(path.join(project, '../minecraft-mod/build/libs')) + path.sep;
    if (!branchMod.startsWith(modOutput) || !branchMod.endsWith('.jar') || branchMod.endsWith('-sources.jar')) {
      throw new Error('The development mod must be a built runtime JAR from this worktree.');
    }
    fs.copyFileSync(branchMod, mod);
    manifest.sha256 = hash(mod);
    fs.writeFileSync(path.join(packagedResources, 'minecraft-dedicated/manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  const git = args => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim();
  const identity = {
    kind: 'unpackaged-development-build', project, root, main: path.join(build, 'main/index.js'),
    rendererOrigin: `http://127.0.0.1:${rendererPort}`, launcher: path.join(root, 'launch.cjs'),
    branch: git(['branch', '--show-current']), commit: git(['rev-parse', 'HEAD']),
    sourceStatus: git(['status', '--short']), copiedDedicatedResourcesFrom: candidateResources,
    modSHA256: hash(mod), modManifest: manifest, branchMod,
    candidateASARSHA256: hash(path.join(candidateResources, 'app.asar')),
    mainSHA256: hash(path.join(build, 'main/index.js')), builtAtUTC: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(evidence, 'dev-build-identity.json'), JSON.stringify(identity, null, 2) + '\n');
  console.log(JSON.stringify(identity, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
