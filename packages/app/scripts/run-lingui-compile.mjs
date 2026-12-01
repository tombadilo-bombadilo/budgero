import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const cliEntry = path.join(appRoot, 'node_modules', '@lingui', 'cli', 'dist', 'lingui-compile.js');
const requireFromCli = createRequire(cliEntry);
const confPath = requireFromCli.resolve('@lingui/conf');

const { getConfig } = await import(pathToFileURL(confPath).href);
const { command } = await import(pathToFileURL(cliEntry).href);

process.chdir(appRoot);
const config = getConfig({
  configPath: path.join(appRoot, 'lingui.config.ts'),
});

const ok = await command(config, {
  strict: true,
  verbose: true,
  watch: false,
  workersOptions: { poolSize: 0 },
});

process.exit(ok ? 0 : 1);
