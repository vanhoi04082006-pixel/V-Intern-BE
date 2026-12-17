import { accessFixture } from "./support/repository-access-fixture";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import source from "../src/database/data-source";
import { RepositoryAccessQueue } from "../src/github/repository-access.queue";
import { CreateRepositoryAccessAttempts1796374800000 } from '../src/database/migrations/1796374800000-CreateRepositoryAccessAttempts';
let db: DataSource, queue: RepositoryAccessQueue;
beforeAll(async () => {
  const database = process.env.E2E_DB_NAME ?? "";
  if (
    source.options.type !== "mssql" ||
    !/^VIntern_E2E_CI_\d+_\d+$/.test(database)
  )
    throw Error("Disposable SQL only");
  db = new DataSource({ ...source.options, database });
  await db.initialize();
  queue = new RepositoryAccessQueue(db);
}, 120000);
afterAll(async () => {
  if (db?.isInitialized) await db.destroy();
});
it('round-trips unused attempt metadata transactionally without changing domain jobs',async()=>{
 const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();try{const migration=new CreateRepositoryAccessAttempts1796374800000();await migration.down(runner);await migration.up(runner);await runner.commitTransaction();}catch(error){await runner.rollbackTransaction();throw error;}finally{await runner.release();}
});

it("leases one job under concurrent claims without duplicate processing", async () => {
  const f = await accessFixture(db),
    claims = await Promise.all([
      queue.claim(f.sessionId),
      queue.claim(f.sessionId),
    ]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect(claims.find(Boolean)!.attempts).toBe(1);
});
it("claims when a pooled SQL connection retains SERIALIZABLE isolation", async () => {
  const f = await accessFixture(db),
    runner = db.createQueryRunner();
  await runner.connect();
  await runner.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
  const read = jest
    .spyOn(db, "query")
    .mockImplementationOnce((sql, params) =>
      runner.query(
        "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;\n" + sql,
        params,
      ),
    );
  try {
    expect((await queue.claim(f.sessionId))?.id.toLowerCase()).toBe(f.jobId);
  } finally {
    read.mockRestore();
    await runner.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await runner.release();
  }
});
it('renews only the exact live job/member lease and never revives expired or stolen ownership',async()=>{
  const f=await accessFixture(db),job=await queue.claim(f.sessionId);expect(job).not.toBeNull();
  expect(await queue.memberLease(job!)).toBe(true);
  await db.query('UPDATE repository_access_jobs SET leaseUntil=DATEADD(second,45,SYSUTCDATETIME()) WHERE id=@0',[job!.id]);
  await db.query('UPDATE session_repo_members SET leaseUntil=DATEADD(second,45,SYSUTCDATETIME()) WHERE sessionId=@0 AND userId=@1',[job!.sessionId,job!.userId]);
  expect(await queue.renew(job!)).toBe(true);
  const [renewed]=await db.query('SELECT DATEDIFF(second,SYSUTCDATETIME(),j.leaseUntil) jobSeconds,DATEDIFF(second,SYSUTCDATETIME(),m.leaseUntil) memberSeconds FROM repository_access_jobs j JOIN session_repo_members m ON m.sessionId=j.sessionId AND m.userId=j.userId WHERE j.id=@0',[job!.id]);expect(renewed.jobSeconds).toBeGreaterThan(270);expect(renewed.memberSeconds).toBeGreaterThan(270);
  await db.query('UPDATE session_repo_members SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE sessionId=@0 AND userId=@1',[job!.sessionId,job!.userId]);expect(await queue.renew(job!)).toBe(false);
  await db.query('UPDATE repository_access_jobs SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[job!.id]);expect(await queue.renew(job!)).toBe(false);
  await db.query('UPDATE repository_access_jobs SET leaseUntil=DATEADD(minute,5,SYSUTCDATETIME()),leaseToken=NEWID() WHERE id=@0',[job!.id]);expect(await queue.renew(job!)).toBe(false);
});
it("rejects a lost lease and completes an owned job idempotently with one audit", async () => {
  const f = await accessFixture(db),
    job = (await queue.claim(f.sessionId))!;
  expect(
    await queue.finish({ ...job, leaseToken: randomUUID() }, "done", null, {
      kind: "absent",
    }),
  ).toBe(false);
  expect(await queue.finish(job, "done", null, { kind: "absent" })).toBe(true);
  expect(await queue.finish(job, "done", null, { kind: "absent" })).toBe(false);
  expect(
    await db.query(
      "SELECT id FROM audit_logs WHERE targetId=@0 AND action='github.repository_access.done'",
      [f.jobId],
    ),
  ).toHaveLength(1);
});
it("recovers an expired job and respects an in-flight invitation member lease", async () => {
  const f = await accessFixture(db),
    first = (await queue.claim(f.sessionId))!;
  await db.query(
    "UPDATE repository_access_jobs SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0",
    [f.jobId],
  );
  const next = (await queue.claim(f.sessionId))!;
  expect(next.leaseToken).not.toBe(first.leaseToken);
  await db.query(
    "INSERT INTO session_repo_members(sessionId,userId,status,leaseToken,leaseUntil) VALUES(@0,@1,'pending',@2,DATEADD(minute,2,SYSUTCDATETIME()))",
    [f.sessionId, f.target, first.leaseToken],
  );
  expect(await queue.memberLease(next)).toBe(false);
  await db.query(
    "UPDATE session_repo_members SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE sessionId=@0",
    [f.sessionId],
  );
  expect(await queue.memberLease(next)).toBe(true);
  await queue.releaseMember(first);
  expect(await queue.stillOwned(next)).toBe(true);
  expect(await queue.stillOwned(first)).toBe(false);
});
it("waits for user action without consuming retries and deduplicates staff attention", async () => {
  const f = await accessFixture(db);
  for (let i = 0; i < 2; i++) {
    const job = (await queue.claim(f.sessionId))!;
    await queue.finish(
      job,
      "waiting_user",
      "GITHUB_RECONNECT_REQUIRED",
      { kind: "connection_required" },
      0,
      true,
    );
  }
  expect(
    (
      await db.query(
        "SELECT attempts FROM repository_access_jobs WHERE id=@0",
        [f.jobId],
      )
    )[0].attempts,
  ).toBe(0);
  expect(
    await db.query(
      "SELECT id FROM notifications WHERE userId=@0 AND type='github.repository_access_attention'",
      [f.teacher],
    ),
  ).toHaveLength(1);
});
it("rolls completion back on an audit failure, retaining the lease for a safe retry", async () => {
  const f = await accessFixture(db),
    job = (await queue.claim(f.sessionId))!;
  await db.query(
    "CREATE TRIGGER dbo.access_audit_failure ON audit_logs AFTER INSERT AS BEGIN THROW 50001,'Synthetic audit failure',1; END",
  );
  try {
    await expect(
      queue.finish(job, "done", null, { kind: "absent" }),
    ).rejects.toBeDefined();
  } finally {
    await db.query("DROP TRIGGER dbo.access_audit_failure");
  }
  expect(
    (
      await db.query("SELECT status FROM repository_access_jobs WHERE id=@0", [
        f.jobId,
      ])
    )[0].status,
  ).toBe("leased");
  expect((await db.query('SELECT status FROM repository_access_attempts WHERE jobId=@0',[f.jobId]))[0].status).toBe('leased');
  expect(await queue.finish(job, "done", null, { kind: "absent" })).toBe(true);
});
it('persists each real domain attempt, interruption and outcome while fencing stale completion',async()=>{
 const f=await accessFixture(db),first=(await queue.claim(f.sessionId))!;
 const [receipt]=await db.query('SELECT id,leaseToken,status,startedAt,completedAt,legacyObservation FROM repository_access_attempts WHERE jobId=@0',[f.jobId]);expect(receipt.status).toBe('leased');expect(receipt.startedAt).toBeInstanceOf(Date);expect(receipt.completedAt).toBeNull();expect(receipt.legacyObservation).toBe(false);expect(receipt.id.toLowerCase()).not.toBe(first.leaseToken.toLowerCase());
 expect(await queue.finish(first,'retry','GITHUB_API_UNAVAILABLE',{kind:'remote_retry'},0)).toBe(true);
 const second=(await queue.claim(f.sessionId))!;await db.query('UPDATE repository_access_jobs SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[f.jobId]);
 const third=(await queue.claim(f.sessionId))!;expect(await queue.finish(second,'done',null,{kind:'stale_must_not_persist'})).toBe(false);expect(await queue.finish(third,'done',null,{kind:'absent'})).toBe(true);
 const history=await db.query('SELECT attempt,status,errorCode,outcomeKind,startedAt,completedAt FROM repository_access_attempts WHERE jobId=@0 ORDER BY attempt',[f.jobId]);expect(history).toHaveLength(3);expect(history.map((row:{status:string})=>row.status)).toEqual(['retry','interrupted','done']);expect(history[1].errorCode).toBe('LEASE_EXPIRED');expect(history[2].outcomeKind).toBe('absent');expect(history.every((row:{completedAt:unknown})=>row.completedAt instanceof Date)).toBe(true);
});
it('records legacy interruption with an unknown start time and refuses destructive history rollback',async()=>{
 const f=await accessFixture(db),legacy=randomUUID();await db.query("UPDATE repository_access_jobs SET status='leased',attempts=3,leaseToken=@1,leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0",[f.jobId,legacy]);
 const claimed=await queue.claim(f.sessionId);expect(claimed?.attempts).toBe(4);
 const [old]=await db.query('SELECT attempt,status,startedAt,completedAt,legacyObservation FROM repository_access_attempts WHERE jobId=@0 AND leaseToken=@1',[f.jobId,legacy]);expect(old).toMatchObject({attempt:3,status:'interrupted',startedAt:null,legacyObservation:true});expect(old.completedAt).toBeInstanceOf(Date);
 const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();try{await expect(new CreateRepositoryAccessAttempts1796374800000().down(runner)).rejects.toThrow('Preserve repository attempt history');}finally{await runner.rollbackTransaction();await runner.release();}
});
