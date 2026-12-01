import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');

const cliPkg = fs.realpathSync(path.join(appRoot, 'node_modules/@lingui/cli'));
const confEntry = path.join(cliPkg, '../conf/dist/index.mjs');
const extractEntry = path.join(cliPkg, 'dist/lingui-extract.js');

const { getConfig } = await import(pathToFileURL(confEntry).href);
const { default: command } = await import(pathToFileURL(extractEntry).href);

const config = getConfig({ cwd: appRoot });
console.log('Extracting catalogs for', config.locales.join(', '));
const ok = await command(config, {
  verbose: true,
  clean: false,
  overwrite: false,
  locale: undefined,
  watch: false,
  files: undefined,
  workersOptions: { poolSize: 0 },
});
if (!ok) {
  console.error('Lingui extract failed');
  process.exit(1);
}
