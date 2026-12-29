import { spawn } from "node:child_process";
import { chmod, mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sandboxArgs, validateCounts } from "./policy.mjs";
import {
  publishedStarterChecks, submittedMiniChecks, verifyPublishedStarter, verifySubmittedMiniCommands,
} from './published-starter.mjs';

export function docker(args, { timeout = 85000, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "",
      size = 0,
      timer;
    const stop = (error) => {
      child.kill("SIGKILL");
      reject(error);
    };
    timer = setTimeout(
      () => stop(Error("Container deadline exceeded")),
      timeout,
    );
    child.on("error", reject);
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data) => {
        size += data.length;
        if (size > 64000) stop(Error("Container output exceeded limit"));
        else output += data.toString();
      });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output.trim());
      else reject(Error("Container execution failed"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export async function downloadArchive(request, fetcher = fetch) {
  const [, owner, repository] = new URL(request.repository).pathname.split("/");
  const response = await fetcher(
    `https://codeload.github.com/${owner}/${repository}/tar.gz/${request.headSha}`,
    {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok || !response.body) throw Error("Commit archive unavailable");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 20 * 1024 * 1024) {
      await response.body.cancel().catch(() => {});
      throw Error("Source archive exceeds limit");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function runGrade(
  request,
  suite,
  execute = docker,
  archive = downloadArchive,
) {
  // Resolve once; only this freshly-created opaque archive directory is writable by the service.
  const root = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(root, "vintern-grade-"));
  const suffix = randomUUID(),
    preflight = `vi-pre-${suffix}`,
    app = `vi-app-${suffix}`,
    tester = `vi-test-${suffix}`;
  let executionStarted = false;
  const submittedPreflight = 'vi-pre-' + suffix + '-submitted';
  try {
    const starterChecks = publishedStarterChecks(suite);
    const commandChecks = submittedMiniChecks(suite);
    const submissionChecks = suite.checks.filter(check => check?.kind !== 'published-starter' &&
      check?.kind !== 'submitted-mini-command');
    const source = path.join(directory, "source.tar.gz");
    await writeFile(source, await archive(request), { mode: 0o444 });
    // systemd UMask=0077 masks create-mode bits; the different sandbox UID
    // must still read this public archive through its read-only bind mount.
    await chmod(source, 0o444);
    // A loopback-only namespace has no bridge, host gateway or outbound route.
    executionStarted = true;
    const deadline = Date.now() + 110000;
    let starterResults;
    let commandResults;
    if (starterChecks.length) {
      const baseline = await execute([
        ...sandboxArgs(preflight, 'none', suite.runtimeImage),
        '--rm', '--interactive', '--entrypoint', 'node', suite.runtimeImage, '-e', verifyPublishedStarter,
      ], { input: JSON.stringify(suite.publishedStarter.files), timeout: 19000 });
      starterResults = JSON.parse(baseline);
      if (starterChecks.some(check => typeof starterResults?.[check.command] !== 'boolean')) {
        throw Error('Invalid published starter results');
      }
    }
    if (commandChecks.length) {
      const raw = await execute([
        ...sandboxArgs(submittedPreflight, 'none', suite.runtimeImage),
        '--rm', '--mount', 'type=bind,src=' + source + ',dst=/submission/source.tar.gz,readonly',
        '--entrypoint', 'node', suite.runtimeImage, '-e', verifySubmittedMiniCommands,
      ], { timeout: 24000 });
      commandResults = JSON.parse(raw);
      if (commandChecks.some(check => typeof commandResults?.[check.command] !== 'boolean')) {
        throw Error('Invalid submitted mini command results');
      }
    }
    if (suite.command[0] === 'node' && suite.command[1] === '/runner/launch.mjs' && suite.command[2] === 'vite-verified') {
      if (typeof suite.command[3] !== 'string') throw Error('Verified Vite requires a reviewed test entry');
      await execute([
        ...sandboxArgs(preflight, 'none', suite.runtimeImage),
        '--mount', `type=bind,src=${source},dst=/submission/source.tar.gz,readonly`,
        '--entrypoint', '/bin/sh', suite.runtimeImage, '/runner/verify-vite.sh', suite.command[3],
      ], { timeout: 45000 });
    }
    await execute(
      [
        ...sandboxArgs(app, "none", suite.runtimeImage),
        "--detach",
        "--mount",
        `type=bind,src=${source},dst=/submission/source.tar.gz,readonly`,
        suite.runtimeImage,
        ...suite.command,
      ],
      { timeout: 5000 },
    );
    const output = await execute(
      [
        ...sandboxArgs(tester, `container:${app}`, suite.testerImage),
        "--interactive",
        suite.testerImage,
        "node",
        "/runner/tester.mjs",
      ],
      {
        input: JSON.stringify({ checks: submissionChecks }),
        timeout: Math.max(1, Math.min(85000, deadline - Date.now())),
      },
    );
    const report = JSON.parse(output);
    validateCounts(report, submissionChecks.length);
    if (starterResults || commandResults) {
      let submissionIndex = 0;
      report.results = suite.checks.map(check => {
        if (check.kind === 'published-starter') return { passed: starterResults[check.command] };
        if (check.kind === 'submitted-mini-command') return { passed: commandResults[check.command] };
        return report.results[submissionIndex++];
      });
    }
    return {
      ...validateCounts(report, suite.checks.length),
      checks: report.results.map((r, i) => ({ name: String(suite.checks[i].name ?? `Check ${i + 1}`).slice(0, 120), passed: r.passed })),
      failedChecks: report.results.flatMap((r, i) =>
        r.passed
          ? []
          : [String(suite.checks[i].name ?? `Check ${i + 1}`).slice(0, 120)],
      ),
    };
  } finally {
    // Fixed generated names only. Kill before removing files, including timeout/startup failure paths.
    try {
      if (executionStarted) {
        await execute(["rm", "--force", tester, app, preflight, submittedPreflight], { timeout: 5000 }).catch(
          () => {},
        );
        const remaining = await execute(
          [
            "ps",
            "--all",
            "--quiet",
            "--filter",
            `name=^/(vi-pre-${suffix}(-submitted)?|vi-app-${suffix}|vi-test-${suffix})$`,
          ],
          { timeout: 5000 },
        );
        if (remaining) throw Error("Container cleanup failed");
      }
    } finally {
      const resolved = await realpath(directory);
      if (
        path.dirname(resolved) !== root ||
        !path.basename(resolved).startsWith("vintern-grade-")
      )
        throw Error("Unsafe cleanup path");
      await rm(resolved, { recursive: true, force: true });
    }
  }
}
