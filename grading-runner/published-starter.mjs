const paths = ['data/sample.json', 'demo.cjs', 'src/model.cjs', 'test/acceptance.test.cjs'];

export const starterCommands = Object.freeze({
  demo: ['demo.cjs'],
  unfinished: ['demo.cjs', '--run'],
  tests: ['--test', 'test/acceptance.test.cjs'],
});

export function submittedMiniChecks(suite) {
  const checks = suite.checks.filter(check => check?.kind === 'submitted-mini-command');
  if (checks.length && (suite.templateCode !== 'MINI-TASKS-V1' ||
      suite.command.join(' ') !== 'node /runner/launch.mjs mini-module' ||
      new Set(checks.map(check => check.command)).size !== checks.length ||
      checks.some(check => !['demo', 'completed', 'tests'].includes(check.command)))) {
    throw Error('Invalid submitted mini command contract');
  }
  return checks;
}

export function publishedStarterChecks(suite) {
  const checks = suite.checks.filter(check => check?.kind === 'published-starter');
  if (!checks.length && suite.publishedStarter === undefined) return checks;
  const starter = suite.publishedStarter;
  if (suite.templateCode !== 'MINI-TASKS-V1' || suite.command.join(' ') !== 'node /runner/launch.mjs mini-module' ||
      !starter || starter.version !== 2 ||
      !starter.files || typeof starter.files !== 'object' || Array.isArray(starter.files) ||
      Object.keys(starter.files).length !== paths.length ||
      paths.some(file => !Object.hasOwn(starter.files, file) ||
        typeof starter.files[file] !== 'string' || starter.files[file].length < 1 ||
        Buffer.byteLength(starter.files[file]) > 12000) ||
      checks.length !== Object.keys(starterCommands).length ||
      new Set(checks.map(check => check.command)).size !== checks.length ||
      checks.some(check => !Object.hasOwn(starterCommands, check.command))) {
    throw Error('Invalid published starter contract');
  }
  return checks;
}

// This program runs from the checked-in worker in a separate networkless container.
// The input is the operator's sealed published starter. The student archive is absent.
export const verifyPublishedStarter = String.raw`
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  const directory = fs.mkdtempSync("/tmp/vintern-published-starter-");
  for (const file of ["data/sample.json", "demo.cjs", "src/model.cjs", "test/acceptance.test.cjs"]) {
    const target = path.join(directory, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, input[file], { flag: "wx" });
  }
  function run(args) {
    return spawnSync(process.execPath, args, {
      cwd: directory, timeout: 4500, maxBuffer: 16000, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: "/tmp", NODE_ENV: "test" },
    });
  }
  const demo = run(["demo.cjs"]);
  const unfinished = run(["demo.cjs", "--run"]);
  const tests = run(["--test", "test/acceptance.test.cjs"]);
  if ([demo, unfinished, tests].some(result => result.error || result.signal)) process.exit(1);
  process.stdout.write(JSON.stringify({
    demo: demo.status === 0 && /"id":\s*"t1"/.test(demo.stdout) && /"status":\s*"todo"/.test(demo.stdout),
    unfinished: unfinished.status === 2 && /TODO: filterTasks/.test(unfinished.stderr),
    tests: tests.status === 1 && /# tests 2\b/.test(tests.stdout) &&
      /# pass 1\b/.test(tests.stdout) && /# fail 1\b/.test(tests.stdout) &&
      /TODO: addTask/.test(tests.stdout),
  }));
`;

// Run commands from the immutable submission with no credentials or network.
export const verifySubmittedMiniCommands = String.raw`
  const { spawnSync } = require("node:child_process");
  const archive = spawnSync("tar", ["-xzf", "/submission/source.tar.gz", "--strip-components=1",
    "--no-same-owner", "--no-same-permissions", "-C", "/work"], { timeout: 6000, maxBuffer: 16000 });
  if (archive.status !== 0) process.exit(1);
  function run(args) {
    const output = spawnSync(process.execPath, args, {
      cwd: "/work", timeout: 5000, maxBuffer: 20000, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: "/tmp", NODE_ENV: "test" },
    });
    if (output.error || output.signal) process.exit(1);
    return output;
  }
  const demo = run(["demo.cjs"]);
  const completed = run(["demo.cjs", "--run"]);
  const tests = run(["--test", "test/acceptance.test.cjs", "test/boundaries.test.cjs"]);
  const testCount = Number(tests.stdout.match(/^# tests (\d+)$/m)?.[1]);
  process.stdout.write(JSON.stringify({
    demo: demo.status === 0 && /"id":\s*"t1"/.test(demo.stdout),
    completed: completed.status === 0 && /"status":\s*"done"/.test(completed.stdout),
    tests: tests.status === 0 && testCount >= 5 && /# fail 0\b/.test(tests.stdout),
  }));
`;
