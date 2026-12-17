import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from 'bcryptjs';
import { DataSource } from 'typeorm';

const transcript = 'Tôi dùng transaction và kiểm tra phiên bản để bảo vệ cập nhật đồng thời.';
/** An HTTP protocol fixture, not a speech engine/model or a semantic evaluator. */
export async function startMeetingSpeechFixture() {
  let unavailable = false, transcriptions = 0, syntheses = 0;
  const server = createServer((req, res) => {
    let bytes = 0;
    req.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > 6 * 1024 * 1024 + 16384) req.destroy(); });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/health') { res.end('{"status":"ok"}'); return; }
      if (req.url === '/info') { res.end('{"name":"browser-protocol-voice"}'); return; }
      if (req.url === '/inference') { transcriptions++; if (unavailable) { res.statusCode = 503; res.end('{}'); } else res.end(JSON.stringify({ text: transcript })); return; }
      if (req.url !== '/synthesize') { res.statusCode = 404; res.end('{}'); return; }
      syntheses++; const audio = Buffer.alloc(3244); audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
      audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22); audio.writeUInt32LE(16000, 24); audio.writeUInt32LE(32000, 28);
      audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(3200, 40);
      for (let n = 0; n < 1600; n++) audio.writeInt16LE(Math.round(Math.sin(n * Math.PI / 20) * 1000), 44 + n * 2);
      res.setHeader('Content-Type', 'audio/wav'); res.end(audio);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const values = { INTERVIEW_MEETING_ENABLED: 'true', INTERVIEW_MEETING_SIGNALS_ENABLED: 'true', SPEECH_STT_PROVIDER: 'whispercpp', SPEECH_TTS_PROVIDER: 'piper_http',
    SPEECH_STT_BASE_URL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, SPEECH_TTS_BASE_URL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    SPEECH_TTS_VOICE: 'browser-protocol-voice', SPEECH_REQUEST_TIMEOUT_MS: '5000' };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]])); Object.assign(process.env, values);
  return { offline(value: boolean) { unavailable = value; }, counts: () => ({ transcriptions, syntheses }), async close() {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  } };
}

