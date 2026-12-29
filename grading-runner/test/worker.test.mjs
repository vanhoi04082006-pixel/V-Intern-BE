import { test } from "node:test";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { runGrade, downloadArchive } from "../docker-worker.mjs";

const suite = {
  runtimeImage: `app@sha256:${"a".repeat(64)}`,
  testerImage: `tester@sha256:${"b".repeat(64)}`,
  command: ["node", "/runner/launch.mjs"],
  checks: [{ kind: "http" }, { kind: "browser" }],
};
test('published starter checks use only the sealed fixture in a separate container', async () => {
  const files = Object.fromEntries(['data/sample.json', 'demo.cjs', 'src/model.cjs', 'test/acceptance.test.cjs']
    .map((name) => [name, 'operator fixture']));
  const checks = [
    { name: 'starter demo', kind: 'published-starter', command: 'demo' },
    { name: 'student module', kind: 'http' },
    { name: 'starter unfinished', kind: 'published-starter', command: 'unfinished' },
    { name: 'starter tests', kind: 'published-starter', command: 'tests' },
    { name: 'submitted commands', kind: 'submitted-mini-command', command: 'completed' },
  ];
  const input = { ...suite, templateCode: 'MINI-TASKS-V1', command: ['node', '/runner/launch.mjs', 'mini-module'],
    checks, publishedStarter: { version: 2, files } };
  const report = await runGrade({}, input, async (args, options) => {
    if (args.includes('--entrypoint') && args.includes('--mount')) {
      assert.equal(args[args.indexOf('--network') + 1], 'none');
      assert.equal(options.input, undefined);
      return JSON.stringify({ completed: true });
    }
    if (args.includes('--entrypoint')) {
      assert.equal(args[args.indexOf('--network') + 1], 'none');
      assert.ok(!args.includes('--mount'));
      assert.deepEqual(JSON.parse(options.input), files);
      return JSON.stringify({ demo: true, unfinished: false, tests: true });
    }
    if (args.includes('--detach')) assert.equal(options.input, undefined);
    if (args.includes('--interactive')) {
      assert.deepEqual(JSON.parse(options.input).checks, [checks[1]]);
      return JSON.stringify({ results: [{ passed: true }] });
    }
    return '';
  }, async () => Buffer.from('student archive'));
  assert.equal(report.passed, 4);
  assert.deepEqual(report.failedChecks, ['starter unfinished']);
  assert.deepEqual(report.checks.map(check => check.passed), [true, true, false, true, true]);
  await assert.rejects(runGrade({}, {
    ...input,
    publishedStarter: { version: 2, files: { ...files, '../submission.js': 'outside' } },
  }, undefined, async () => Buffer.from('not reached')), /Invalid published starter contract/);
});
test('verified Vite prerequisites finish in a separate sandbox before a fresh app and protected tester start', async () => {
  const calls = [];
  await runGrade({}, { ...suite, command: ['node', '/runner/launch.mjs', 'vite-verified', 'test/model.test.mjs'] }, async (args, options) => {
    calls.push({ args, options });
    return args.includes('--interactive') ? JSON.stringify({ results: [{ passed: true }, { passed: true }] }) : '';
  }, async () => Buffer.from('archive'));
  const preflight = calls.findIndex(c => c.args.includes('/runner/verify-vite.sh'));
  const app = calls.findIndex(c => c.args.includes('--detach'));
  const tester = calls.findIndex(c => c.args.includes('--interactive'));
  assert.ok(preflight >= 0 && preflight < app && app < tester, 'No app/tester can race the preflight prerequisites');
  assert.ok(!calls[preflight].args.includes('--detach'));
  assert.equal(calls[preflight].args[calls[preflight].args.indexOf('--network') + 1], 'none');
  assert.ok(!calls[preflight].options.input);
  const removed = calls.find(c => c.args[0] === 'rm').args;
  assert.ok(removed.some(arg => arg.startsWith('vi-pre-')), 'Preflight must be included in cleanup');
});
test('archive remains readable by the sandbox UID under service umask 0077', async () => {
  const prior = process.umask(0o077);
  try {
    await runGrade({}, suite, async args => {
      if (args.includes('--detach')) {
        const mount = args[args.indexOf('--mount') + 1];
        const archive = mount.match(/src=(.*),dst=/)[1];
        const mode = (await stat(archive)).mode;
        assert.equal(mode & 0o444, 0o444, 'The sandbox UID needs read access to the public source archive.');
        assert.equal(mode & 0o222, 0, 'The archive must stay read-only.');
      }
      return args.includes('--interactive') ? JSON.stringify({ results: [{ passed: true }, { passed: true }] }) : '';
    }, async () => Buffer.from('public archive fixture'));
  } finally { process.umask(prior); }
});
test("student and tests use separate restricted containers; no credentials or tests reach student", async () => {
  const calls = [];
  const report = await runGrade(
    {},
    suite,
    async (args, options) => {
      calls.push({ args, options });
      return args.includes("--interactive")
        ? JSON.stringify({ results: [{ passed: true }, { passed: false }] })
        : "";
    },
    async () => Buffer.from("opaque archive"),
  );
  assert.deepEqual(report, { passed: 1, failed: 1, failedChecks: ["Check 2"], checks: [{ name: 'Check 1', passed: true }, { name: 'Check 2', passed: false }] });
  const student = calls.find((c) => c.args.includes("--detach"));
  const tester = calls.find((c) => c.args.includes("--interactive"));
  assert.equal(student.args[student.args.indexOf("--network") + 1], "none");
  assert.equal(
    tester.args[tester.args.indexOf("--network") + 1],
    `container:${student.args[student.args.indexOf("--name") + 1]}`,
  );
  assert.ok(!student.options.input);
  assert.ok(!tester.args.includes("--mount"));
  assert.equal(JSON.parse(tester.options.input).checks.length, 2);
  assert.ok(
    calls.some((c) => c.args[0] === "rm" && c.args.includes("--force")),
  );
  assert.ok(!calls.some((c) => c.args[0] === "network"));
});
test("timeout still removes both containers, does not return pass", async () => {
  const calls = [];
  await assert.rejects(
    runGrade(
      {},
      suite,
      async (args) => {
        calls.push(args);
        if (args.includes("--interactive")) throw Error("timeout");
        return "";
      },
      async () => Buffer.from("archive"),
    ),
    /timeout/,
  );
  assert.ok(calls.some((c) => c[0] === "rm"));
  assert.ok(calls.some((c) => c[0] === "ps"));
});
test("downloads only fixed GitHub codeload commit URL without redirects", async () => {
  await downloadArchive(
    { repository: "https://github.com/teacher/class", headSha: "a".repeat(40) },
    async (url, options) => {
      assert.equal(
        url,
        `https://codeload.github.com/teacher/class/tar.gz/${"a".repeat(40)}`,
      );
      assert.equal(options.redirect, "error");
      return new Response("archive");
    },
  );
});

test("rejects oversized archives instead of extracting on the host", async () => {
  await assert.rejects(
    downloadArchive(
      {
        repository: "https://github.com/teacher/class",
        headSha: "a".repeat(40),
      },
      async () => new Response(new Uint8Array(20 * 1024 * 1024 + 1)),
    ),
    /exceeds limit/,
  );
});

test("cleanup failure cannot produce a successful signed result", async () => {
  await assert.rejects(
    runGrade(
      {},
      suite,
      async (args) => {
        if (args[0] === "ps") return "orphaned-container-id";
        return args.includes("--interactive")
          ? JSON.stringify({ results: [{ passed: true }, { passed: true }] })
          : "";
      },
      async () => Buffer.from("archive"),
    ),
    /cleanup failed/,
  );
});
