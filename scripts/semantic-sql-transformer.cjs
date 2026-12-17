'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const storage = require('./project-storage.cjs');
const workspace = path.resolve(__dirname, '../..');
const repository = path.join(workspace, 'V-INTERN-BE');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function createTransformer(options) {
  const file = storage.resolveProjectPath(workspace, options?.manifest);
  if (fs.statSync(file).size > 4194304 || !/^[a-f0-9]{64}$/.test(options?.sha256 ?? '')) throw Error('PINNED_SEMANTIC_CACHE_REQUIRED');
  const raw = fs.readFileSync(file);
  if (hash(raw) !== options.sha256) throw Error('SEMANTIC_CACHE_CHANGED');
  const manifest = JSON.parse(raw);
  if (manifest.schemaVersion !== 1 || manifest.repository !== repository || !manifest.sources || !manifest.artifacts) throw Error('SEMANTIC_CACHE_INVALID');
  const directory = storage.resolveProjectPath(workspace, manifest.directory);
  if (!directory.startsWith(path.join(workspace, '.runtime') + path.sep)) throw Error('SEMANTIC_CACHE_OUTSIDE_RUNTIME');
  return {
    getCacheKey(source, filename, config) {
      return hash(JSON.stringify([options.sha256, filename, source, config.configString, config.instrument]));
    },
    process(source, filename) {
      const actual = storage.resolveProjectPath(workspace, filename);
      const relative = path.relative(repository, actual).replaceAll('\\', '/');
      if (!/^(src|test)\/.+\.ts$/.test(relative) || !Object.hasOwn(manifest.sources, relative)
        || hash(source) !== manifest.sources[relative]) throw Error('SEMANTIC_SOURCE_CHANGED');
      const emitted = relative.replace(/\.ts$/, '.js');
      if (!Object.hasOwn(manifest.artifacts, emitted)) throw Error('SEMANTIC_OUTPUT_MISSING');
      const target = storage.resolveProjectPath(workspace, path.join(directory, emitted));
      if (fs.statSync(target).size > 8388608) throw Error('SEMANTIC_OUTPUT_OVERSIZED');
      const bytes = fs.readFileSync(target);
      if (hash(bytes) !== manifest.artifacts[emitted]) throw Error('SEMANTIC_OUTPUT_CHANGED');
      // Jest still receives the original filename and supplies the original __dirname.
      return { code: bytes.toString('utf8') };
    },
  };
}
module.exports = { createTransformer };
