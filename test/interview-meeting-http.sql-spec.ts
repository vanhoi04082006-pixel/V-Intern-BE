import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AppModule } from '../src/app.module';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { InterviewSession } from '../src/recruitment/entities/interview-session.entity';
import { RecruitmentProfile } from '../src/recruitment/entities/recruitment-profile.entity';
import { MEETING_CONSENT_VERSION } from '../src/recruitment/interview-meeting-policy';
import { InterviewMeetingService } from '../src/recruitment/interview-meeting.service';
import { RecruitmentService } from '../src/recruitment/recruitment.service';
import { MEETING_SIGNAL_POLICY } from '../src/recruitment/meeting-signal-policy';
import { InterviewMeetingSignalsService } from '../src/recruitment/interview-meeting-signals.service';
import { TrackInterviewMeetingSignals1797309900000 } from '../src/database/migrations/1797309900000-TrackInterviewMeetingSignals';
import { CreateInterviewMeetings1796728500000 } from '../src/database/migrations/1796728500000-CreateInterviewMeetings';
import { TrackMeetingDisplaySignals1797321600000 } from '../src/database/migrations/1797321600000-TrackMeetingDisplaySignals';

describe('Meeting lifecycle — authenticated HTTP and real isolated SQL', () => {
  let app: INestApplication, db: DataSource, user: string, token: string, other: string, session: InterviewSession;
  const originalFlag = process.env.INTERVIEW_MEETING_ENABLED;
  const originalSignalsFlag = process.env.INTERVIEW_MEETING_SIGNALS_ENABLED;
  const api = () => request(app.getHttpServer());
  const route = () => '/api/v1/recruitment/me/interviews/' + session.id + '/meeting';
  const command = (body: object) => api().post(route() + '/commands').set('Authorization', 'Bearer ' + token).send(body);
  const intent = (action: string, expectedVersion: number) => ({ requestId: randomUUID(), action, expectedVersion,
    ...(action === 'join' ? { consentVersion: MEETING_CONSENT_VERSION } : {}) });
  async function startApp() {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false }); app.setGlobalPrefix('api/v1'); await app.init(); db = app.get(DataSource);
  }
  async function newSession() {
    const profiles = db.getRepository(RecruitmentProfile), sessions = db.getRepository(InterviewSession);
    let profile = await profiles.findOneBy({ userId: user });
    profile ??= await profiles.save(profiles.create({ userId: user, selectedRole: 'frontend', status: 'interview_in_progress', attemptCount: 2 }));
    return sessions.save(sessions.create({ userId: user, profileId: profile.id, roleCode: 'frontend', status: 'in_progress',
      attemptNumber: 2, questionCount: 10, startedAt: new Date(), expiresAt: new Date(Date.now() + 1800000) }));
  }
  beforeAll(async () => {
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(process.env.E2E_DB_NAME ?? '') || source.options.type !== 'mssql') throw Error('Fresh owned SQL Server fixture required');
    process.env.INTERVIEW_MEETING_ENABLED = 'true'; await startApp(); await ensureRbac(db);
    const outsider = await candidate(); other = outsider.token;
  }, 120000);
  async function candidate(role: 'intern' | 'admin' = 'intern') {
    const id = randomUUID();
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic meeting candidate','unused-no-login','active')", [id, id + '@fixture.invalid']);
    await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1', [id, role]);
    return { id, token: app.get(JwtService).sign({ sub: id, av: 0 }) };
  }
  // Each case owns a user/intent chain; production per-user limits remain enabled.
  beforeEach(async () => { const fresh = await candidate(); user = fresh.id; token = fresh.token; session = await newSession(); });
  afterAll(async () => {
    await app?.close();
    if (originalFlag === undefined) delete process.env.INTERVIEW_MEETING_ENABLED; else process.env.INTERVIEW_MEETING_ENABLED = originalFlag;
    if (originalSignalsFlag === undefined) delete process.env.INTERVIEW_MEETING_SIGNALS_ENABLED; else process.env.INTERVIEW_MEETING_SIGNALS_ENABLED = originalSignalsFlag;
  });

  it('persists explicit signal consent, fences revoked and stale rooms, and deduplicates concurrent events', async () => {
    process.env.INTERVIEW_MEETING_SIGNALS_ENABLED = 'true';
    try {
      await command(intent('join', 0)).expect(200);
      const state = () => api().get(route() + '/signals').set('Authorization', 'Bearer ' + token);
      const consent = (granted: boolean, consentVersion: number, roomVersion = 1) => api().post(route() + '/signals/consent')
        .set('Authorization', 'Bearer ' + token).send({ granted, policyVersion: MEETING_SIGNAL_POLICY, roomVersion, consentVersion });
      const record = (body: object, auth = token) => api().post(route() + '/signals').set('Authorization', 'Bearer ' + auth).send(body);
      const signal = { id: randomUUID(), type: 'tab_hidden', observedAt: new Date().toISOString(), roomVersion: 1, consentVersion: 1 };
      await api().get(route() + '/signals').expect(401);
      await record(signal, other).expect(404);
      expect((await state().expect(200)).body).toMatchObject({ enabled: true, granted: false, roomVersion: 1, consentVersion: 0 });
      await record(signal).expect(409);
      expect((await consent(true, 0).expect(200)).body).toMatchObject({ granted: true, consentVersion: 1 });
      const [first, duplicate] = await Promise.all([record(signal).expect(200), record(signal).expect(200)]);
      expect(first.body).toEqual(duplicate.body);
      await record({ ...signal, type: 'tab_visible' }).expect(409);
      await record({ ...signal, score: 0 }).expect(400);
      await record({ ...signal, id: randomUUID(), observedAt: '2000-01-01T00:00:00.000Z' }).expect(400);
      await app.close(); await startApp();
      expect((await state().expect(200)).body).toMatchObject({ granted: true, consentVersion: 1 });
      await consent(false, 1).expect(200);
      await consent(true, 1).expect(409);
      await consent(true, 2).expect(200);
      await record({ ...signal, id: randomUUID() }).expect(409);
      await command(intent('pause', 1)).expect(200);
      await command(intent('resume', 2)).expect(200);
      expect((await state().expect(200)).body).toMatchObject({ granted: false, roomVersion: 3, consentVersion: 3 });
      await record({ ...signal, consentVersion: 3 }).expect(409);
      const [counts] = await db.query(`SELECT
        (SELECT COUNT(*) FROM interview_meeting_signals t JOIN interview_meetings m ON t.meetingId=m.id WHERE m.sessionId=@0) events,
        (SELECT COUNT(*) FROM audit_logs WHERE targetId=CONVERT(nvarchar(36),@0) AND action LIKE 'interview.meeting.signals.%') audits,
        (SELECT COUNT(*) FROM recruitment_results WHERE sessionId=@0) decisions`, [session.id]);
      expect(counts).toEqual({ events: 1, audits: 3, decisions: 0 });
    } finally {
      if (originalSignalsFlag === undefined) delete process.env.INTERVIEW_MEETING_SIGNALS_ENABLED;
      else process.env.INTERVIEW_MEETING_SIGNALS_ENABLED = originalSignalsFlag;
    }
  });

  it('counts distinct fullscreen departures in chat without a meeting and cancels the interview on the fourth', async () => {
    const profiles = db.getRepository(RecruitmentProfile);
    await profiles.update(session.profileId, { currentInterviewSessionId: session.id });
    const endpoint = route() + '/fullscreen-departures';
    const get = () => api().get(endpoint).set('Authorization', 'Bearer ' + token);
    const post = (incidentId: string, auth = token) => api().post(endpoint).set('Authorization', 'Bearer ' + auth).send({ incidentId });
    await api().get(endpoint).expect(401);
    await post(randomUUID(), other).expect(404);
    await post('bad-id').expect(400);
    expect((await get().expect(200)).body).toEqual({ count: 0, limit: 4, ended: false });
    const duplicate = randomUUID();
    const pair = await Promise.all([post(duplicate).expect(200), post(duplicate).expect(200)]);
    expect(pair.map(response => response.body.count)).toEqual([1, 1]);
    expect((await post(randomUUID()).expect(200)).body.count).toBe(2);
    expect((await post(randomUUID()).expect(200)).body).toEqual({ count: 3, limit: 4, ended: false });
    expect((await post(randomUUID()).expect(200)).body).toEqual({ count: 4, limit: 4, ended: true });
    expect((await post(randomUUID()).expect(200)).body.count).toBe(4);
    const persisted = await db.getRepository(InterviewSession).findOneByOrFail({ id: session.id });
    expect(persisted.status).toBe('cancelled');
    expect(await profiles.findOneByOrFail({ id: session.profileId })).toMatchObject({ status: 'failed', attemptCount: 2 });
    const hub = () => api().get('/api/v1/recruitment/me').set('Authorization', 'Bearer ' + token);
    const failedHub = { status: 'failed', currentInterviewSessionId: null, interviewEndReason: 'FULLSCREEN_DEPARTURE_LIMIT', result: null };
    const [termination] = await db.query(`SELECT createdAt FROM audit_logs
      WHERE targetType='interview_session' AND targetId=CONVERT(nvarchar(36),@0) AND action='interview.fullscreen.limit_exceeded'`, [session.id]);
    const nextEligibleAt = new Date(termination.createdAt.getTime() + app.get(RecruitmentService).attemptConfig().retakeCooldownHours * 3_600_000).toISOString();
    expect((await hub().expect(200)).body).toMatchObject({ ...failedHub, nextEligibleAt });
    const blocked = await api().post('/api/v1/recruitment/me/interviews').set('Authorization', 'Bearer ' + token).expect(409);
    expect(blocked.body).toMatchObject({ code: 'INTERVIEW_RETAKE_COOLDOWN' });
    const [result] = await db.query('SELECT COUNT(*) total FROM recruitment_results WHERE sessionId=@0', [session.id]);
    expect(result.total).toBe(0);
    // Historical cancellations recorded the same audit outcome while leaving the profile in progress.
    await profiles.update(session.profileId, { status: 'interview_in_progress' });
    await app.close(); await startApp();
    expect((await get().expect(200)).body).toEqual({ count: 4, limit: 4, ended: true });
    expect((await hub().expect(200)).body).toMatchObject({ ...failedHub, nextEligibleAt });
  });

  it('requires renewed consent for display metadata, persists finite source events and preserves history on rollback', async () => {
    process.env.INTERVIEW_MEETING_SIGNALS_ENABLED = 'true';
    try {
      const joined = await command(intent('join', 0)).expect(200);
      await db.query(`INSERT INTO interview_meeting_signal_consents(meetingId,roomVersion,version,policyVersion,granted)
        VALUES(@0,1,7,'browser-signals-v1',1)`, [joined.body.meetingId]);
      const signals = route() + '/signals';
      expect((await api().get(signals).set('Authorization', 'Bearer ' + token).expect(200)).body)
        .toMatchObject({ granted: false, policyVersion: MEETING_SIGNAL_POLICY, consentVersion: 7 });
      const event = { id: randomUUID(), type: 'screen_share_monitor', observedAt: new Date().toISOString(), roomVersion: 1, consentVersion: 7 };
      await api().post(signals).set('Authorization', 'Bearer ' + token).send(event).expect(409);
      await api().post(signals + '/consent').set('Authorization', 'Bearer ' + token)
        .send({ granted: true, policyVersion: 'browser-signals-v1', roomVersion: 1, consentVersion: 7 }).expect(400);
      await api().post(signals + '/consent').set('Authorization', 'Bearer ' + token)
        .send({ granted: true, policyVersion: MEETING_SIGNAL_POLICY, roomVersion: 1, consentVersion: 7 }).expect(200);
      for (const type of ['screen_share_monitor', 'screen_share_window', 'screen_share_browser', 'screen_share_unknown', 'screen_share_stopped']) {
        await api().post(signals).set('Authorization', 'Bearer ' + token)
          .send({ ...event, id: randomUUID(), type, consentVersion: 8 }).expect(200);
      }
      await api().post(signals).set('Authorization', 'Bearer ' + other).send({ ...event, consentVersion: 8 }).expect(404);
      await api().post(signals).set('Authorization', 'Bearer ' + token).send({ ...event, consentVersion: 8, screenshot: 'private' }).expect(400);
      await expect(db.transaction(async em => {
        await new TrackMeetingDisplaySignals1797321600000().down(em.queryRunner!);
      })).rejects.toThrow('Preserve display signal history');
      await app.close(); await startApp();
      expect((await api().get(signals).set('Authorization', 'Bearer ' + token).expect(200)).body).toMatchObject({ granted: true, consentVersion: 8 });
      const admin = await candidate('admin');
      const history = await api().get('/api/v1/admin/interview-evaluation-jobs/' + session.id + '/meeting-signals')
        .set('Authorization', 'Bearer ' + admin.token).expect(200);
      expect(history.body.total).toBe(5);
      expect(history.body.items.map((item: { type: string }) => item.type).sort()).toEqual([
        'screen_share_browser', 'screen_share_monitor', 'screen_share_stopped', 'screen_share_unknown', 'screen_share_window',
      ]);
      const [counts] = await db.query(`SELECT (SELECT COUNT(*) FROM recruitment_results WHERE sessionId=@0) decisions,
        (SELECT COUNT(*) FROM audit_logs WHERE actorId=@1 AND targetId=CONVERT(nvarchar(36),@0) AND action='interview.meeting.signals.viewed') audits`, [session.id, admin.id]);
      expect(counts).toEqual({ decisions: 0, audits: 1 });
    } finally {
      if (originalSignalsFlag === undefined) delete process.env.INTERVIEW_MEETING_SIGNALS_ENABLED;
      else process.env.INTERVIEW_MEETING_SIGNALS_ENABLED = originalSignalsFlag;
    }
  });

  it('authorizes and audits paged Admin signal reads while omitting expired rows', async () => {
    const admin = await candidate('admin');
    const joined = await command(intent('join', 0)).expect(200);
    const endpoint = '/api/v1/admin/interview-evaluation-jobs/' + session.id + '/meeting-signals';
    const get = (auth: string, path = endpoint) => api().get(path).set('Authorization', 'Bearer ' + auth);
    await api().get(endpoint).expect(401);
    await get(token).expect(403);
    await get(admin.token, endpoint + '?page=0').expect(400);
    // Seed eligible and expired evidence independently of the acceptance path.
    await db.query(`WITH n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<27)
      INSERT INTO interview_meeting_signals(meetingId,id,roomVersion,consentVersion,turnGeneration,type,observedAt,receivedAt)
      SELECT @0,NEWID(),1,1,0,'tab_hidden',SYSUTCDATETIME(),DATEADD(day,CASE WHEN i=27 THEN -8 ELSE 0 END,SYSUTCDATETIME()) FROM n`, [joined.body.meetingId]);
    const first = await get(admin.token).expect(200);
    const second = await get(admin.token, endpoint + '?page=2').expect(200);
    expect(first.body).toMatchObject({ page: 1, pageSize: 25, total: 26 });
    expect(first.body.items).toHaveLength(25);
    expect(second.body.items).toHaveLength(1);
    expect(new Set([...first.body.items, ...second.body.items].map(item => item.id)).size).toBe(26);
    expect(Object.keys(second.body.items[0]).sort()).toEqual(['id', 'observedAt', 'receivedAt', 'roomVersion', 'turnGeneration', 'type']);
    const registry = await get(admin.token, '/api/v1/admin/ai-operations/jobs?source=interview_meeting&id=' + session.id).expect(200);
    expect(registry.body).toMatchObject({ total: 1, knownTotal: 1 });
    expect(registry.body.items[0]).toMatchObject({ source: 'interview_meeting', status: 'active' });
    expect(registry.body.items[0].id.toLowerCase()).toBe(session.id.toLowerCase());
    const [logs] = await db.query("SELECT COUNT(*) total FROM audit_logs WHERE actorId=@0 AND action='interview.meeting.signals.viewed'", [admin.id]);
    expect(logs.total).toBe(2);
    await db.query('DELETE FROM user_roles WHERE userId=@0', [admin.id]);
    await get(admin.token).expect(403);
  });

  it('purges at most 1000 expired signals per sweep and preserves recent evidence', async () => {
    const joined = await command(intent('join', 0)).expect(200);
    const meetingId = joined.body.meetingId;
    await db.query(`WITH n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1003)
      INSERT INTO interview_meeting_signals(meetingId,id,roomVersion,consentVersion,turnGeneration,type,observedAt,receivedAt)
      SELECT @0,NEWID(),1,1,0,'tab_hidden',SYSUTCDATETIME(),DATEADD(day,CASE WHEN i=1003 THEN 0 ELSE -9 END,SYSUTCDATETIME())
      FROM n OPTION(MAXRECURSION 1100)`, [meetingId]);
    const count = async () => (await db.query('SELECT COUNT(*) total FROM interview_meeting_signals WHERE meetingId=@0', [meetingId]))[0].total;
    const runner = db.createQueryRunner(); await runner.startTransaction();
    try { await expect(new TrackInterviewMeetingSignals1797309900000().down(runner)).rejects.toThrow(/Preserve meeting signal/); }
    finally { if (runner.isTransactionActive) await runner.rollbackTransaction().catch(() => {}); await runner.release(); }
    expect(await count()).toBe(1003);
    const signals = app.get(InterviewMeetingSignalsService);
    await signals.purgeExpired(); expect(await count()).toBe(3);
    await signals.purgeExpired(); expect(await count()).toBe(1);
    expect((await db.getRepository(InterviewSession).findOneByOrFail({ id: session.id })).status).toBe('in_progress');
  });

  it('requires authentication and own-session authorization, and exposes no private rubric', async () => {
    await api().get(route()).expect(401);
    await api().get(route()).set('Authorization', 'Bearer ' + other).expect(404);
    const view = await api().get(route()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body).toMatchObject({ enabled: true, meeting: null, interview: { status: 'in_progress', attemptNumber: 2 }, policy: { recordingEnabled: false } });
    expect(JSON.stringify(view.body)).not.toMatch(/rubricSnapshot|passwordHash|answerText|progressPercent/);
  });
  it('attaches once under concurrent retries without consuming another interview attempt', async () => {
    const join = intent('join', 0), responses = await Promise.all([command(join), command(join)]);
    expect(responses.map(row => row.status)).toEqual([200, 200]);
    expect(responses[0].body).toEqual(responses[1].body);
    expect(responses[0].body).toMatchObject({ status: 'active', version: 1, requestId: join.requestId });
    const [counts] = await db.query(`SELECT (SELECT COUNT(*) FROM interview_meetings WHERE sessionId=@0) meetings,
      (SELECT COUNT(*) FROM interview_meeting_commands WHERE sessionId=@0) commands,
      (SELECT COUNT(*) FROM audit_logs WHERE targetId=CONVERT(nvarchar(36),@0) AND action='interview.meeting.join') audits`, [session.id]);
    expect(counts).toEqual({ meetings: 1, commands: 1, audits: 1 });
    expect((await db.getRepository(RecruitmentProfile).findOneByOrFail({ userId: user })).attemptCount).toBe(2);
    expect((await db.getRepository(InterviewSession).findOneByOrFail({ id: session.id })).expiresAt).toEqual(session.expiresAt);
  });
  it('rejects changed-payload replay and stale-tab commands while retaining the original outcome', async () => {
    const join = intent('join', 0); await command(join).expect(200);
    await command({ ...join, action: 'leave', consentVersion: undefined }).expect(409);
    await command(intent('pause', 1)).expect(200);
    await command(intent('resume', 1)).expect(409);
    const replay = await command(join).expect(200);
    expect(replay.body).toMatchObject({ status: 'active', version: 1 });
    const view = await api().get(route()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.meeting).toMatchObject({ status: 'paused', version: 2 });
    await command(intent('resume', 2)).expect(200);
  });
  it('leaves media mode without submitting, cancelling or rejecting the interview', async () => {
    await command(intent('join', 0)).expect(200); await command(intent('leave', 1)).expect(200);
    const saved = await db.getRepository(InterviewSession).findOneByOrFail({ id: session.id });
    expect(saved.status).toBe('in_progress'); expect(saved.submittedAt).toBeNull();
    const [row] = await db.query('SELECT COUNT(*) total FROM recruitment_results WHERE sessionId=@0', [session.id]);
    expect(row.total).toBe(0);
    await command(intent('join', 2)).expect(200);
  });
  it('recovers the exact persisted meeting after Backend reconstruction', async () => {
    await command(intent('join', 0)).expect(200); await command(intent('pause', 1)).expect(200);
    const before = await api().get(route()).set('Authorization', 'Bearer ' + token).expect(200);
    await app.close(); await startApp();
    const after = await api().get(route()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(after.body.meeting).toEqual(before.body.meeting);
    expect(after.body.interview).toEqual(before.body.interview);
  });
  it('reports expiry from the Backend timer without inventing a rejection or extending the session', async () => {
    await command(intent('join', 0)).expect(200);
    await db.query('UPDATE interview_sessions SET expiresAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0', [session.id]);
    await command(intent('resume', 1)).expect(409);
    const view = await api().get(route()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.interview.status).toBe('expired'); expect(view.body.effectiveStatus).toBe('expired');
    await command(intent('leave', 1)).expect(200);
  });
  it('keeps existing state readable and leave available when meeting is disabled', async () => {
    await command(intent('join', 0)).expect(200); process.env.INTERVIEW_MEETING_ENABLED = 'false';
    try {
      const view = await api().get(route()).set('Authorization', 'Bearer ' + token).expect(200);
      expect(view.body.enabled).toBe(false);
      await command(intent('resume', 1)).expect(503);
      await command(intent('leave', 1)).expect(200);
    } finally { process.env.INTERVIEW_MEETING_ENABLED = 'true'; }
  });
  it('rechecks account and role authority inside the write transaction and on old tokens', async () => {
    const join = intent('join', 0); await command(join).expect(200);
    await db.query('DELETE FROM user_roles WHERE userId=@0', [user]);
    await command(join).expect(403);
    await expect(app.get(InterviewMeetingService).command(user, session.id, join)).rejects.toMatchObject({ status: 403 });
    await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='intern'", [user]);
    await db.query("UPDATE users SET status='locked' WHERE id=@0", [user]);
    await command(join).expect(401);
    await expect(app.get(InterviewMeetingService).command(user, session.id, join)).rejects.toMatchObject({ status: 403 });
  });
  it('rolls back meeting state and command acknowledgement if the audit write fails', async () => {
    const trigger = 'meeting_audit_fault_' + randomUUID().replace(/-/g, '');
    await db.query(`CREATE TRIGGER ${trigger} ON audit_logs AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE action='interview.meeting.join') THROW 51000,'SYNTHETIC_AUDIT_FAILURE',1; END`);
    const join = intent('join', 0);
    try { await command(join).expect(500); }
    finally { await db.query(`DROP TRIGGER ${trigger}`); }
    const [row] = await db.query(`SELECT (SELECT COUNT(*) FROM interview_meetings WHERE sessionId=@0) meetings,
      (SELECT COUNT(*) FROM interview_meeting_commands WHERE sessionId=@0) commands`, [session.id]);
    expect(row).toEqual({ meetings: 0, commands: 0 });
    await command(join).expect(200);
  });
  it('rejects unknown fields, stale consent and forged identity without recording any command', async () => {
    await command({ ...intent('join', 0), consentVersion: 'old' }).expect(400);
    await command({ ...intent('join', 0), userId: user }).expect(400);
    await command({ ...intent('join', 0), expectedVersion: '0' }).expect(400);
    const [row] = await db.query('SELECT COUNT(*) total FROM interview_meeting_commands WHERE sessionId=@0', [session.id]);
    expect(row.total).toBe(0);
  });
  it('refuses destructive migration rollback once meeting history exists', async () => {
    await command(intent('join', 0)).expect(200);
    const runner = db.createQueryRunner(); await runner.startTransaction();
    try { await expect(new CreateInterviewMeetings1796728500000().down(runner)).rejects.toThrow(/Preserve interview meeting/); }
    finally { await runner.rollbackTransaction(); await runner.release(); }
    const [row] = await db.query('SELECT COUNT(*) total FROM interview_meetings WHERE sessionId=@0', [session.id]);
    expect(row.total).toBe(1);
  });

  async function deliveredQuestions() {
    const ids = [randomUUID(), randomUUID()];
    for (let index = 0; index < ids.length; index++) {
      await db.query(`INSERT INTO interview_session_questions(id,sessionId,questionId,position,category,promptSnapshot,difficultySnapshot,rubricSnapshot)
        VALUES(@0,@1,NULL,@2,'technical',N'Giải thích cách kiểm soát transaction và cập nhật đồng thời.','medium',N'{"private":"DO_NOT_EXPOSE_RUBRIC"}')`, [ids[index], session.id, index + 1]);
      await db.query(`INSERT INTO interview_conversation_turns(questionId,sessionId,status,prompt,leaseId,startedAt)
        VALUES(@0,@1,'ready',N'Bạn xử lý cập nhật đồng thời như thế nào?',NEWID(),SYSUTCDATETIME())`, [ids[index], session.id]);
    }
    return ids;
  }
  const draft = (questionId: string, text = 'Tôi dùng transaction cùng khóa hoặc kiểm tra phiên bản để tránh cập nhật bị mất.', kind = 'main') =>
    ({ requestId: randomUUID(), expectedVersion: 1, questionId, kind, text });
  const createTurn = (body: object) => api().post(route() + '/turns').set('Authorization', 'Bearer ' + token).send(body);
  const confirm = (id: string, transcriptHash: string, expectedVersion = 1) => api().post(route() + '/turns/' + id + '/confirm')
    .set('Authorization', 'Bearer ' + token).send({ transcriptHash, expectedVersion });

  it('persists a draft with exact question identity without submitting an answer', async () => {
    const [question] = await deliveredQuestions(); await command(intent('join', 0)).expect(200);
    const body = draft(question), created = await createTurn(body).expect(200), repeated = await createTurn(body).expect(200);
    expect(created.body).toEqual(repeated.body); expect(created.body.questionId.toLowerCase()).toBe(question);
    const view = await api().get(route()).set('Authorization', 'Bearer ' + token).expect(200);
    expect(view.body.currentTurn).toMatchObject({ id: created.body.id, status: 'ready', transcript: body.text, transcriptHash: created.body.transcriptHash });
    const [row] = await db.query('SELECT COUNT(*) total FROM interview_answers WHERE sessionId=@0', [session.id]); expect(row.total).toBe(0);
    expect(JSON.stringify(view.body)).not.toContain('DO_NOT_EXPOSE_RUBRIC');
    await createTurn({ ...body, text: 'changed replay' }).expect(409);
  });
  it('confirms exactly once under concurrent retries using existing domain answer authority', async () => {
    const [question] = await deliveredQuestions(); await command(intent('join', 0)).expect(200);
    const created = await createTurn(draft(question)).expect(200), { id, transcriptHash } = created.body;
    const outcomes = await Promise.all([confirm(id, transcriptHash), confirm(id, transcriptHash)]);
    expect(outcomes.map(row => row.status)).toEqual([200, 200]); expect(outcomes[0].body).toEqual(outcomes[1].body);
    const [counts] = await db.query(`SELECT (SELECT COUNT(*) FROM interview_answers WHERE sessionId=@0) answers,
      (SELECT COUNT(*) FROM audit_logs WHERE targetId=CONVERT(nvarchar(36),@1) AND action='interview.meeting.answer_confirmed') audits`, [session.id, id]);
    expect(counts).toEqual({ answers: 1, audits: 1 });
    await app.close(); await startApp();
    const replay = await confirm(id, transcriptHash).expect(200); expect(replay.body).toEqual(outcomes[0].body);
    await confirm(id, '0'.repeat(64)).expect(409);
  });
  it('fences superseded drafts and draft results from a previous media lifecycle', async () => {
    const [question] = await deliveredQuestions(); await command(intent('join', 0)).expect(200);
    const first = await createTurn(draft(question)).expect(200), second = await createTurn(draft(question, 'Một câu trả lời mới có dẫn chứng.')).expect(200);
    await confirm(first.body.id, first.body.transcriptHash).expect(409);
    await command(intent('pause', 1)).expect(200); await command(intent('resume', 2)).expect(200);
    await confirm(second.body.id, second.body.transcriptHash, 3).expect(409);
    const [row] = await db.query('SELECT COUNT(*) total FROM interview_answers WHERE sessionId=@0', [session.id]); expect(row.total).toBe(0);
  });
  it('cannot bypass pending follow-ups, later questions or already saved text answers', async () => {
    const [first, second] = await deliveredQuestions(); await command(intent('join', 0)).expect(200);
    await createTurn(draft(second)).expect(409);
    const created = await createTurn(draft(first)).expect(200);
    await api().put('/api/v1/recruitment/me/interviews/' + session.id + '/answers/' + first).set('Authorization', 'Bearer ' + token).send({ answerText: 'Câu trả lời đã gửi từ chế độ văn bản.' }).expect(200);
    await confirm(created.body.id, created.body.transcriptHash).expect(409);
    await db.query("UPDATE interview_conversation_turns SET followUpStatus='ready',followUpPrompt=N'Bạn minh họa bằng một ví dụ được không?' WHERE questionId=@0", [first]);
    await createTurn(draft(second)).expect(409);
    const follow = await createTurn(draft(first, 'Ví dụ hai transaction cùng sửa một bản ghi và kiểm tra phiên bản trước commit.', 'follow_up')).expect(200);
    await confirm(follow.body.id, follow.body.transcriptHash).expect(200);
    const [saved] = await db.query('SELECT followUpStatus,followUpAnswer FROM interview_conversation_turns WHERE questionId=@0', [first]);
    expect(saved.followUpStatus).toBe('answered'); expect(saved.followUpAnswer).toContain('hai transaction');
  });
  it('rolls back the domain answer together with the meeting confirmation when audit fails', async () => {
    const [question] = await deliveredQuestions(); await command(intent('join', 0)).expect(200);
    const created = await createTurn(draft(question)).expect(200);
    const trigger = 'meeting_confirm_fault_' + randomUUID().replace(/-/g, '');
    await db.query(`CREATE TRIGGER ${trigger} ON audit_logs AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE action='interview.meeting.answer_confirmed') THROW 51000,'SYNTHETIC_AUDIT_FAILURE',1; END`);
    try { await confirm(created.body.id, created.body.transcriptHash).expect(500); }
    finally { await db.query(`DROP TRIGGER ${trigger}`); }
    const [row] = await db.query('SELECT COUNT(*) total FROM interview_answers WHERE sessionId=@0', [session.id]); expect(row.total).toBe(0);
    await confirm(created.body.id, created.body.transcriptHash).expect(200);
  });
  it('rejects unauthorized, expired, malformed and oversized turn input without a business rejection', async () => {
    const [question] = await deliveredQuestions(); await command(intent('join', 0)).expect(200);
    await createTurn({ ...draft(question), text: 'x'.repeat(5001) }).expect(400);
    await createTurn({ ...draft(question), kind: 'score' }).expect(400);
    const created = await createTurn(draft(question)).expect(200);
    await api().post(route() + '/turns/' + created.body.id + '/confirm').set('Authorization', 'Bearer ' + other)
      .send({ transcriptHash: created.body.transcriptHash, expectedVersion: 1 }).expect(404);
    await db.query('UPDATE interview_sessions SET expiresAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0', [session.id]);
    await confirm(created.body.id, created.body.transcriptHash).expect(409);
    const [row] = await db.query('SELECT COUNT(*) total FROM recruitment_results WHERE sessionId=@0', [session.id]); expect(row.total).toBe(0);
  });
  it('blocks stale question content and keeps transcript content out of audit metadata', async () => {
    const [question] = await deliveredQuestions(); await command(intent('join', 0)).expect(200);
    const body = draft(question, 'PRIVATE_TRANSCRIPT_CANARY: transaction evidence.'), created = await createTurn(body).expect(200);
    const audit = await db.query("SELECT detail FROM audit_logs WHERE targetId=@0 AND action='interview.meeting.draft_saved'", [created.body.id]);
    expect(audit).toHaveLength(1); expect(JSON.stringify(audit)).not.toContain('PRIVATE_TRANSCRIPT_CANARY');
    await db.query("UPDATE interview_conversation_turns SET prompt=N'Câu hỏi đã được đổi sau khi lưu bản nháp.' WHERE questionId=@0", [question]);
    await confirm(created.body.id, created.body.transcriptHash).expect(409);
    const [row] = await db.query('SELECT COUNT(*) total FROM interview_answers WHERE sessionId=@0', [session.id]); expect(row.total).toBe(0);
  });
});
