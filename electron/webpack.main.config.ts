import type { Configuration } from 'webpack';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { bundledLicensePlugin } from './webpack.licenses';
import { rules } from './webpack.rules';
import { captureBuildIdentity } from './webpack.build-identity';

// Forge loads this file through jiti. Use webpack's CommonJS export so its
// lazy DefinePlugin getter retains its static methods on Windows.
const { DefinePlugin } = createRequire(__filename)('webpack') as typeof import('webpack');

export const mainConfig: Configuration = {
  plugins: [bundledLicensePlugin, new DefinePlugin({ DESKPET_BUILD_IDENTITY_JSON: DefinePlugin.runtimeValue(
    () => JSON.stringify(JSON.stringify(captureBuildIdentity(__dirname))),
    { contextDependencies: [join(__dirname, 'src')], fileDependencies: ['package.json', 'package-lock.json', 'forge.config.ts', 'webpack.main.config.ts', 'webpack.renderer.config.ts', 'webpack.rules.ts', 'webpack.build-identity.ts', 'webpack.licenses.ts', 'tsconfig.json'].map((name) => join(__dirname, name)) },
  ) })],
  entry: {
    index: './src/main/index.ts',
    utility: './src/utility/entry.ts',
  },
  output: {
    filename: '[name].js',
  },
  module: { rules },
  resolve: {
    extensions: ['.js', '.ts', '.jsx', '.tsx', '.css', '.json'],
  },
};
