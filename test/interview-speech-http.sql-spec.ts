import { createServer, request as httpRequest, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AppModule } from '../src/app.module';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { RecruitmentProfile } from '../src/recruitment/entities/recruitment-profile.entity';
import { InterviewSession } from '../src/recruitment/entities/interview-session.entity';
import { MEETING_CONSENT_VERSION } from '../src/recruitment/interview-meeting-policy';
import { DomainWorkers } from '../src/operations/domain-workers.service';
import { InterviewSpeechService } from '../src/recruitment/speech/interview-speech.service';
import { SpeechMediaBudgetGuard } from '../src/recruitment/speech/speech-media-budget.guard';

function audio(value = 100) {
  const bytes = Buffer.alloc(3244); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36);
  bytes.writeUInt32LE(3200, 40); bytes.writeInt16LE(value, 44); return bytes;
}
describe('Owned voice transcription — real HTTP/SQL, synthetic speech protocol endpoint', () => {
  let app: INestApplication, db: DataSource, server: Server, token: string, other: string, user: string, session: InterviewSession, question: string;
  let mode = 'normal', providerCalls = 0, held: ServerResponse[] = [], received: (() => void) | null = null;
  let providerBodies: Buffer[] = [];
  const keys = ['INTERVIEW_MEETING_ENABLED', 'SPEECH_STT_PROVIDER', 'SPEECH_STT_BASE_URL', 'SPEECH_STT_MODEL_LABEL', 'SPEECH_TTS_PROVIDER', 'SPEECH_TTS_BASE_URL', 'SPEECH_TTS_VOICE', 'SPEECH_REQUEST_TIMEOUT_MS'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const api = () => request(app.getHttpServer()), path = () => '/api/v1/recruitment/me/interviews/' + session.id + '/meeting';
  const intent = () => ({ requestId: randomUUID(), questionId: question, kind: 'main', expectedVersion: '1' });
  const upload = (body: Record<string, string>, bytes = audio(), bearer = token) => {
    let call = api().post(path() + '/transcriptions').set('Authorization', 'Bearer ' + bearer);
    for (const [key, value] of Object.entries(body)) call = call.field(key, value);
    return call.attach('audio', bytes, { filename: 'synthetic.wav', contentType: 'audio/wav' });
  };
  async function startApp() {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false }); app.setGlobalPrefix('api/v1'); await app.init(); db = app.get(DataSource);
  }
  async function actor() {
    const id = randomUUID(); await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic speech candidate','unused-no-login','active')", [id, id + '@fixture.invalid']);
    await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='intern'", [id]);
    return { user: id, token: app.get(JwtService).sign({ sub: id, av: 0 }) };
  }
  beforeAll(async () => {
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(process.env.E2E_DB_NAME ?? '') || source.options.type !== 'mssql') throw Error('Fresh owned SQL Server fixture required');
    server = createServer((req, res) => {
      const chunks: Buffer[] = []; req.on('data', chunk => chunks.push(chunk)); req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/health') { res.end('{"status":"ok"}'); return; }
        if (req.url === '/info') { res.end('{"name":"fixture-voice"}'); return; }
        providerBodies.push(Buffer.concat(chunks));
        providerCalls++; if (mode === 'offline') { res.statusCode = 503; res.end('{}'); return; }
        if (req.url === '/synthesize') res.setHeader('Content-Type', 'audio/wav');
        if (mode === 'hold') { held.push(res); received?.(); return; }
        if (req.url === '/synthesize') { res.end(audio()); return; }
        res.end(JSON.stringify({ text: 'Tôi dùng transaction và kiểm tra phiên bản để tránh cập nhật dữ liệu bị mất.' }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    Object.assign(process.env, { INTERVIEW_MEETING_ENABLED: 'true', SPEECH_STT_PROVIDER: 'whispercpp', SPEECH_STT_BASE_URL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
      SPEECH_STT_MODEL_LABEL: 'protocol-fixture-label', SPEECH_TTS_PROVIDER: 'piper_http', SPEECH_TTS_BASE_URL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
      SPEECH_TTS_VOICE: 'fixture-voice', SPEECH_REQUEST_TIMEOUT_MS: '5000' });
    await startApp(); await ensureRbac(db); other = (await actor()).token;
  }, 120000);
  beforeEach(async () => {
    mode = 'normal'; providerCalls = 0; held = []; received = null; providerBodies = [];
    ({ user, token } = await actor());
    const profiles = db.getRepository(RecruitmentProfile), sessions = db.getRepository(InterviewSession);
    const profile = await profiles.save(profiles.create({ userId: user, selectedRole: 'frontend', status: 'interview_in_progress', attemptCount: 2 }));
    session = await sessions.save(sessions.create({ userId: user, profileId: profile.id, roleCode: 'frontend', status: 'in_progress', attemptNumber: 2,
      questionCount: 10, startedAt: new Date(), expiresAt: new Date(Date.now() + 600000) })); question = randomUUID();
    await db.query(`INSERT INTO interview_session_questions(id,sessionId,position,category,promptSnapshot,difficultySnapshot,rubricSnapshot)
      VALUES(@0,@1,1,'technical',N'Bạn kiểm soát cập nhật đồng thời như thế nào?','medium',N'{"private":"PRIVATE_RUBRIC_CANARY"}')`, [question, session.id]);
    await db.query(`INSERT INTO interview_conversation_turns(questionId,sessionId,status,prompt,leaseId,startedAt)
      VALUES(@0,@1,'ready',N'Bạn kiểm soát cập nhật đồng thời như thế nào?',NEWID(),SYSUTCDATETIME())`, [question, session.id]);
    await api().post(path() + '/commands').set('Authorization', 'Bearer ' + token)
      .send({ requestId: randomUUID(), action: 'join', expectedVersion: 0, consentVersion: MEETING_CONSENT_VERSION }).expect(200);
  });
  afterAll(async () => {
    await app?.close(); server?.closeAllConnections(); if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    for (const key of keys) { if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key]; }
  });
  it('requires authentication and ownership and rejects invalid audio before calling the provider', async () => {
    await api().post(path() + '/transcriptions').expect(401);
    await upload(intent(), audio(), other).expect(404);
    await upload(intent(), Buffer.from('invalid-media')).expect(400);
    await upload(intent(), Buffer.alloc(7 * 1024 * 1024)).expect(413); expect(providerCalls).toBe(0);
  });
  it('persists a leased STT job and draft, then confirms through the existing answer authority', async () => {
    const result = await upload(intent()).expect(200);
    expect(result.body).toMatchObject({ jobId: expect.any(String), turn: { id: expect.any(String), transcriptHash: expect.any(String) } });
    const view = await api().get(path()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.speechJob).toMatchObject({ status: 'completed', operation: 'stt', provider: 'whispercpp', observedModel: null, configuredModel: 'protocol-fixture-label' });
    expect(view.body.currentTurn).toMatchObject({ status: 'ready', transcript: 'Tôi dùng transaction và kiểm tra phiên bản để tránh cập nhật dữ liệu bị mất.' });
    await api().post(path() + '/turns/' + result.body.turn.id + '/confirm').set('Authorization', 'Bearer ' + token)
      .send({ expectedVersion: 1, transcriptHash: result.body.turn.transcriptHash }).expect(200);
    const [answers] = await db.query('SELECT COUNT(*) total FROM interview_answers WHERE sessionId=@0', [session.id]); expect(answers.total).toBe(1);
    expect(providerCalls).toBe(1); expect(JSON.stringify(view.body)).not.toContain('PRIVATE_RUBRIC_CANARY');
  });
  it('deduplicates pending and completed uploads without re-inference or duplicate turns', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), body = intent(), first = upload(body).then(value => value);
    let observed = false; await Promise.race([hit.then(() => { observed = true; }), first.then(response => { if (!observed) throw Error('Provider was not reached: HTTP' + response.status); })]);
    await upload(body).expect(409);
    held[0].end(JSON.stringify({ text: 'Một câu trả lời tổng hợp để kiểm thử giao thức.' })); const originalResponse = await first;
    expect(originalResponse.status).toBe(200); const replay = await upload(body).expect(200); expect(replay.body).toEqual(originalResponse.body);
    await upload(body, audio(101)).expect(409); expect(providerCalls).toBe(1);
    const [jobs] = await db.query('SELECT COUNT(*) total FROM interview_speech_jobs WHERE sessionId=@0', [session.id]); expect(jobs.total).toBe(1);
  });
  it('recovers after endpoint availability returns using an explicit new intent, without a rejection', async () => {
    mode = 'offline'; await upload(intent()).expect(503);
    const view = await api().get(path()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.speechJob).toMatchObject({ status: 'failed', errorCode: 'SPEECH_UNAVAILABLE' });
    mode = 'normal'; await upload(intent()).expect(200); expect(providerCalls).toBe(2);
    expect((await db.getRepository(RecruitmentProfile).findOneByOrFail({ userId: user })).attemptCount).toBe(2);
    const [results] = await db.query('SELECT COUNT(*) total FROM recruitment_results WHERE sessionId=@0', [session.id]); expect(results.total).toBe(0);
  });
  it('cancels an active media request on pause and prevents a late transcript mutation', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = upload(intent()).then(value => value);
    let observed = false; await Promise.race([hit.then(() => { observed = true; }), pending.then(response => { if (!observed) throw Error('Provider was not reached: HTTP' + response.status); })]);
    await api().post(path() + '/commands').set('Authorization', 'Bearer ' + token).send({ requestId: randomUUID(), action: 'pause', expectedVersion: 1 }).expect(200);
    const outcome = await pending; expect(outcome.status).toBe(409);
    const view = await api().get(path()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.speechJob.status).toBe('cancelled'); expect(view.body.currentTurn).toBeNull();
    const [answers] = await db.query('SELECT COUNT(*) total FROM interview_answers WHERE sessionId=@0', [session.id]); expect(answers.total).toBe(0);
  });
  it('does not hold admission-count read locks while waiting for the owner transaction', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), body = intent(), first = upload(body).then(value => value);
    await hit;
    const [job] = await db.query('SELECT id FROM interview_speech_jobs WHERE sessionId=@0 AND requestId=@1', [session.id, body.requestId]);
    const owner = db.createQueryRunner(); await owner.startTransaction();
    const workers = app.get(DomainWorkers), boundary = workers.beforeClaim.bind(workers);
    let counted: () => void = () => undefined;
    const countFinished = new Promise<void>(resolve => { counted = resolve; });
    // Observe the real SQL boundary; no query/result/authorization is stubbed.
    const observe = jest.spyOn(workers, 'beforeClaim').mockImplementation(async (em, queue) => { const result = await boundary(em, queue); counted(); return result; });
    let duplicate: Promise<request.Response> | undefined, firstStatus: number | undefined, duplicateStatus: number | undefined;
    try {
      await owner.query('SELECT id FROM users WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [user]);
      duplicate = upload(body).then(value => value); await countFinished;
      // Touch the indexed lease key, as completion/recovery does; a heap-only heartbeat can miss the blocking range lock.
      // The timeout belongs to this exact SQL batch, not a preceding sp_executesql scope.
      await owner.query('SET LOCK_TIMEOUT 1000; UPDATE interview_speech_jobs SET leaseUntil=DATEADD(millisecond,1,leaseUntil) WHERE id=@0', [job.id]);
      await owner.commitTransaction();
    } finally {
      observe.mockRestore(); if (owner.isTransactionActive) await owner.rollbackTransaction();
      await owner.query('SET LOCK_TIMEOUT -1'); await owner.release();
      for (const response of held) if (!response.destroyed) response.end(JSON.stringify({ text: 'Synthetic lock-order transcript.' }));
      firstStatus = (await first).status; duplicateStatus = (await duplicate)?.status;
    }
    expect(firstStatus).toBe(200); expect(duplicateStatus).toBe(409); expect(providerCalls).toBe(1);
  });
  it('does not leave a running lease or dispatch audio when the parent is already cancelled', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(app.get(InterviewSpeechService).transcribe(user, session.id, intent(), { buffer: audio(), mimetype: 'audio/wav' }, controller.signal))
      .rejects.toMatchObject({ status: 409 });
    const [running] = await db.query("SELECT COUNT(*) total FROM interview_speech_jobs WHERE sessionId=@0 AND status='running'", [session.id]);
    expect(running.total).toBe(0); expect(providerCalls).toBe(0);
  });
  it('closes the lease if cancellation arrives between the initial check and registry dispatch', async () => {
    const controller = new AbortController(), workers = app.get(DomainWorkers), originalPoll = workers.canPoll.bind(workers);
    const observe = jest.spyOn(workers, 'canPoll').mockImplementationOnce(async queue => { const ready = await originalPoll(queue); controller.abort(); return ready; });
    try {
      await expect(app.get(InterviewSpeechService).transcribe(user, session.id, intent(), { buffer: audio(), mimetype: 'audio/wav' }, controller.signal))
        .rejects.toMatchObject({ status: 409 });
    } finally { observe.mockRestore(); }
    const [job] = await db.query('SELECT status,completedAt FROM interview_speech_jobs WHERE sessionId=@0', [session.id]);
    expect(job.status).toBe('cancelled'); expect(job.completedAt).toBeInstanceOf(Date); expect(providerCalls).toBe(0);
  });
  it('handles simultaneous fast completions and duplicate uploads without deadlocks or duplicate work', async () => {
    for (let index = 0; index < 4; index++) {
      const body = intent(), results = await Promise.all([upload(body), upload(body)]);
      expect(results.some(response => response.status === 200)).toBe(true);
      expect(results.every(response => [200, 409].includes(response.status))).toBe(true);
    }
    expect(providerCalls).toBe(4);
    const [counts] = await db.query(`SELECT COUNT(*) jobs,(SELECT COUNT(*) FROM interview_answers WHERE sessionId=@0) answers
      FROM interview_speech_jobs WHERE sessionId=@0`, [session.id]); expect(counts).toEqual({ jobs: 4, answers: 0 });
  });
  it('rechecks revoked permission before persisting a late provider result', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = upload(intent()).then(value => value); await hit;
    await db.query('DELETE FROM user_roles WHERE userId=@0', [user]);
    held[0].end(JSON.stringify({ text: 'A result received after permission revocation.' })); expect((await pending).status).toBe(403);
    const [job] = await db.query('SELECT status,errorCode FROM interview_speech_jobs WHERE sessionId=@0', [session.id]);
    expect(job).toEqual({ status: 'failed', errorCode: 'SPEECH_ACCESS_REVOKED' });
    const [turns] = await db.query('SELECT COUNT(*) total FROM interview_meeting_turns WHERE sessionId=@0', [session.id]); expect(turns.total).toBe(0);
  });
  it('fences stale public question content without writing a transcript', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = upload(intent()).then(value => value); await hit;
    await db.query("UPDATE interview_conversation_turns SET prompt=N'Question changed while speech was processing.' WHERE questionId=@0", [question]);
    held[0].end(JSON.stringify({ text: 'A late transcript for the old question.' })); expect((await pending).status).toBe(409);
    const [turns] = await db.query('SELECT COUNT(*) total FROM interview_meeting_turns WHERE sessionId=@0', [session.id]); expect(turns.total).toBe(0);
  });
  it('recovers an expired lease on refresh and cannot publish its later result', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = upload(intent()).then(value => value); await hit;
    await db.query('UPDATE interview_speech_jobs SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE sessionId=@0', [session.id]);
    const view = await api().get(path()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.speechJob).toMatchObject({ status: 'interrupted', errorCode: 'SPEECH_INTERRUPTED' });
    held[0].end(JSON.stringify({ text: 'A result from an expired lease.' })); expect((await pending).status).toBe(409);
    const [job] = await db.query('SELECT status FROM interview_speech_jobs WHERE sessionId=@0', [session.id]); expect(job.status).toBe('interrupted');
    const [turns] = await db.query('SELECT COUNT(*) total FROM interview_meeting_turns WHERE sessionId=@0', [session.id]); expect(turns.total).toBe(0);
  });
  it('does not cancel a current recording when an old successful pause command is replayed', async () => {
    const pause = { requestId: randomUUID(), action: 'pause', expectedVersion: 1 };
    await api().post(path() + '/commands').set('Authorization', 'Bearer ' + token).send(pause).expect(200);
    await api().post(path() + '/commands').set('Authorization', 'Bearer ' + token).send({ requestId: randomUUID(), action: 'resume', expectedVersion: 2 }).expect(200);
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = upload({ ...intent(), expectedVersion: '3' }).then(value => value); await hit;
    await api().post(path() + '/commands').set('Authorization', 'Bearer ' + token).send(pause).expect(200);
    held[0].end(JSON.stringify({ text: 'A current transcript after an old pause acknowledgement.' })); expect((await pending).status).toBe(200);
    const view = await api().get(path()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.meeting).toMatchObject({ status: 'active', version: 3 }); expect(view.body.speechJob.status).toBe('completed');
  });
  it('rolls the draft and successful job acknowledgement back together if completion audit fails', async () => {
    const trigger = 'speech_complete_fault_' + randomUUID().replace(/-/g, '');
    await db.query(`CREATE TRIGGER ${trigger} ON audit_logs AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE action='interview.speech.completed') THROW 51000,'SYNTHETIC_AUDIT_FAILURE',1; END`);
    try { await upload(intent()).expect(503); }
    finally { await db.query(`DROP TRIGGER ${trigger}`); }
    const [job] = await db.query('SELECT status,resultJson,turnId FROM interview_speech_jobs WHERE sessionId=@0', [session.id]);
    expect(job).toEqual({ status: 'failed', resultJson: null, turnId: null });
    const [turns] = await db.query('SELECT COUNT(*) total FROM interview_meeting_turns WHERE sessionId=@0', [session.id]); expect(turns.total).toBe(0);
  });
  it('drains owned speech work on graceful shutdown and restores interruption after Backend reconstruction', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = upload(intent()).then(value => value.status, () => 0); await hit;
    await app.close(); const outcome = await pending; expect([0, 409, 503]).toContain(outcome); await startApp();
    const view = await api().get(path()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.speechJob).toMatchObject({ status: 'interrupted', errorCode: 'SPEECH_INTERRUPTED' }); expect(view.body.currentTurn).toBeNull();
    expect((await db.getRepository(InterviewSession).findOneByOrFail({ id: session.id })).status).toBe('in_progress');
    const [results] = await db.query('SELECT COUNT(*) total FROM recruitment_results WHERE sessionId=@0', [session.id]); expect(results.total).toBe(0);
  });
  const questionIntent = () => ({ requestId: randomUUID(), questionId: question, kind: 'main', expectedVersion: 1 });
  const questionSpeech = (body: object, bearer = token) => api().post(path() + '/question-speech').set('Authorization', 'Bearer ' + bearer).send(body).buffer(true)
    .parse((res, callback) => { const chunks: Buffer[] = []; res.on('data', (chunk: Buffer) => chunks.push(chunk)); res.on('end', () => callback(null, Buffer.concat(chunks))); });
  it('synthesizes only the authorized delivered question and returns bounded binary audio with lease metadata', async () => {
    const response = await questionSpeech(questionIntent()).expect(200).expect('Content-Type', /audio\/wav/);
    expect(Buffer.isBuffer(response.body)).toBe(true); expect(response.body.equals(audio())).toBe(true);
    expect(response.headers['x-speech-job-id']).toMatch(/^[a-f\d-]{36}$/i); expect(response.headers['x-speech-prompt-hash']).toMatch(/^[a-f\d]{64}$/);
    expect(response.headers['x-speech-generation']).toBe('0'); expect(response.headers['x-speech-room-version']).toBe('1');
    expect(JSON.parse(providerBodies[0].toString())).toEqual({ text: 'Bạn kiểm soát cập nhật đồng thời như thế nào?', voice: 'fixture-voice' });
    expect(providerBodies[0].toString()).not.toContain('PRIVATE_RUBRIC_CANARY');
    const view = await api().get(path()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.speechJob).toMatchObject({ operation: 'tts', status: 'completed', observedModel: null, configuredModel: 'fixture-voice' });
    expect(view.body.currentTurn).toBeNull();
  });
  it('requires ownership and rejects arbitrary text, score and model fields on question speech', async () => {
    await api().post(path() + '/question-speech').send(questionIntent()).expect(401);
    await questionSpeech(questionIntent(), other).expect(404);
    for (const extra of [{ text: 'Speak a private answer' }, { model: 'other-model' }, { score: 100 }]) await questionSpeech({ ...questionIntent(), ...extra }).expect(400);
    expect(providerCalls).toBe(0);
  });
  it('never re-synthesizes a completed request after retry or Backend reconstruction', async () => {
    const body = questionIntent(); await questionSpeech(body).expect(200);
    await questionSpeech(body).expect(410); expect(providerCalls).toBe(1);
    await app.close(); await startApp(); await questionSpeech(body).expect(410); expect(providerCalls).toBe(1);
    await questionSpeech(questionIntent()).expect(200); expect(providerCalls).toBe(2);
    const [profile] = await db.query('SELECT attemptCount FROM recruitment_profiles WHERE userId=@0', [user]); expect(profile.attemptCount).toBe(2);
  });
  it('shares the logical concurrency limit between transcription and synthesis without reserving a rejected draft', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = questionSpeech(questionIntent()).then(value => value); let observed = false;
    await Promise.race([hit.then(() => { observed = true; }), pending.then(response => { if (!observed) throw Error('TTS provider not reached: HTTP' + response.status); })]);
    const recording = intent(); await upload(recording).expect(503); expect(providerCalls).toBe(1);
    held[0].end(audio()); expect((await pending).status).toBe(200); mode = 'normal'; await upload(recording).expect(200); expect(providerCalls).toBe(2);
  });
  it('cancels synthesis on pause without returning late audio', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = questionSpeech(questionIntent()).then(value => value); let observed = false;
    await Promise.race([hit.then(() => { observed = true; }), pending.then(response => { if (!observed) throw Error('TTS provider not reached: HTTP' + response.status); })]);
    await api().post(path() + '/commands').set('Authorization', 'Bearer ' + token).send({ requestId: randomUUID(), action: 'pause', expectedVersion: 1 }).expect(200);
    expect((await pending).status).toBe(409);
    const [job] = await db.query('SELECT status FROM interview_speech_jobs WHERE sessionId=@0', [session.id]); expect(job.status).toBe('cancelled');
  });
  it('rejects stale synthesized question content instead of delivering its audio', async () => {
    mode = 'hold'; const hit = new Promise<void>(resolve => { received = resolve; }), pending = questionSpeech(questionIntent()).then(value => value); let observed = false;
    await Promise.race([hit.then(() => { observed = true; }), pending.then(response => { if (!observed) throw Error('TTS provider not reached: HTTP' + response.status); })]);
    await db.query("UPDATE interview_conversation_turns SET prompt=N'A newer delivered question.' WHERE questionId=@0", [question]);
    held[0].end(audio()); expect((await pending).status).toBe(409);
    const [job] = await db.query('SELECT status,resultJson FROM interview_speech_jobs WHERE sessionId=@0', [session.id]); expect(job).toEqual({ status: 'failed', resultJson: null });
  });
  it('limits slow multipart requests before buffering or creating SQL jobs, then releases their slots', async () => {
    const httpServer = app.getHttpServer() as Server;
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as AddressInfo).port, budget = app.get(SpeechMediaBudgetGuard);
    const clients = Array.from({ length: 2 }, () => {
      const client = httpRequest({ host: '127.0.0.1', port, path: path() + '/transcriptions', method: 'POST', agent: false,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/form-data; boundary=fixture-budget' } });
      client.on('error', () => undefined); client.flushHeaders();
      client.write('--fixture-budget\r\nContent-Disposition: form-data; name="audio"; filename="synthetic.wav"\r\nContent-Type: audio/wav\r\n\r\n');
      return client;
    });
    const until = async (value: number) => { const end = Date.now() + 2000; while (budget.snapshot().upload !== value && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20)); expect(budget.snapshot().upload).toBe(value); };
    try {
      await until(2); const rejected = await upload(intent()).expect(503); expect(rejected.body.code).toBe('SPEECH_HTTP_BUSY');
      const [jobs] = await db.query('SELECT COUNT(*) total FROM interview_speech_jobs WHERE sessionId=@0', [session.id]); expect(jobs.total).toBe(0); expect(providerCalls).toBe(0);
    } finally {
      for (const client of clients) client.destroy(); await until(0); httpServer.closeAllConnections();
      await new Promise<void>(resolve => httpServer.close(() => resolve()));
    }
  });
});
