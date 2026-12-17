import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
export type MailOutcome = { status: 'accepted' | 'retry' | 'dead' | 'uncertain'; code: string };
export interface MailEnvelope { to: string; subject: string; html: string; text: string }
export function classifySmtpError(error: unknown): MailOutcome {
  const e = (error ?? {}) as { code?: string; originalCode?: string; timeoutType?: string; command?: string; responseCode?: number };
  if (e.responseCode && e.responseCode >= 500) return { status: 'dead', code: 'SMTP_REJECTED' };
  if (e.responseCode && e.responseCode >= 400) return { status: 'retry', code: 'SMTP_TEMPORARY' };
  // Nodemailer also reports post-DATA connection loss with command=CONN. That
  // label alone is NOT a protocol-stage guarantee (covered by a real SMTP fixture).
  const setupFailure=(!e.command||e.command==='CONN')&&(
    ['EDNS','EAUTH','ECONNREFUSED'].includes(e.code??'')||e.originalCode==='ECONNREFUSED'||
    e.code==='ETIMEDOUT'&&['CONNECT_TIMEOUT','GREETING_TIMEOUT','UPGRADE_TIMEOUT'].includes(e.timeoutType??'')
  );
  if (setupFailure || ['EHLO', 'HELO', 'AUTH', 'MAIL FROM', 'RCPT TO'].includes(e.command ?? '')) return { status: 'retry', code: 'SMTP_CONNECT_FAILED' };
  // Unknown socket/connection timeout may follow successful acceptance. Keep it uncertain.
  return { status: 'uncertain', code: 'SMTP_ACCEPTANCE_UNKNOWN' };
}

async function resolveSmtpAddress(host: string): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      lookup(host),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 2000); }),
    ]);
    return result?.address;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
export class MailTransport {
  constructor(private readonly config: ConfigService) {}
  configured() { return !!this.config.get<string>('SMTP_HOST') && !!this.config.get<string>('SMTP_FROM'); }
  async send(id: string, envelope: MailEnvelope): Promise<MailOutcome> {
    const host = this.config.get<string>('SMTP_HOST');
    const from = this.config.get<string>('SMTP_FROM');
    if (!host || !from) return { status: 'retry', code: 'SMTP_NOT_CONFIGURED' };
    const secure = this.config.get('SMTP_SECURE', 'true') === 'true';
    const plainLocal = this.config.get('NODE_ENV') !== 'production' && this.config.get('SMTP_DEV_ALLOW_PLAIN', 'false') === 'true' && ['127.0.0.1', '::1', 'localhost'].includes(host);
    const options: SMTPTransport.Options = {
      host, port: Number(this.config.get('SMTP_PORT', secure ? '465' : '587')), secure,
      requireTLS: !secure && !plainLocal,
      auth: this.config.get('SMTP_USER') ? { user: this.config.get<string>('SMTP_USER'), pass: this.config.get<string>('SMTP_PASSWORD') } : undefined,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
      disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false,
    };
    const message = { ...envelope, from, messageId: `<${id}@mail.vintern.local>` };
    try {
      return await this.deliver(options, message);
    } catch (error) {
      const failure = error as { code?: string; command?: string } | null | undefined;
      if (failure?.code !== 'EDNS' || failure.command !== 'CONN' || isIP(host)) return classifySmtpError(error);
      // No SMTP connection was made. The OS resolver can still resolve the host,
      // especially when direct DNS queries time out. Keep the original TLS name.
      const address = await resolveSmtpAddress(host);
      if (!address) return classifySmtpError(error);
      try {
        return await this.deliver({ ...options, host: address, tls: { servername: host, rejectUnauthorized: true } }, message);
      } catch (fallbackError) {
        return classifySmtpError(fallbackError);
      }
    }
  }

  private async deliver(options: SMTPTransport.Options, message: SendMailOptions): Promise<MailOutcome> {
    const transport = nodemailer.createTransport(options);
    try {
      const result = await transport.sendMail(message);
      return result.accepted.length === 1 ? { status: 'accepted', code: 'SMTP_ACCEPTED' } : { status: 'dead', code: 'SMTP_REJECTED' };
    } finally {
      transport.close();
    }
  }
}
