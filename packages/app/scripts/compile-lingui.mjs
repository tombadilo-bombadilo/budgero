import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');

const cliPkg = fs.realpathSync(path.join(appRoot, 'node_modules/@lingui/cli'));
const confEntry = path.join(cliPkg, '../conf/dist/index.mjs');
const compileEntry = path.join(cliPkg, 'dist/lingui-compile.js');

const { getConfig } = await import(pathToFileURL(confEntry).href);
const { command } = await import(pathToFileURL(compileEntry).href);

const config = getConfig({ cwd: appRoot });
console.log('Compiling catalogs for', config.locales.join(', '));
const ok = await command(config, {
  verbose: true,
  allowEmpty: false,
  failOnCompileError: true,
  workersOptions: { poolSize: 0 },
  typescript: false,
  namespace: undefined,
});
if (!ok) {
  console.error('Lingui compile failed');
  process.exit(1);
}
