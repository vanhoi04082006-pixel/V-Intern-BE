import { ConfigService } from '@nestjs/config';
import { lookup } from 'node:dns/promises';
import nodemailer from 'nodemailer';
import { classifySmtpError, MailTransport } from './mail-transport';

jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));
describe('SMTP acceptance ambiguity', () => {
  it('does not retry a DATA timeout or unknown connection loss', () => {
    expect(classifySmtpError({ code: 'ETIMEDOUT', command: 'DATA' }).status).toBe('uncertain');
    expect(classifySmtpError({ code: 'ECONNECTION', command: 'DATA' }).status).toBe('uncertain');
    expect(classifySmtpError(Error('socket lost')).status).toBe('uncertain');
  });
  it('retries definite temporary rejection and pre-DATA failure only', () => {
    expect(classifySmtpError({ responseCode: 451, command: 'DATA' }).status).toBe('retry');
    expect(classifySmtpError({ code:'ESOCKET', originalCode:'ECONNREFUSED', command: 'CONN' }).status).toBe('retry');
    expect(classifySmtpError({ responseCode: 550 }).status).toBe('dead');
  });
  it('does not use generic CONN as proof of pre-DATA failure after actual Nodemailer interruption',()=>{
    for(const error of [{command:'CONN'},{code:'ECONNECTION',command:'CONN'},{code:'ETIMEDOUT',command:'CONN',timeoutType:'SOCKET_TIMEOUT'},{code:'ESOCKET',originalCode:'ECONNRESET',command:'CONN'},{code:'ECONNECTION'}])expect(classifySmtpError(error)).toEqual({status:'uncertain',code:'SMTP_ACCEPTANCE_UNKNOWN'});
  });
  it('retries only explicit pre-send DNS/refusal/authentication and setup timeout evidence',()=>{
    for(const error of [{code:'EDNS',command:'CONN'},{code:'EAUTH'},{code:'ECONNREFUSED'},{code:'ETIMEDOUT',command:'CONN',timeoutType:'CONNECT_TIMEOUT'},{code:'ETIMEDOUT',command:'CONN',timeoutType:'GREETING_TIMEOUT'}])expect(classifySmtpError(error).status).toBe('retry');
  });
});

describe('SMTP system resolver fallback', () => {
  const config = new ConfigService({ SMTP_HOST: 'smtp.example.test', SMTP_FROM: 'system@example.test', SMTP_SECURE: 'false' });
  const envelope = { to: 'student@example.test', subject: 'Lịch phỏng vấn', html: '<p>Lịch phỏng vấn</p>', text: 'Lịch phỏng vấn' };
  const createTransport = jest.spyOn(nodemailer, 'createTransport');
  const resolve = jest.mocked(lookup);
  const sendMail = jest.fn();
  const close = jest.fn();

  beforeEach(() => {
    jest.resetAllMocks();
    createTransport.mockReturnValue({ sendMail, close } as unknown as ReturnType<typeof nodemailer.createTransport>);
  });

  it('retries a pre-connection DNS error with the OS resolver and verifies the configured TLS name', async () => {
    resolve.mockImplementation(async () => ({ address: '192.0.2.30', family: 4 }));
    sendMail.mockRejectedValueOnce({ code: 'EDNS', command: 'CONN' }).mockResolvedValueOnce({ accepted: [envelope.to] });

    await expect(new MailTransport(config).send('mail-id', envelope)).resolves.toEqual({ status: 'accepted', code: 'SMTP_ACCEPTED' });
    expect(resolve).toHaveBeenCalledWith('smtp.example.test');
    expect(createTransport).toHaveBeenNthCalledWith(2, expect.objectContaining({
      host: '192.0.2.30', requireTLS: true, tls: { servername: 'smtp.example.test', rejectUnauthorized: true },
    }));
    expect(sendMail.mock.calls[1]).toEqual(sendMail.mock.calls[0]);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('preserves the normal outbox retry when both resolvers fail', async () => {
    resolve.mockRejectedValue({ code: 'EAI_AGAIN' });
    sendMail.mockRejectedValue({ code: 'EDNS', command: 'CONN' });

    await expect(new MailTransport(config).send('mail-id', envelope)).resolves.toEqual({ status: 'retry', code: 'SMTP_CONNECT_FAILED' });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('does not start another send when delivery at DATA is ambiguous', async () => {
    sendMail.mockRejectedValue({ code: 'ETIMEDOUT', command: 'DATA' });

    await expect(new MailTransport(config).send('mail-id', envelope)).resolves.toEqual({ status: 'uncertain', code: 'SMTP_ACCEPTANCE_UNKNOWN' });
    expect(resolve).not.toHaveBeenCalled();
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});
