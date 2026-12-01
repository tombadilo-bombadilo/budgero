/**
 * Workaround: @lingui/cli 6.6 gates CLI entry on import.meta.main, which is
 * undefined on some Node 22 builds, so `lingui extract` becomes a no-op.
 * Invoke the extract command from inside the CLI package resolution context.
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const cliEntry = path.join(appRoot, 'node_modules', '@lingui', 'cli', 'dist', 'lingui-extract.js');
const requireFromCli = createRequire(cliEntry);

const confPath = requireFromCli.resolve('@lingui/conf');
const { getConfig } = await import(pathToFileURL(confPath).href);
const extract = (await import(pathToFileURL(cliEntry).href)).default;

process.chdir(appRoot);
const config = getConfig({
  configPath: path.join(appRoot, 'lingui.config.ts'),
});

console.log('Extracting with rootDir=', config.rootDir);
const ok = await extract(config, {
  verbose: true,
  clean: process.argv.includes('--clean'),
  overwrite: process.argv.includes('--overwrite'),
  watch: false,
  workersOptions: { poolSize: 0 },
});

process.exit(ok ? 0 : 1);
