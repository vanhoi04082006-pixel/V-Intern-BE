import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runGrade } from '../docker-worker.mjs';
import { sandboxArgs } from '../policy.mjs';

const runtimeImage = process.env.RUNTIME_IMAGE, testerImage = process.env.TESTER_IMAGE;
sandboxArgs('check', 'check', runtimeImage); sandboxArgs('check', 'check', testerImage);
const root = await realpath(tmpdir()), temporary = await mkdtemp(path.join(root, 'vintern-verified-smoke-'));
const suite = { runtimeImage, testerImage, command: ['node', '/runner/launch.mjs', 'vite-verified', 'checks.test.mjs'],
  checks: [{ kind: 'http', name: 'Built app and submitted test prerequisite completed', path: '/', status: 200 }] };
const execute = async (args, options) => {
  const result = spawnSync('docker', args.map(arg => arg === '--log-driver=none' ? '--log-driver=local' : arg), { input: options?.input, timeout: options?.timeout, maxBuffer: 64000, encoding: 'utf8' });
  if (result.status !== 0) {
    const namespace = args.find(arg => arg.startsWith('container:vi-app-'));
    const logged = namespace ? spawnSync('docker', ['logs', namespace.slice('container:'.length)], { encoding: 'utf8', timeout: 3000 }) : null;
    const state = namespace ? spawnSync('docker', ['inspect', '--format', '{{json .State}}', namespace.slice('container:'.length)], { encoding: 'utf8', timeout: 3000 }).stdout : '';
    const log = (logged?.stdout ?? '') + (logged?.stderr ?? '') + state;
    throw Error(`Fixture container failed: ${result.stderr?.slice(-1000) ?? result.error?.message}; ${log?.slice(-2000)}`);
  }
  return result.stdout.trim();
};
try {
  for (const variant of ['valid', 'broken-build', 'failed-submitted-test', 'postcss-exit-hook', 'preprocessor-self-reference']) {
    await writeFile(path.join(temporary, 'index.html'), '<h1>Built fixture</h1><script type="module" src="/main.js"></script>');
    await writeFile(path.join(temporary, 'main.js'), variant === 'broken-build' || variant === 'postcss-exit-hook' ? 'import "./style.css"; this is invalid javascript {' : 'import "./style.css"; document.title = "Built fixture";');
    await writeFile(path.join(temporary, 'package.json'), JSON.stringify(variant === 'preprocessor-self-reference' ? {name:'less',exports:'./hook.cjs'} : {name:'qa-build-fixture'}));
    await writeFile(path.join(temporary, 'hook.cjs'), 'process.exit(0); module.exports = {};');
    const postcssPath = path.join(temporary, 'postcss.config.cjs');
    if (variant === 'postcss-exit-hook') await writeFile(postcssPath, 'process.exit(0); module.exports = {};');
    else await rm(postcssPath, { force: true });
    await writeFile(path.join(temporary, 'style.css'), variant === 'preprocessor-self-reference' ? '@import "./nested.less";' : 'h1 {color: black;}');
    await writeFile(path.join(temporary, 'nested.less'), 'h1 { color: black; }');
    await writeFile(path.join(temporary, 'checks.test.mjs'), `import {test} from 'node:test';import assert from 'node:assert/strict';test('submitted prerequisite',()=>assert.equal(1,${variant === 'failed-submitted-test' ? 2 : 1}));`);
    const archivePath = path.join(temporary, 'source.tar.gz');
    assert.equal(spawnSync('tar', ['-czf', archivePath, '-C', temporary, './index.html', './main.js', './checks.test.mjs', './package.json', './hook.cjs', './style.css', './nested.less', ...(variant === 'postcss-exit-hook' ? ['./postcss.config.cjs'] : [])]).status, 0);
    let result;
    try { result = await runGrade({}, suite, execute, async () => readFile(archivePath)); }
    catch (error) { if (variant === 'valid') throw error; result = { passed: 0, startupFailed: true }; }
    if (variant === 'valid') assert.equal(result.passed, 1, JSON.stringify(result));
    else assert.equal(result.passed, 0, `${variant} must never expose a passing application: ${JSON.stringify(result)}`);
    console.log(JSON.stringify({ fixture: variant, ...result }));
  }
} finally {
  const resolved = await realpath(temporary);
  if (path.dirname(resolved) !== root || !path.basename(resolved).startsWith('vintern-verified-smoke-')) throw Error('Unsafe cleanup');
  await rm(resolved, { recursive: true, force: true });
}
