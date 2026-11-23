import { renderMail, sealMail, openMail, type MailContent } from './mail-template';

const key = Buffer.alloc(32, 7).toString('base64');
describe('V-Intern mail boundaries', () => {
  it('renders a GitHub invitation with the session, repository and safe app CTA without requesting passwords', () => {
    const mail = renderMail({ kind: 'github-invitation', name: 'Sinh viên', session: 'Đợt <01>', repository: 'vintern-demo', when: '01/11/2026 08:00 UTC+7', ctaPath: '/github/invitation?session=qa' }, 'http://localhost:3001');
    expect(mail.subject).toContain('[V-Intern] Lời mời');
    expect(mail.text).toContain('vintern-demo'); expect(mail.text).toContain('01/11/2026');
    expect(mail.html).toContain('Đợt &lt;01&gt;');
    expect(mail.text).toContain('email mời gốc của GitHub');
    expect(mail.html).toContain('http://localhost:3001/github/invitation?session=qa');
  });
  it('encodes untrusted values in HTML and produces separate readable text', () => {
    const result = renderMail({ kind: 'schedule', name: '<img src=x onerror=alert(1)>', role: 'Backend', when: '25/10/2026 09:00 · Asia/Ho_Chi_Minh', ctaPath: '/login' }, 'http://localhost:3001');
    expect(result.html).toContain('&lt;img'); expect(result.html).not.toContain('<img');
    expect(result.text).toContain('15 phút'); expect(result.subject).toContain('Lịch phỏng vấn');
    expect(result.text).toContain('Đăng nhập V-Intern: http://localhost:3001/login');
    expect(result.html).toContain('name="viewport"');
  });
  it.each(['https://evil.test/login', '//evil.test/login', '/\\evil.test', '/login\r\nBcc:x'])('rejects off-origin or injected CTA %s', ctaPath => {
    expect(() => renderMail({ kind: 'verify', name: 'Ứng viên', ctaPath }, 'https://vintern.test')).toThrow();
  });
  it.each<[MailContent['kind'], string]>([
    ['verify', 'Xác minh và theo dõi hồ sơ'],
    ['schedule', 'Đăng nhập V-Intern'],
    ['credentials', 'Đăng nhập V-Intern'],
    ['existing-account', 'Đăng nhập V-Intern'],
    ['cancelled', 'Theo dõi hồ sơ'],
    ['github-invitation', 'Xem lời mời trong V-Intern'],
    ['cv-rejected', 'Về trang ứng tuyển'],
  ])('renders %s in the shared frame with a task-specific action', (kind, action) => {
    const mail = renderMail({ kind, name: 'Ứng viên', ctaPath: '/apply?view=a&step=b' }, 'https://vintern.test');
    expect(mail.html).toContain('Sổ tay hành trình');
    expect(mail.html).toContain('role="presentation"');
    expect(mail.html).toContain(`href="https://vintern.test/apply?view=a&amp;step=b"`);
    expect(mail.text).toContain(`${action}: https://vintern.test/apply?view=a&step=b`);
  });
  it('keeps the temporary password out of the subject and preview, and preserves distinct rejection lines', () => {
    const credentials = renderMail({ kind: 'credentials', name: 'Ứng viên', ctaPath: '/login', username: 'qa@example.test', password: 'sample<&>"' }, 'https://vintern.test');
    expect(credentials.subject).not.toContain('sample');
    expect(credentials.html.split('mso-hide:all')[1]?.split('</span>')[0]).not.toContain('sample');
    expect(credentials.html).toContain('sample&lt;&amp;&gt;&quot;');
    expect(credentials.text).toContain('Mật khẩu tạm: sample<&>"');
    const rejection = renderMail({ kind: 'cv-rejected', name: 'Ứng viên', ctaPath: '/apply', reason: 'Bố cục: <thiếu mục>\r\nNội dung: thiếu ví dụ' }, 'https://vintern.test');
    expect(rejection.html).toContain('Bố cục: &lt;thiếu mục&gt;<br>Nội dung: thiếu ví dụ');
    expect(rejection.text).toContain('Bố cục: <thiếu mục>\r\nNội dung: thiếu ví dụ');
  });
  it('authenticates ciphertext and purpose, and does not store plaintext credentials', () => {
    const secret = { password: 'temporary-test-password' }; const sealed = sealMail(secret, key, 'job-1');
    expect(sealed).not.toContain(secret.password); expect(openMail(sealed, key, 'job-1')).toEqual(secret);
    expect(() => openMail(sealed, key, 'job-2')).toThrow();
    expect(() => openMail(sealed.slice(0, -3) + 'AAA', key, 'job-1')).toThrow();
  });
});
