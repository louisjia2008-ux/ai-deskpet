import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { Compiler, Module } from 'webpack';

// Record only modules in emitted chunks (including nested, concatenated modules).
// The package hook converts these lockfile keys to human-readable license texts.
export const bundledLicensePlugin = {
  apply(compiler: Compiler) {
    if (compiler.options.mode !== 'production') return;
    const modulesRoot = realpathSync(join(__dirname, 'node_modules'));
    compiler.hooks.thisCompilation.tap('DeskPetLicenses', compilation => {
      compilation.hooks.processAssets.tap({
        name: 'DeskPetLicenses', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_REPORT,
      }, () => {
        for (const chunk of compilation.chunks) {
          const asset = [...chunk.files].find(file => file.endsWith('.js'));
          if (!asset) continue;
          const keys = new Set<string>(['node_modules/webpack']); // The generated chunk loader.
          const visit = (module: Module & { resource?: string; modules?: Iterable<Module> }) => {
            if (module.modules) for (const child of module.modules) visit(child);
            if (!module.resource) return;
            const path = relative(modulesRoot, module.resource);
            if (isAbsolute(path)) return;
            const parts = path.split(sep);
            if (parts[0] === '..' || parts[0] === '') return;
            const index = parts.lastIndexOf('node_modules') + 1;
            const count = parts[index]?.startsWith('@') ? 2 : 1;
            keys.add(['node_modules', ...parts.slice(0, index + count)].join('/'));
          };
          for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk)) visit(module);
          compilation.emitAsset(asset + '.deskpet-packages.json', new compiler.webpack.sources.RawSource(JSON.stringify([...keys].sort())));
        }
      });
    });
  },
};
