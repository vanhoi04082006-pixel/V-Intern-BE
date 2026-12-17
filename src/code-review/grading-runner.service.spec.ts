import { ConfigService } from "@nestjs/config";
import { createHash, createHmac } from "crypto";
import { GradingRunnerService } from "./grading-runner.service";

describe("Trusted grading result request binding", () => {
  const signingKey = "synthetic-runner-signing-key";
  const suiteDigest = "d".repeat(64);
  const input = {
    repository: "https://github.com/teacher/course",
    headSha: "a".repeat(40),
    baseSha: "b".repeat(40),
    templateCode: "web-app",
    taskId: "task-one",
    taskSpecHash: "f".repeat(64),
  };
  let fetchMock: jest.SpyInstance;

  function runner(overrides: Record<string, string> = {}) {
    const values: Record<string, string> = {
      GRADING_RUNNER_URL: "https://runner.example.test/grade",
      GRADING_RUNNER_TOKEN: "synthetic-runner-token",
      GRADING_RUNNER_SIGNING_KEY: signingKey,
      GRADING_SUITES_JSON: JSON.stringify({
        "web-app:task-one": { id: "trusted-suite", digest: suiteDigest },
      }),
      NODE_ENV: "test",
      ...overrides,
    };
    return new GradingRunnerService({
      get: (key: string) => values[key],
    } as ConfigService);
  }
  function requestHash(body: Record<string, unknown>) {
    const bound = { ...body };
    delete bound.requestHash;
    return createHash("sha256").update(JSON.stringify(bound)).digest("hex");
  }
  function signedResponse(
    body: Record<string, unknown>,
    hash: string | undefined,
    details: Record<string, unknown> = {},
  ) {
    const payload = {
      headSha: body.headSha,
      suiteId: body.suiteId,
      suiteDigest: body.suiteDigest,
      status: "completed",
      passed: 5,
      failed: 0,
      summary: "Trusted tests passed.",
      ...(hash === undefined ? {} : { requestHash: hash }),
      ...details,
    };
    const signature = createHmac("sha256", signingKey)
      .update(JSON.stringify(payload))
      .digest("hex");
    return new Response(JSON.stringify({ payload, signature }), {
      status: 200,
    });
  }
  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, "fetch");
  });

  it("does not apply a template-wide suite to an arbitrary task", async () => {
    const service = runner({
      GRADING_SUITES_JSON: JSON.stringify({
        "web-app": { id: "whole-project", digest: suiteDigest },
      }),
    });
    expect((await service.grade(input)).status).toBe("not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  afterEach(() => {
    fetchMock.mockRestore();
  });
  it('does not dispatch a protected-runner POST when cancellation is already known', async () => {
    fetchMock.mockRejectedValue(new Error('PRIVATE_SHOULD_NOT_DISPATCH'));
    const controller=new AbortController();controller.abort(new Error('PRIVATE_CANCEL_REASON'));
    const result=await runner().grade(input,controller.signal);
    expect(result).toMatchObject({status:'failed',passed:0,failed:0});
    expect(fetchMock).not.toHaveBeenCalled();expect(JSON.stringify(result)).not.toContain('PRIVATE_');
  });
  it('propagates in-flight cancellation to the transport without treating interruption as failed business tests', async () => {
    const controller=new AbortController();let observed:AbortSignal|null|undefined;
    fetchMock.mockImplementation((_url:unknown,init:RequestInit)=>new Promise((_resolve,reject)=>{
      observed=init.signal;init.signal?.addEventListener('abort',()=>reject(new Error('PRIVATE_RUNNER_DISCONNECTED')),{once:true});
    }));
    const pending=runner().grade(input,controller.signal);controller.abort();const result=await pending;
    expect(observed?.aborted).toBe(true);expect(result).toMatchObject({status:'failed',passed:0,failed:0});
    expect(JSON.stringify(result)).not.toContain('PRIVATE_');
  });

  it("accepts a signed result bound to the complete request, including a fresh nonce", async () => {
    fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body).toMatchObject({
        ...input,
        suiteId: "trusted-suite",
        suiteDigest,
      });
      expect(typeof body.nonce).toBe("string");
      expect(String(body.nonce).length).toBeGreaterThanOrEqual(16);
      expect(body.requestHash).toBe(requestHash(body));
      return signedResponse(body, requestHash(body));
    });

    await expect(runner().grade(input)).resolves.toMatchObject({
      status: "completed",
      passed: 5,
      failed: 0,
    });
  });

  it("normalizes SQL UUID casing consistently before suite lookup and signing", async () => {
    fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body.taskId).toBe("task-one");
      return signedResponse(body, requestHash(body));
    });
    expect(
      (await runner().grade({ ...input, taskId: "TASK-ONE" })).status,
    ).toBe("completed");
  });

  it('accepts signed timing, deterministic score and individual trusted checks', async () => {
    const details = { passed: 1, failed: 1, executionTimeMs: 1234, score: 50, checks: [
      { name: 'Valid input', passed: true, log: 'Verified.' }, { name: 'Empty input rejected', passed: false, log: 'Expected rejection missing.' },
    ] };
    fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) => { const body = JSON.parse(String(init.body)); return signedResponse(body, requestHash(body), details); });
    expect(await runner().grade(input)).toMatchObject({ status: 'completed', ...details });
  });

  it.each([
    { executionTimeMs: -1 }, { executionTimeMs: 999999 },
    { executionTimeMs: 10, score: 101, checks: [] },
    { executionTimeMs: 10, score: 100, checks: [{ name: 'Fake', passed: true, log: 'Claimed five checks but only one supplied.' }] },
    { passed: 0, failed: 0 },
  ])('rejects even correctly signed inconsistent execution details: %o', details => {
    fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) => { const body = JSON.parse(String(init.body)); return signedResponse(body, requestHash(body), details); });
    return expect(runner().grade(input)).resolves.toMatchObject({ status: 'failed' });
  });

  it.each([
    ["repository", "https://github.com/another/course"],
    ["baseSha", "c".repeat(40)],
    ["templateCode", "another-template"],
    ["nonce", "nonce-from-another-request"],
    ["taskId", "task-two"],
    ["taskSpecHash", "0".repeat(64)],
  ])(
    "rejects a correctly signed result for another %s",
    async (field, value) => {
      fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return signedResponse(body, requestHash({ ...body, [field]: value }));
      });

      await expect(runner().grade(input)).resolves.toMatchObject({
        status: "failed",
        passed: 0,
        failed: 0,
      });
    },
  );

  it("rejects signed legacy results that omit the request hash", async () => {
    fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) =>
      signedResponse(
        JSON.parse(String(init.body)) as Record<string, unknown>,
        undefined,
      ),
    );

    await expect(runner().grade(input)).resolves.toMatchObject({
      status: "failed",
      passed: 0,
      failed: 0,
    });
  });

  it("rejects replay of a valid result from a previous request for the same commit", async () => {
    const requests: Record<string, unknown>[] = [];
    let replay: { body: Record<string, unknown>; hash: string } | undefined;
    fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      requests.push(body);
      replay ??= { body, hash: requestHash(body) };
      return signedResponse(replay.body, replay.hash);
    });
    const service = runner();

    expect((await service.grade(input)).status).toBe("completed");
    expect((await service.grade(input)).status).toBe("failed");
    expect(requests[0].nonce).not.toEqual(requests[1].nonce);
  });
});
