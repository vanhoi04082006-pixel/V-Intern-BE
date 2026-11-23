import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface MailContent {
  kind: 'verify' | 'schedule' | 'credentials' | 'existing-account' | 'cancelled' | 'github-invitation' | 'cv-rejected';
  name: string;
  ctaPath: string;
  role?: string;
  when?: string;
  username?: string;
  password?: string;
  session?: string;
  repository?: string;
  reason?: string;
}
const escape = (v: string) => v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

type MailDetails = { title: string; action: string; intro: string; guidance?: string; facts?: [string, string | undefined][] };

function describeMail(content: MailContent): MailDetails {
  switch (content.kind) {
    case 'verify':
      return {
        title: 'Xác minh email ứng tuyển', action: 'Xác minh và theo dõi hồ sơ',
        intro: 'Bạn vừa nộp hồ sơ tại V-Intern. Hãy xác minh email để hệ thống phân tích CV và xếp lịch nếu bạn đủ điều kiện.',
        guidance: 'Liên kết có hiệu lực trong 24 giờ và chỉ dùng được một lần.',
      };
    case 'schedule':
      return {
        title: 'Lịch phỏng vấn của bạn', action: 'Xem hồ sơ ứng tuyển',
        intro: 'V-Intern đã xác nhận lịch phỏng vấn của bạn. Thông tin đăng nhập được gửi trong một email riêng.',
        facts: [['Vai trò', content.role], ['Thời gian', content.when]],
        guidance: 'Chuẩn bị CV, máy tính và kết nối mạng ổn định. Nếu đến trễ từ 15 phút khi chưa bắt đầu, hồ sơ sẽ được hoãn sang đợt sau.',
      };
    case 'credentials':
      return {
        title: 'Thông tin đăng nhập phỏng vấn của bạn', action: 'Đăng nhập V-Intern',
        intro: 'Dùng tài khoản dưới đây để đăng nhập và chuẩn bị cho buổi phỏng vấn.',
        facts: [['Tài khoản', content.username], ['Mật khẩu tạm', content.password]],
        guidance: 'Đổi mật khẩu ngay lần đăng nhập đầu tiên. Giữ riêng thông tin đăng nhập trong email này.',
      };
    case 'existing-account':
      return {
        title: 'Thông tin đăng nhập phỏng vấn của bạn', action: 'Đăng nhập V-Intern',
        intro: 'Bạn đã có tài khoản V-Intern. Hãy đăng nhập bằng mật khẩu hiện tại.',
        guidance: 'Nếu quên mật khẩu, liên hệ quản trị viên để được hỗ trợ.',
      };
    case 'cancelled':
      return {
        title: 'Lịch phỏng vấn đã được hủy', action: 'Theo dõi hồ sơ',
        intro: 'Lịch hẹn cũ đã hết hiệu lực. Bạn có thể theo dõi hồ sơ để nhận lịch mới.',
      };
    case 'github-invitation':
      return {
        title: 'Lời mời cộng tác dự án GitHub', action: 'Xem lời mời trong V-Intern',
        intro: 'Mở V-Intern để kiểm tra tài khoản GitHub đã liên kết, sau đó chấp nhận email mời gốc của GitHub được gửi riêng.',
        facts: [['Phiên thực tập', content.session], ['Repository', content.repository], ['Hạn chấp nhận', content.when]],
        guidance: 'Nếu lời mời đã hết hạn hoặc bạn gặp lỗi khi mở, hãy liên hệ giảng viên để được mời lại.',
      };
    case 'cv-rejected':
      return {
        title: 'Kết quả sàng lọc CV', action: 'Xem hồ sơ ứng tuyển',
        intro: 'Hồ sơ của bạn chưa qua vòng sàng lọc CV.',
        facts: [['Lý do và góp ý', content.reason]],
      };
  }
}

const emailPalette = {
  paper: '#fbfaf4', card: '#fffef9', ink: '#17171c', muted: '#5a5a64',
  blue: '#1743c4', marker: '#e9f0fe', white: '#ffffff',
};
const safeLines = (value: string) => escape(value).replace(/\r\n|\r|\n/g, '<br>');

