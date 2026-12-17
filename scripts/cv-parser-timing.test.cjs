'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const JSZip = require('jszip');
const PDFDocument = require('pdfkit');

const parser = path.join(__dirname, 'extract-cv.cjs');
const expectedStages = ['scriptStartMs', 'decodeMs', 'pdfImportMs', 'pdfOpenMs', 'pdfExtractAndCloseMs', 'serializeMs'];

function fixture() {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument();
    const chunks = [];
    document.on('data', chunk => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.text('SYNTHETIC QUALIFICATION ONLY. Frontend sample: React, TypeScript, testing, Git and API integration. No personal data.');
    document.end();
  });
}

function runParser(input, flags = []) {
  const env = Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TMPDIR', 'TEMP', 'TMP']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const started = performance.now();
  const result = spawnSync(process.execPath, ['--max-old-space-size=128', parser, ...flags], {
    env, input, timeout: 5000, maxBuffer: 131072, encoding: 'utf8', windowsHide: true,
  });
  return { ...result, roundTripMs: performance.now() - started };
}

test('synthetic PDF diagnostics separate imports, document opening and extraction without changing the parser response', async t => {
  const bytes = await fixture();
  const input = JSON.stringify({ format: 'pdf', countPages: false, bytes: bytes.toString('base64') });
  const ordinary = runParser(input);
  const measured = runParser(input, ['--qualification-timing']);
  assert.ifError(ordinary.error);
  assert.ifError(measured.error);
  assert.equal(ordinary.status, 0);
  assert.equal(measured.status, 0);
  assert.equal(measured.stdout, ordinary.stdout);
  assert.match(JSON.parse(measured.stdout)[0].text, /SYNTHETIC QUALIFICATION ONLY/);
  assert.doesNotMatch(ordinary.stderr, /CV_PARSER_TIMING_V1/);
  const rows = measured.stderr.split(/\r?\n/).filter(line => line.startsWith('CV_PARSER_TIMING_V1 '));
  assert.equal(rows.length, 1);
  const timings = JSON.parse(rows[0].slice('CV_PARSER_TIMING_V1 '.length));
  assert.deepEqual(Object.keys(timings).sort(), [...expectedStages].sort());
  for (const value of Object.values(timings)) assert.ok(Number.isFinite(value) && value >= 0 && value <= measured.roundTripMs);
  t.diagnostic(JSON.stringify({ scope: 'one synthetic PDF, one measured fresh parser process', ...timings, roundTripMs: measured.roundTripMs }));
});

test('a parser failure emits no timing record or parsed output', () => {
  const failed = runParser('{malformed json', ['--qualification-timing']);
  assert.ifError(failed.error);
  assert.equal(failed.status, 2);
  assert.equal(failed.stdout, '');
  assert.doesNotMatch(failed.stderr, /CV_PARSER_TIMING_V1/);
});

test('DOCX still loads its parser and reads the synthetic paragraph', async () => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/document.xml', '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>Synthetic DOCX</w:t></w:r></w:p></w:body></w:document>');
  const bytes = await zip.generateAsync({ type: 'base64' });
  const result = runParser(JSON.stringify({ format: 'docx', bytes }), ['--qualification-timing']);
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), [{ ref: 'paragraph:1', text: 'Synthetic DOCX' }]);
  const row = result.stderr.split(/\r?\n/).find(line => line.startsWith('CV_PARSER_TIMING_V1 '));
  assert.ok(row);
  const timings = JSON.parse(row.slice('CV_PARSER_TIMING_V1 '.length));
  assert.ok(Number.isFinite(timings.docxImportsMs) && timings.docxImportsMs >= 0);
  assert.equal(Object.hasOwn(timings, 'pdfImportMs'), false);
});
