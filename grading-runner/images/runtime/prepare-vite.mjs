import { spawnSync } from 'node:child_process';
import { readFile, readdir, lstat, realpath, symlink } from 'node:fs/promises';

const extract = spawnSync('tar', ['-xzf', '/submission/source.tar.gz', '--strip-components=1', '--no-same-owner', '--no-same-permissions', '-C', '/work'], { timeout: 10000, maxBuffer: 64000 });
if (extract.status !== 0) process.exit(1);
try { await lstat('/work/node_modules'); process.exit(1); } catch (error) { if (error.code !== 'ENOENT') throw error; }
await symlink('/opt/runtime/node_modules', '/work/node_modules', 'dir');
for (const name of await readdir('/work')) {
  if (/^(?:postcss\.config\.|\.postcssrc(?:\.|$)|babel\.config\.|\.babelrc(?:\.|$))/.test(name)) process.exit(1);
}
try {
  const info = await lstat('/work/package.json');
  if (!info.isFile() || info.size > 30000) process.exit(1);
  const metadata = JSON.parse(await readFile('/work/package.json', 'utf8'));
  if (['postcss', 'babel'].some(key => Object.hasOwn(metadata, key))) process.exit(1);
  // Vite optional preprocessors resolve from the project root. A package self
  // reference must not replace a trusted loader with student Node code.
  if (['sass-embedded', 'sass', 'less', 'stylus', 'sugarss'].includes(metadata.name)) process.exit(1);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
if (process.argv[2]) {
  const entry = process.argv[2];
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,199}\.test\.(mjs|cjs|js)$/.test(entry)) process.exit(1);
  const resolved = await realpath('/work/' + entry);
  if (!resolved.startsWith('/work/') || !(await lstat(resolved)).isFile()) process.exit(1);
}
