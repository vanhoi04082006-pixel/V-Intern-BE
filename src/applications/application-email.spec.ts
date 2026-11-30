import 'reflect-metadata';
import { validateSync } from 'class-validator';
import { ApplyDto, AccessRequestDto } from './application.dto';
import { ApplicationsService } from './applications.service';
import { applicationEmail } from './application-email';

const payload = { roundId: 'c74065cd-3b26-48ca-b4c4-f80fe8b15e94', fullName: 'QA Candidate', consentVersion: 'cv-consent-v1' };
it.each(['124001276@lachong.edu.vn', '00124001276@LACHONG.EDU.VN'])('accepts new institutional application %s', email => {
  expect(validateSync(Object.assign(new ApplyDto(), payload, { email }))).toEqual([]);
});
it.each(['124001276@gmail.com','124001276@lachong.edu.vn.evil.test','a124001276@lachong.edu.vn','124+1@lachong.edu.vn','１２４@lachong.edu.vn','124 001@lachong.edu.vn','1'.repeat(65)+'@lachong.edu.vn'])('rejects new CV email %s at the DTO boundary', email => {
  expect(validateSync(Object.assign(new ApplyDto(), payload, { email })).some(error => error.property === 'email')).toBe(true);
});
it('keeps access requests for existing non-institutional applicants valid', () => {
  expect(validateSync(Object.assign(new AccessRequestDto(), { roundId: payload.roundId, email: 'legacy@example.test' }))).toEqual([]);
});
it('normalizes only domain casing and preserves the student code', () => {
  expect(applicationEmail('00124001276@LACHONG.EDU.VN')).toBe('00124001276@lachong.edu.vn');
});
it('rejects a trailing newline from a direct caller', () => {
  expect(() => applicationEmail('124001276@lachong.edu.vn\n')).toThrow();
});
it('looks up an old applicant using their original email during recovery', async () => {
  const em = { query: jest.fn().mockResolvedValue([]) }, db = { transaction: jest.fn(async callback => callback(em)) };
  const service = new ApplicationsService(db as never, {} as never, {} as never, {} as never, {} as never);
  await expect(service.requestAccess(payload.roundId, ' Legacy@example.test ')).resolves.toEqual({ accepted: true });
  expect(em.query).toHaveBeenCalledWith(expect.any(String), [payload.roundId, 'legacy@example.test']);
});
it('rejects a direct service caller before SQL, file storage or mail', async () => {
  const db = { query: jest.fn() }, mail = { ready: jest.fn() }, storage = { extract: jest.fn(), save: jest.fn() };
  const service = new ApplicationsService(db as never, mail as never, storage as never, {} as never, {} as never);
  await expect(service.apply({ ...payload, email: 'candidate@gmail.com' }, { buffer: Buffer.from('cv'), mimetype: 'application/pdf', originalname: 'cv.pdf' })).rejects.toMatchObject({ response: { code: 'APPLICATION_EMAIL_DOMAIN' } });
  expect(db.query).not.toHaveBeenCalled();expect(mail.ready).not.toHaveBeenCalled();expect(storage.extract).not.toHaveBeenCalled();expect(storage.save).not.toHaveBeenCalled();
});
