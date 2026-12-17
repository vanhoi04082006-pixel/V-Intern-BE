'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const storage = require('./project-storage.cjs');
storage();
const compiler = require('./compiled-browser-fixture.cjs');
const { validateUnitReport } = require('./qualify-unit-batches.cjs');
const repository = path.resolve(__dirname, '..');
const workspace = path.resolve(repository, '..');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fileHash = file => hash(fs.readFileSync(file));

function sourcePins() {
  const pins = {};
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = storage.resolveProjectPath(workspace, path.join(directory, entry.name));
      if (entry.isSymbolicLink()) throw Error('SEMANTIC_SOURCE_LINK');
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name.endsWith('.ts')) pins[path.relative(repository, file).replaceAll('\\', '/')] = fileHash(file);
    }
  }
  visit(path.join(repository, 'src')); visit(path.join(repository, 'test'));
  return pins;
}

async function prepare(directory) {
  const compiledFile = await compiler.prepare(directory), compiledSha256 = fileHash(compiledFile);
  const compiled = compiler.load(compiledFile, compiledSha256);
  const sources = sourcePins();
  compiler.load(compiledFile, compiledSha256);
  const manifest = { schemaVersion: 1, repository, directory: compiled.directory, compiledFile, compiledSha256, sources,
    artifacts: Object.fromEntries(compiled.artifacts.map(entry => [entry.path, entry.sha256])),
    scope: 'Original Jest paths and assertions, full strict TypeScript emit, no runtime TypeScript compiler' };
  const file = compiled.directory + '.sql-cache.json';
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2), { flag: 'wx' });
  return { file, sha256: fileHash(file) };
}

function load(file, sha256) {
  const actual = storage.resolveProjectPath(workspace, file);
  if (!/^[a-f0-9]{64}$/.test(sha256 ?? '') || fs.statSync(actual).size > 4194304 || fileHash(actual) !== sha256) throw Error('SEMANTIC_CACHE_PIN_REQUIRED');
  const manifest = JSON.parse(fs.readFileSync(actual, 'utf8'));
  if (manifest.schemaVersion !== 1 || manifest.repository !== repository) throw Error('SEMANTIC_CACHE_INVALID');
  const compiled = compiler.load(manifest.compiledFile, manifest.compiledSha256);
  if (manifest.directory !== compiled.directory || JSON.stringify(manifest.sources) !== JSON.stringify(sourcePins())
    || JSON.stringify(manifest.artifacts) !== JSON.stringify(Object.fromEntries(compiled.artifacts.map(entry => [entry.path, entry.sha256])))) throw Error('SEMANTIC_CACHE_SOURCE_CHANGED');
  return { ...manifest, sourceFingerprint: compiled.sourceFingerprint };
}

function suiteConfig(file, sha256, suite, destination) {
  load(file, sha256);
  if (!/^[-a-zA-Z0-9]+\.(e2e|sql)-spec\.ts$/.test(suite)) throw Error('EXISTING_SQL_SUITE_REQUIRED');
  const contract = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=192', path.join(__dirname, 'compiled-browser-fixture.cjs'), '--inspect-suite', suite],
    { cwd: repository, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 65536, env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' } }));
  if (contract.file !== suite || !Number.isSafeInteger(contract.dependencyClosureFiles) || contract.dependencyClosureFiles < 1) throw Error('SEMANTIC_SUITE_AUDIT_FAILED');
  const config = JSON.parse(fs.readFileSync(path.join(repository, 'test/jest-e2e.json'), 'utf8'));
  config.rootDir = repository;
  config.transform = { '^.+\\.ts$': [path.join(__dirname, 'semantic-sql-transformer.cjs'), { manifest: file, sha256 }] };
  const target = storage.resolveProjectPath(workspace, destination);
  fs.writeFileSync(target, JSON.stringify(config, null, 2), { flag: 'wx' });
  return target;
}

function validateResult(report, suite) {
  return validateUnitReport(report, [path.join(repository, 'test', suite)]);
}
module.exports = { prepare, load, suiteConfig, validateResult };
if (require.main === module) prepare(process.argv[2]).then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error.message); process.exitCode = 1; });
