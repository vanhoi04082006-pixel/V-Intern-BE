'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
require('./project-storage.cjs')();
const { createTransformer } = require('./semantic-sql-transformer.cjs');
const root = path.resolve(__dirname, '../..'), repository = path.join(root, 'V-INTERN-BE');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(root, '.runtime/semantic-transformer-'));
  const relative = 'src/recruitment/meeting-signal-policy.ts', sourceFile = path.join(repository, relative);
  const source = fs.readFileSync(sourceFile, 'utf8'), output = path.join(directory, relative.replace(/\.ts$/, '.js'));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const code = 'module.exports = { fixture: 42, originalDirectory: __dirname };';
  fs.writeFileSync(output, code);
  const metadata = { schemaVersion: 1, repository, directory, sources: { [relative]: hash(source) },
    artifacts: { [relative.replace(/\.ts$/, '.js')]: hash(code) } };
  const file = directory + '.json';
  fs.writeFileSync(file, JSON.stringify(metadata));
  const options = { manifest: file, sha256: hash(fs.readFileSync(file)) };
  t.after(() => {
    fs.unlinkSync(output); fs.unlinkSync(file);
    fs.rmdirSync(path.dirname(output)); fs.rmdirSync(path.join(directory, 'src')); fs.rmdirSync(directory);
  });
  return { directory, source, sourceFile, output, code, file, options };
}

test('returns exact cached code without rewriting paths, hooks or assertions', t => {
  const f = fixture(t), transform = createTransformer(f.options);
  assert.deepEqual(transform.process(f.source, f.sourceFile), { code: f.code });
  assert.equal(transform.getCacheKey(f.source, f.sourceFile, { configString: 'a', instrument: false }),
    transform.getCacheKey(f.source, f.sourceFile, { configString: 'a', instrument: false }));
  assert.notEqual(transform.getCacheKey(f.source, f.sourceFile, { configString: 'a', instrument: true }),
    transform.getCacheKey(f.source, f.sourceFile, { configString: 'a', instrument: false }));
});

test('rejects changed source and unregistered modules before executing cache code', t => {
  const f = fixture(t), transform = createTransformer(f.options);
  assert.throws(() => transform.process(f.source + '\n', f.sourceFile), /SEMANTIC_SOURCE_CHANGED/);
  assert.throws(() => transform.process(f.source, path.join(repository, 'test/unknown.ts')), /SEMANTIC_SOURCE_CHANGED/);
});

test('rejects a changed compiled file even when the metadata file is unchanged', t => {
  const f = fixture(t), transform = createTransformer(f.options);
  fs.appendFileSync(f.output, '\nthrow Error("altered fixture");');
  assert.throws(() => transform.process(f.source, f.sourceFile), /SEMANTIC_OUTPUT_CHANGED/);
});

test('rejects changed metadata and a missing external hash pin', t => {
  const f = fixture(t);
  assert.throws(() => createTransformer({ manifest: f.file }), /PINNED_SEMANTIC_CACHE_REQUIRED/);
  fs.appendFileSync(f.file, ' ');
  assert.throws(() => createTransformer(f.options), /SEMANTIC_CACHE_CHANGED/);
});