export function renderMail(content: MailContent, origin: string) {
  const base = new URL(origin);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.pathname !== '/') throw Error('MAIL_ORIGIN_INVALID');
  if (!content.ctaPath.startsWith('/') || content.ctaPath.startsWith('//') || /[\\\r\n]/.test(content.ctaPath)) throw Error('MAIL_CTA_INVALID');
  const link = new URL(content.ctaPath, base);
  if (link.origin !== base.origin) throw Error('MAIL_CTA_INVALID');
  const details = describeMail(content);
  const subject = `[V-Intern] ${content.kind === 'schedule' ? `Lịch phỏng vấn • ${content.role ?? ''} • ${content.when ?? ''}` : details.title}`.replace(/[\r\n]/g, ' ').slice(0, 240);
  const greeting = `Xin chào ${content.name},`;
  const footer = 'Nếu bạn không nhận ra yêu cầu này, hãy bỏ qua thư. Không gửi mật khẩu hoặc mã xác minh qua email trả lời.';
  const facts = (details.facts ?? []).filter((entry): entry is [string, string] => Boolean(entry[1]));
  const { paper, card, ink, muted, blue, marker, white } = emailPalette;
  const factsHtml = facts.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0;border-collapse:separate"><tr>
    <td class="mail-note" bgcolor="${marker}" style="padding:16px 18px;background-color:${marker};border-left:4px solid ${blue};border-radius:4px;color:${ink};word-wrap:break-word">
      ${facts.map(([label, value]) => `<p style="margin:0 0 10px"><strong>${escape(label)}</strong><br>${safeLines(value)}</p>`).join('\n')}
    </td></tr></table>` : '';
  const html = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escape(details.title)}</title>
<style>
  @media(max-width:440px){.mail-gutter{padding:12px!important}.mail-content{padding:22px 22px 0!important}.mail-tail{padding:0 22px 20px!important}}
  @media(prefers-color-scheme:dark){.mail-page{background-color:#131318!important}.mail-card{background-color:#20202a!important;color:#f2f1e9!important;border-color:#8b8b96!important}.mail-note{background-color:#292f49!important;color:#f2f1e9!important;border-color:#7d97ff!important}.mail-brand{color:#a9b9ff!important}.mail-footer{color:#b9b9c4!important;border-color:#666670!important}.mail-button{background-color:#a9b9ff!important;color:#17171c!important}}
</style></head>
<body class="mail-page" bgcolor="${paper}" style="margin:0;background-color:${paper}">
<span style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escape(details.title)} · V-Intern</span>
<table role="presentation" class="mail-page" bgcolor="${paper}" width="100%" cellpadding="0" cellspacing="0" style="background-color:${paper};width:100%"><tr>
  <td class="mail-gutter" align="center" style="padding:24px 14px">
    <!--[if mso]><table role="presentation" width="560" align="center"><tr><td><![endif]-->
    <table role="presentation" class="mail-card" bgcolor="${card}" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;border:2px solid ${ink};border-radius:14px;background-color:${card};color:${ink};font:16px/1.55 Arial,sans-serif;table-layout:fixed">
      <tr><td class="mail-content" style="padding:26px 30px 0">
        <p class="mail-brand" style="margin:0;font-size:22px;font-weight:800;line-height:1.2;color:${blue}">V-Intern</p>
        <p class="mail-brand" style="margin:4px 0 18px;font-size:13px;color:${muted}">Sổ tay hành trình</p>
        <h1 style="margin:0 0 14px;font-size:26px;line-height:1.2">${escape(details.title)}</h1>
        <p style="margin:0 0 10px;word-wrap:break-word">${escape(greeting)}</p>
        <p style="margin:0 0 12px">${escape(details.intro)}</p>
        ${factsHtml}
        ${details.guidance ? `<p style="margin:0 0 16px">${escape(details.guidance)}</p>` : ''}
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0 24px"><tr><td class="mail-button" bgcolor="${blue}" style="border-radius:8px;background-color:${blue};mso-padding-alt:12px 18px">
          <a class="mail-button" href="${escape(link.href)}" style="display:inline-block;border-radius:8px;background-color:${blue};color:${white};font-size:15px;font-weight:bold;text-decoration:none;padding:12px 18px">${escape(details.action)}</a>
        </td></tr></table>
      </td></tr>
      <tr><td class="mail-tail" style="padding:0 30px 22px"><p class="mail-footer" style="margin:0;padding-top:12px;border-top:1px dashed #b0afba;color:${muted};font-size:13px;line-height:1.5">${escape(footer)}</p></td></tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table></body></html>`;
  const text = ['V-Intern · Sổ tay hành trình', details.title, greeting, details.intro,
    facts.map(([label, value]) => `${label}: ${value}`).join('\n'), details.guidance,
    `${details.action}: ${link.href}`, footer].filter(Boolean).join('\n\n');
  return { subject, html, text };
}
function encryptionKey(raw: string): Buffer {
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw Error('MAIL_ENCRYPTION_KEY_REQUIRED');
  return key;
}
export function sealMail(value: unknown, key: string, purpose: string): string {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey(key), iv);
  cipher.setAAD(Buffer.from(purpose.toLowerCase()));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}
export function openMail(value: string, key: string, purpose: string): unknown {
  const bytes = Buffer.from(value, 'base64'), decipher = createDecipheriv('aes-256-gcm', encryptionKey(key), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(purpose.toLowerCase())); decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
}
