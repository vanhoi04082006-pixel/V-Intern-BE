import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { CreateInterviewMeetings1796728500000 } from '../src/database/migrations/1796728500000-CreateInterviewMeetings';
import { TrackInterviewMeetingTurns1796729100000 } from '../src/database/migrations/1796729100000-TrackInterviewMeetingTurns';
import { TrackInterviewSpeechJobs1796777700000 } from '../src/database/migrations/1796777700000-TrackInterviewSpeechJobs';
import { TrackInterviewMeetingSignals1797309900000 } from '../src/database/migrations/1797309900000-TrackInterviewMeetingSignals';
import { TrackMeetingDisplaySignals1797321600000 } from '../src/database/migrations/1797321600000-TrackMeetingDisplaySignals';

describe('Interview meeting persistence — isolated SQL', () => {
  let db: DataSource;
  beforeAll(async () => {
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(process.env.E2E_DB_NAME ?? '') || source.options.type !== 'mssql') throw Error('Fresh owned SQL Server fixture required');
    db = new DataSource({ ...source.options, database: process.env.E2E_DB_NAME, logging: false });
    await db.initialize();
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });
  it('keeps the meeting and command history separate from the existing interview attempt', async () => {
    const [row] = await db.query("SELECT COUNT(*) total FROM sys.tables WHERE name IN('interview_meetings','interview_meeting_commands')");
    expect(row.total).toBe(2);
  });
  it('reverses and reapplies an empty additive migration in one transaction', async () => {
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      const migration = new CreateInterviewMeetings1796728500000();
      const turns = new TrackInterviewMeetingTurns1796729100000();
      const speech = new TrackInterviewSpeechJobs1796777700000();
      const signals = new TrackInterviewMeetingSignals1797309900000();
      const display = new TrackMeetingDisplaySignals1797321600000();
      await display.down(runner); await signals.down(runner); await speech.down(runner); await turns.down(runner); await migration.down(runner);
      await migration.up(runner); await turns.up(runner); await speech.up(runner); await signals.up(runner); await display.up(runner); await runner.commitTransaction();
    } catch (error) { await runner.rollbackTransaction(); throw error; }
    finally { await runner.release(); }
    const [row] = await db.query("SELECT COUNT(*) total FROM sys.tables WHERE name IN('interview_meetings','interview_meeting_commands')");
    expect(row.total).toBe(2);
  });
});