export async function qualifyMeetingBrowser(db: DataSource, root: string, evidence: string, fixture: Awaited<ReturnType<typeof startMeetingSpeechFixture>>) {
  const dir = join(evidence, 'meeting'); mkdirSync(dir);
  const id = randomUUID(), profile = randomUUID(), session = randomUUID(), email = id + '@fixture.invalid', password = 'Meeting-Browser-123!';
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Meeting browser fixture',@2,'active')", [id, email, await hash(password, 10)]);
  await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='intern'", [id]);
  await db.query("INSERT INTO recruitment_profiles(id,userId,selectedRole,status,attemptCount,currentInterviewSessionId) VALUES(@0,@1,'frontend','interview_in_progress',2,@2)", [profile, id, session]);
  await db.query("INSERT INTO interview_sessions(id,userId,profileId,roleCode,status,attemptNumber,questionCount,startedAt,expiresAt) VALUES(@0,@1,@2,'frontend','in_progress',2,10,SYSUTCDATETIME(),DATEADD(minute,20,SYSUTCDATETIME()))", [session, id, profile]);
  for (let position = 1; position <= 10; position++) {
    const question = randomUUID(), prompt = `Câu hỏi ${position}: Bạn bảo vệ cập nhật dữ liệu đồng thời như thế nào?`;
    await db.query("INSERT INTO interview_session_questions(id,sessionId,position,category,promptSnapshot,difficultySnapshot,rubricSnapshot) VALUES(@0,@1,@2,'technical',@3,'medium',N'{\"private\":\"BROWSER_PRIVATE_RUBRIC\"}')", [question, session, position, prompt]);
    // Precomputed public question fixtures avoid every real/model question-generation call.
    await db.query("INSERT INTO interview_conversation_turns(questionId,sessionId,status,prompt,leaseId,startedAt) VALUES(@0,@1,'ready',@2,NEWID(),SYSUTCDATETIME())", [question, session, prompt]);
  }
  const [before] = await db.query('SELECT startedAt,expiresAt,attemptNumber FROM interview_sessions WHERE id=@0', [session]);
  const { chromium } = createRequire(__filename)(join(root, 'V-INTERN FE/node_modules/playwright'));
  const browser = await chromium.launch({ headless: true, args: ['--disable-gpu', '--renderer-process-limit=1', '--disable-background-networking', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['microphone', 'camera'], recordVideo: { dir, size: { width: 1280, height: 900 } } });
  const page = await context.newPage(), errors: string[] = []; page.setDefaultTimeout(20000); page.on('pageerror', (error: Error) => errors.push(error.message));
  let candidateClosed = false;
  await page.addInitScript(`
    window.__meetingTracks = [];
    window.__meetingQuestionPlayback = 0;
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async options => {
      const stream = await getUserMedia(options);
      window.__meetingTracks.push(...stream.getTracks());
      return stream;
    };
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
      const drawing = canvas.getContext('2d'); drawing.fillStyle = '#24465c'; drawing.fillRect(0, 0, 320, 180);
      window.__meetingDisplayCanvas = canvas;
      const stream = canvas.captureStream(5), track = stream.getVideoTracks()[0];
      const settings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...settings(), displaySurface: 'browser' });
      window.__meetingTracks.push(...stream.getTracks());
      return stream;
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement && this.src.startsWith('blob:')) {
        this.addEventListener('playing', () => { window.__meetingQuestionPlayback++; }, { once: true });
      }
      return play.call(this);
    };
  `);
  try {
    await page.goto('http://127.0.0.1:3004/login'); await page.locator('#login-email').fill(email); await page.locator('#login-password').fill(password);
    await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click(); await page.waitForURL(/\/intern/); await page.goto('http://127.0.0.1:3004/#/intern/recruitment');
    await page.getByRole('button', { name: 'Chuyển sang meeting', exact: true }).click(); const room = page.getByRole('region', { name: 'Phòng meeting phỏng vấn' });
    await room.getByText('Chưa tham gia meeting', { exact: true }).waitFor(); expect(await page.evaluate('window.__meetingTracks.length')).toBe(0);
    await room.getByRole('checkbox', { name: /Tôi đồng ý/ }).check(); await room.getByRole('button', { name: 'Tham gia meeting', exact: true }).click();
    await room.getByText('Meeting đang hoạt động', { exact: true }).waitFor();
    await room.getByRole('button', { name: 'Bật chia sẻ', exact: true }).click();
    await room.getByRole('button', { name: 'Tắt chia sẻ', exact: true }).waitFor();
    const signalResponse = page.waitForResponse((r: { url(): string; request(): { method(): string } }) => r.url().endsWith('/signals') && r.request().method() === 'POST');
    await page.evaluate('window.dispatchEvent(new Event("blur"))');
    expect((await signalResponse).status()).toBe(200);
    const displayResponse = (type: string) => page.waitForResponse((r: { url(): string; request(): { method(): string; postDataJSON(): { type?: string } } }) =>
      r.url().endsWith('/signals') && r.request().method() === 'POST' && r.request().postDataJSON().type === type);
    const displayStarted = displayResponse('screen_share_browser');
    await room.getByRole('button', { name: 'Chọn nguồn chia sẻ màn hình', exact: true }).click();
    await room.getByText('Đang mở: Một tab trình duyệt', { exact: true }).waitFor();
    expect((await displayStarted).status()).toBe(200);
    await room.screenshot({ path: join(dir, 'candidate-display-metadata.png'), animations: 'disabled' });
    const displayStopped = displayResponse('screen_share_stopped');
    await room.getByRole('button', { name: 'Dừng chia sẻ màn hình', exact: true }).click();
    expect((await displayStopped).status()).toBe(200);
    await room.screenshot({ path: join(dir, 'candidate-signal-consent.png'), animations: 'disabled' });
    await room.getByRole('button', { name: 'Tắt chia sẻ', exact: true }).click();
    await room.getByRole('button', { name: 'Bật chia sẻ', exact: true }).waitFor();
    const [consent] = await db.query(`SELECT c.granted,c.version FROM interview_meeting_signal_consents c
      JOIN interview_meetings m ON m.id=c.meetingId WHERE m.sessionId=@0`, [session]);
    expect(consent).toEqual({ granted: false, version: 2 });
    await room.getByRole('button', { name: 'Bật camera xem trước', exact: true }).click();
    await room.getByText('Chỉ xem trên máy bạn', { exact: true }).waitFor(); await room.screenshot({ path: join(dir, 'camera-captions.png'), animations: 'disabled' });
    const voice = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/question-speech'));
    await room.getByRole('button', { name: 'Nghe câu hỏi', exact: true }).click(); expect((await voice).status()).toBe(200);
    const play = room.getByRole('button', { name: 'Phát giọng đọc đã tải', exact: true });
    await page.waitForFunction(`window.__meetingQuestionPlayback > 0 || Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'Phát giọng đọc đã tải')`);
    if (await play.isVisible()) await play.click();
    await page.waitForFunction('window.__meetingQuestionPlayback > 0');
    const recordAndStop = async () => {
      await room.getByRole('button', { name: 'Thu âm câu trả lời', exact: true }).click();
      await page.waitForFunction(`document.querySelector('[aria-label="Phòng meeting phỏng vấn"]')?.textContent.match(/Đang thu âm: [1-9]/)`, { timeout: 10000 });
      const reply = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/transcriptions'));
      await room.getByRole('button', { name: 'Dừng và chép lời', exact: true }).click(); return reply;
    };
    expect((await recordAndStop()).status()).toBe(200); const input = room.getByRole('textbox', { name: 'Bản chép lời câu trả lời', exact: true });
    await page.waitForFunction(`document.querySelector('#meeting-transcript')?.value === ${JSON.stringify(transcript)}`);
    expect((await db.query('SELECT COUNT(*) n FROM interview_answers WHERE sessionId=@0', [session]))[0].n).toBe(0);
    await page.reload(); await input.waitFor(); expect(await input.inputValue()).toBe(transcript); expect(await page.evaluate('window.__meetingTracks.length')).toBe(0);
    const edited = transcript + ' Tôi kiểm tra quyền sở hữu trong cùng transaction.'; await input.fill(edited);
    const confirmed = page.waitForResponse((r: { url(): string }) => /\/turns\/[^/]+\/confirm$/.test(r.url()));
    await room.getByRole('button', { name: 'Xác nhận và gửi câu trả lời', exact: true }).click(); expect((await confirmed).status()).toBe(200);
    await page.waitForFunction(`document.querySelector('[aria-label="Phòng meeting phỏng vấn"]')?.textContent.includes('Câu hỏi 2:')`);
    const [answer] = await db.query('SELECT answerText FROM interview_answers WHERE sessionId=@0', [session]); expect(answer.answerText).toBe(edited);
    fixture.offline(true); expect((await recordAndStop()).status()).toBe(503); fixture.offline(false);
    await room.getByRole('alert').waitFor(); expect((await db.query('SELECT status FROM interview_sessions WHERE id=@0', [session]))[0].status).toBe('in_progress');
    expect((await recordAndStop()).status()).toBe(200); await page.waitForFunction(`document.querySelector('#meeting-transcript')?.value === ${JSON.stringify(transcript)}`);
    await room.getByRole('button', { name: 'Thu âm câu trả lời', exact: true }).click(); await room.getByRole('button', { name: 'Dừng và chép lời', exact: true }).waitFor();
    await room.getByRole('button', { name: 'Tạm dừng meeting', exact: true }).click(); await room.getByText('Meeting tạm dừng', { exact: true }).waitFor();
    expect(await page.evaluate('window.__meetingTracks.every(track=>track.readyState==="ended")')).toBe(true);
    await page.reload(); await room.getByText('Meeting tạm dừng', { exact: true }).waitFor(); expect(await page.evaluate('window.__meetingTracks.length')).toBe(0);
    await page.evaluate(`document.documentElement.classList.add('dark');document.documentElement.dataset.theme='dark'`); await page.setViewportSize({ width: 390, height: 844 });
    // The shell collapses its sidebar after a viewport change. Wait for the actual
    // mobile layout before measuring; retain the same width/height acceptance bounds.
    const titleElement = await page.getByText(/^PHÒNG PHỎNG VẤN TRỰC TUYẾN/).elementHandle();
    await page.waitForFunction((element: { getBoundingClientRect(): { width: number; height: number } } | null) => {
      if (!element) return false;
      const bounds = element.getBoundingClientRect();
      return bounds.width >= 280 && bounds.height < 80;
    }, titleElement, { timeout: 5000 });
    const titleBounds = await page.getByText(/^PHÒNG PHỎNG VẤN TRỰC TUYẾN/).boundingBox();
    expect(titleBounds?.width).toBeGreaterThanOrEqual(280); expect(titleBounds?.height).toBeLessThan(80);
    await page.screenshot({ path: join(dir, 'meeting-room-mobile.png'), animations: 'disabled' });
    await room.screenshot({ path: join(dir, 'paused-dark-mobile.png'), animations: 'disabled' }); expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')).toBe(true);
    await room.getByRole('button', { name: 'Tiếp tục meeting', exact: true }).click(); await room.getByText('Meeting đang hoạt động', { exact: true }).waitFor();
    await room.getByRole('button', { name: 'Rời meeting', exact: true }).click(); await page.reload(); await room.getByText('Chưa tham gia meeting', { exact: true }).waitFor();
    const [after] = await db.query('SELECT startedAt,expiresAt,attemptNumber,status FROM interview_sessions WHERE id=@0', [session]); expect(after).toMatchObject({ ...before, status: 'in_progress' });
    const [counts] = await db.query("SELECT (SELECT COUNT(*) FROM interview_answers WHERE sessionId=@0) answers,(SELECT COUNT(*) FROM interview_speech_jobs WHERE sessionId=@0) jobs,(SELECT COUNT(*) FROM recruitment_results WHERE sessionId=@0) results", [session]);
    expect(counts).toEqual({ answers: 1, jobs: 4, results: 0 }); expect(fixture.counts()).toEqual({ transcriptions: 3, syntheses: 1 }); expect(errors).toEqual([]);
    const jobs = await db.query('SELECT operation,status,errorCode,observedModel FROM interview_speech_jobs WHERE sessionId=@0 ORDER BY createdAt', [session]);
    expect(jobs.some((j: { status: string; errorCode: string }) => j.status === 'failed' && j.errorCode === 'SPEECH_UNAVAILABLE')).toBe(true);
    const signals = await db.query(`SELECT t.type,t.roomVersion,t.consentVersion FROM interview_meeting_signals t
      JOIN interview_meetings m ON m.id=t.meetingId WHERE m.sessionId=@0`, [session]);
    expect(signals.some((s: { type: string }) => s.type === 'window_blurred')).toBe(true);
    expect(signals.some((s: { type: string }) => s.type === 'screen_share_browser')).toBe(true);
    expect(signals.some((s: { type: string }) => s.type === 'screen_share_stopped')).toBe(true);
    const admin = randomUUID(), adminEmail = admin + '@fixture.invalid';
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Signal browser admin',@2,'active')", [admin, adminEmail, await hash(password, 10)]);
    await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'", [admin]);
    // Candidate assertions are complete. Close that renderer before opening Admin.
    await context.close(); candidateClosed = true;
    const adminContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, recordVideo: { dir, size: { width: 1280, height: 900 } } });
    try {
      const adminPage = await adminContext.newPage(); adminPage.setDefaultTimeout(20000);
      adminPage.on('pageerror', (error: Error) => errors.push(error.message));
      await adminPage.goto('http://127.0.0.1:3004/login');
      await adminPage.locator('#login-email').fill(adminEmail); await adminPage.locator('#login-password').fill(password);
      await adminPage.getByRole('button', { name: 'Đăng nhập', exact: true }).click(); await adminPage.waitForURL(/\/admin/);
      const openTimeline = async () => {
        const registry = adminPage.getByRole('heading', { name: 'Theo dõi xử lý nghiệp vụ', exact: true }).locator('..');
        await registry.getByRole('combobox', { name: 'Nguồn job nghiệp vụ', exact: true }).selectOption('interview_meeting');
        await registry.getByLabel('Job / hồ sơ / user ID', { exact: true }).fill(session);
        await registry.getByRole('button', { name: 'Lọc job nghiệp vụ', exact: true }).click();
        await registry.getByRole('button', { name: new RegExp('^Lịch sử tín hiệu meeting ' + session + '$', 'i') }).click();
      };
      await adminPage.goto('http://127.0.0.1:3004/admin/ai');
      await openTimeline();
      const timeline = adminPage.getByRole('region', { name: 'Lịch sử tín hiệu trình duyệt', exact: true });
      await timeline.getByText('Cửa sổ mất tiêu điểm', { exact: true }).waitFor();
      await timeline.getByText('Trình duyệt báo mở nguồn một tab', { exact: true }).waitFor();
      await timeline.screenshot({ path: join(dir, 'admin-signals-light.png'), animations: 'disabled' });
      await adminPage.getByRole('radio', { name: 'Tối — theme bảng đen', exact: true }).first().click();
      await timeline.screenshot({ path: join(dir, 'admin-signals-dark.png'), animations: 'disabled' });
      await adminPage.reload(); await openTimeline(); await timeline.getByText('Cửa sổ mất tiêu điểm', { exact: true }).waitFor();
      await adminPage.setViewportSize({ width: 390, height: 844 });
      await timeline.scrollIntoViewIfNeeded(); await adminPage.screenshot({ path: join(dir, 'admin-signals-mobile.png'), animations: 'disabled' });
      expect(await adminPage.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')).toBe(true);
      const [audit] = await db.query("SELECT COUNT(*) total FROM audit_logs WHERE actorId=@0 AND action='interview.meeting.signals.viewed'", [admin]);
      expect(audit.total).toBeGreaterThanOrEqual(2);
    } finally { await adminContext.close(); }
    expect(errors).toEqual([]);
    writeFileSync(join(dir, 'result.json'), JSON.stringify({ status: 'VERIFIED', buildId: readFileSync(join(root, 'V-INTERN FE/.next-qualification/BUILD_ID'), 'utf8').trim(),
      scope: 'Actual Chromium fake devices, PCM multipart HTTP, protocol fixture and SQL draft/edit/confirm. Candidate signal consent and injected browser blur event, audited Admin timeline, refresh, light/dark/mobile, playback/CORS, offline recovery and pause/track cleanup. Speech quality requires the real runtime.', session, counts, jobs, signals, providerCalls: fixture.counts(), pageErrors: errors }, null, 2));
  } catch (error) {
    writeFileSync(join(dir, 'failure.json'), JSON.stringify({ status: 'FAILED', error: error instanceof Error ? error.message : String(error), pageErrors: errors }, null, 2));
    try { if (!page.isClosed()) await page.screenshot({ path: join(dir, 'failure.png'), animations: 'disabled', timeout: 5000 }); } catch { /* Keep original failure. */ } throw error;
  } finally { if (!candidateClosed) await context.close(); await browser.close(); }
}
