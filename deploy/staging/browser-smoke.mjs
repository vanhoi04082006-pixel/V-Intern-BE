import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const origin = new URL(process.env.VINTERN_STAGING_ORIGIN ?? "https://localhost:8443");
const mailbox = new URL(process.env.VINTERN_STAGING_MAILBOX ?? "http://127.0.0.1:18025");
assert.equal(origin.protocol, "https:");
assert.equal(origin.hostname, "localhost");
assert.equal(mailbox.hostname, "127.0.0.1");
assert.match(process.env.VINTERN_STAGING_LEAF_SPKI ?? "", /^[A-Za-z0-9+/]{43}=$/);
assert.ok(process.env.BOOTSTRAP_ADMIN_PASSWORD);
const evidenceDir = process.env.VINTERN_STAGING_BROWSER_EVIDENCE;
const frontend = process.env.VINTERN_STAGING_FE_CONTEXT;
assert.ok(evidenceDir && frontend);
const fromFrontend = createRequire(path.resolve(frontend, "package.json"));
const fromBackend = createRequire(new URL("../../package.json", import.meta.url));
const { chromium, expect } = fromFrontend("@playwright/test");
const PDFDocument = fromBackend("pdfkit");
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const clickRequest = (page, route, click, method = "POST") => Promise.all([
  page.waitForResponse((res) => res.request().method() === method && route.test(new URL(res.url()).pathname)),
  click(),
]).then(([res]) => res);
const localTime = (time) => new Date(time + 7 * 3600000).toISOString().slice(0, 16);

const result = { environment: "Local Staging", checks: [], browserErrors: [], faultResponses: [] };
await mkdir(evidenceDir, { recursive: true });
const browser = await chromium.launch({
  args: [`--ignore-certificate-errors-spki-list=${process.env.VINTERN_STAGING_LEAF_SPKI}`],
});
const pageFor = async (role, width, colorScheme) => {
  const context = await browser.newContext({ viewport: { width, height: 920 }, colorScheme, timezoneId: "Asia/Bangkok" });
  const page = await context.newPage();
  page.on("pageerror", (error) => result.browserErrors.push({ role, type: error.name }));
  return page;
};
const signIn = async (page, email, password) => {
  await page.goto(new URL("/login", origin).href);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Mật khẩu", { exact: true }).fill(password);
  assert.equal((await clickRequest(page, /\/auth\/login$/, () => button(page, "Đăng nhập").click())).status(), 200);
};
const test = async (name, run) => {
  try {
    await run();
    result.checks.push({ name, status: "PASS" });
  } catch (error) {
    result.checks.push({ name, status: "FAIL", reason: error.name });
    throw error;
  }
};
const tag = randomBytes(4).toString("hex");
const teacherEmail = `instructor-${tag}@vintern.test`;
const candidateEmail = `cv-${tag}@vintern.test`;
const teacherPassword = `R7!${randomBytes(18).toString("hex")}`;
const title = `Đợt Local Staging ${tag}`;
const doc = new PDFDocument();
const chunks = [];
const pdf = new Promise((resolve) => doc.on("data", (chunk) => chunks.push(chunk)).on("end", () => resolve(Buffer.concat(chunks))));
doc.text("React and TypeScript development for university projects. I wrote unit tests and worked with SQL Server, accessibility checks and web API integration. Evidence is synthetic.");
doc.end();
const cv = { name: "staging.pdf", mimeType: "application/pdf", buffer: await pdf };
const readMail = async (pattern) => {
  const response = await fetch(new URL("/api/v1/messages?limit=100", mailbox));
  if (!response.ok) return null;
  for (const message of (await response.json()).messages ?? []) {
    if (!message.To?.some((recipient) => recipient.Address === candidateEmail)) continue;
    const details = await fetch(new URL(`/api/v1/message/${message.ID}`, mailbox));
    if (details.ok) {
      const match = (await details.json()).Text?.match(pattern)?.[1];
      if (match) return match;
    }
  }
  return null;
};

try {
  const publicPage = await pageFor("public", 375, "light");
  await test("Mobile public route and anonymous navigation trace", async () => {
    await publicPage.context().tracing.start({ screenshots: true, snapshots: true });
    try {
      await publicPage.goto(new URL("/login", origin).href);
      await button(publicPage, "Ứng Tuyển Ngay").click();
      assert.equal(await publicPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      await publicPage.screenshot({ path: path.join(evidenceDir, "public-mobile-light.png") });
    } finally {
      await publicPage.context().tracing.stop({ path: path.join(evidenceDir, "public-navigation.zip") });
    }
  });
  const admin = await pageFor("admin", 1440, "dark");
  const teacher = await pageFor("instructor", 1440, "light");
  const candidate = await pageFor("candidate", 375, "dark");
  await test("Admin creates an instructor in the real API", async () => {
    await signIn(admin, "admin@vintern.test", process.env.BOOTSTRAP_ADMIN_PASSWORD);
    await admin.goto(new URL("/admin/users", origin).href);
    await button(admin, "Thêm người dùng").click();
    const dialog = admin.getByRole("dialog");
    await dialog.locator("#new-user-name").fill("Giảng viên Local Staging");
    await dialog.locator("#new-user-email").fill(teacherEmail);
    await dialog.locator("#new-user-username").fill(`stage-${tag}`);
    await dialog.locator("#new-user-password").fill(teacherPassword);
    await button(dialog, "Giảng viên").click();
    assert.equal((await clickRequest(admin, /\/users$/, () => button(dialog, "Tạo tài khoản").click())).status(), 201);
  });
  await test("Instructor creates and opens the recruitment round", async () => {
    await signIn(teacher, teacherEmail, teacherPassword);
    await teacher.goto(new URL("/instructor/recruitment-rounds", origin).href);
    await button(teacher, "Tạo đợt").click();
    const dialog = teacher.getByRole("dialog");
    await dialog.locator("#round-name").fill(title);
    await dialog.locator("#round-opens").fill(localTime(Date.now() - 3600000));
    await dialog.locator("#round-closes").fill(localTime(Date.now() + 86400000));
    assert.equal((await clickRequest(teacher, /\/recruitment-rounds$/, () => button(dialog, "Tạo đợt").click())).status(), 201);
    await button(teacher, "Mở khung giờ").click();
    await dialog.locator("#slot-role").selectOption("frontend");
    await dialog.locator("#slot-starts").fill(localTime(Date.now() + 3 * 3600000));
    await dialog.locator("#slot-ends").fill(localTime(Date.now() + 4 * 3600000));
    assert.equal((await clickRequest(teacher, /\/slots$/, () => button(dialog, "Mở khung giờ").click())).status(), 201);
    await button(teacher, `Đổi trạng thái đợt ${title}`).click();
    assert.equal((await clickRequest(teacher, /\/status$/, () => teacher.getByRole("menuitem", { name: "Đang mở" }).click())).status(), 201);
  });
  await test("Admin publishes rubric, candidate uploads and receives verification mail", async () => {
    const navigation = admin.getByRole("navigation", { name: "Điều hướng chính" });
    await button(navigation, "Vòng tuyển dụng").click();
    await button(admin.getByRole("row").filter({ hasText: title }), "Chi tiết").click();
    await admin.getByText("Quy chuẩn sàng lọc CV", { exact: true }).click();
    const published = await clickRequest(admin, /\/cv-rubric$/, () => button(admin, "Công bố quy chuẩn").click());
    assert.ok(published.ok());
    await candidate.goto(new URL("/apply", origin).href);
    await button(candidate, `Chọn đợt ${title}`).click();
    await candidate.locator("#apply-fullname").fill("Ứng viên tổng hợp Local Staging");
    await candidate.locator("#apply-email").fill(candidateEmail);
    await candidate.locator("#apply-cv").setInputFiles(cv);
    await button(candidate, "Nộp hồ sơ").click();
    await expect(candidate.getByText("Cần đánh dấu đồng ý xử lý CV trước khi nộp.", { exact: true })).toBeVisible();
    await candidate.getByRole("checkbox").check();
    assert.equal((await clickRequest(candidate, /\/applications$/, () => button(candidate, "Nộp hồ sơ").click())).status(), 201);
    let verification;
    await expect.poll(async () => {
      verification = await readMail(/#verify=([\w-]+)/);
      return Boolean(verification);
    }, { timeout: 60000 }).toBe(true);
    await candidate.goto(new URL(`/apply#verify=${verification}`, origin).href);
    await expect(candidate.getByRole("heading", { name: "Hồ sơ của bạn", exact: true })).toBeVisible();
  });
  await test("CV worker reaches booking through the published fixture pipeline", async () => {
    await expect.poll(async () => {
      await button(candidate, "Làm mới").click();
      return candidate.getByText("Đã đặt lịch phỏng vấn", { exact: true }).isVisible();
    }, { timeout: 90000, intervals: [3000] }).toBe(true);
    await candidate.screenshot({ path: path.join(evidenceDir, "candidate-booked-mobile-dark.png") });
  });
  await test("Student reads credentials, changes the password and views the waiting screen", async () => {
    let password;
    await expect.poll(async () => {
      password = await readMail(/Mật khẩu tạm:\s*([\w-]+)/);
      return Boolean(password);
    }, { timeout: 60000 }).toBe(true);
    await signIn(candidate, candidateEmail, password);
    const replacement = `S8!${randomBytes(18).toString("hex")}`;
    await candidate.getByLabel("Mật khẩu hiện tại", { exact: true }).fill(password);
    await candidate.getByLabel("Mật khẩu mới", { exact: true }).fill(replacement);
    await candidate.getByLabel("Xác nhận mật khẩu mới", { exact: true }).fill(replacement);
    assert.ok((await clickRequest(candidate, /\/auth\/change-password$/, () => button(candidate, "Đổi mật khẩu").click())).ok());
    await expect(candidate.getByText(/Mật khẩu đã được đổi/)).toBeVisible();
    await signIn(candidate, candidateEmail, replacement);
    await candidate.goto(new URL("/intern/onboarding/interview", origin).href);
    await expect(candidate.getByText("Chờ đến giờ", { exact: true })).toBeVisible();
    await expect(button(candidate, "Bắt đầu phỏng vấn mới")).toBeDisabled();
  });
  if (process.env.VINTERN_STAGING_WSL_ADVANCE_SCRIPT) {
    await test("Student completes the interview and sees the result", async () => {
      execFileSync("wsl.exe", [
        "-d", "VIntern-Grader", "-u", "root", "--", "bash",
        process.env.VINTERN_STAGING_WSL_ADVANCE_SCRIPT,
        "/srv/vintern-local-staging/private", candidateEmail,
      ], { timeout: 20000, stdio: "pipe" });
      await button(candidate, "Kiểm tra lại lịch").click();
      await expect(candidate.getByText("Có thể vào phỏng vấn", { exact: true })).toBeVisible();
      await button(candidate, "Bắt đầu phỏng vấn mới").click();
      const started = await clickRequest(candidate, /\/recruitment\/me\/interviews$/, () => button(candidate.getByRole("dialog"), "Bắt đầu ngay").click());
      assert.ok(started.ok());
      const { session } = await started.json();
      assert.ok(session?.id && session.questionCount > 0 && session.questionCount <= 12);
      await button(candidate, "Nhận câu hỏi đầu tiên").click();
      for (let index = 1; index <= session.questionCount; index++) {
        await expect(candidate.getByText(`Câu ${index}/${session.questionCount}`, { exact: true }).last()).toBeVisible({ timeout: 20000 });
        await candidate.getByRole("textbox", { name: "Ô câu trả lời phỏng vấn" })
          .fill(`Câu ${index}. I define requirements, validate data, write a small React component and verify it with tests.`);
        const saved = await clickRequest(candidate, /\/answers\/[\w-]+$/, () => button(candidate, "Lưu câu trả lời").click(), "PUT");
        assert.ok(saved.ok());
        if (index < session.questionCount) await candidate.getByRole("button", { name: /câu (hỏi )?tiếp theo/i }).click();
      }
      await button(candidate, "Nộp bài").click();
      const submitted = await clickRequest(candidate, /\/submit$/, () => button(candidate.getByRole("dialog"), "Nộp bài").click());
      assert.ok(submitted.ok());
      await expect(candidate.getByText("Tổng điểm", { exact: true })).toBeVisible({ timeout: 25000 });
      await expect(candidate.getByText("Đạt", { exact: true }).first()).toBeVisible();
      await candidate.screenshot({ path: path.join(evidenceDir, "student-interview-result.png") });
      result.interview = { answers: session.questionCount, syntheticSlotClock: true, passed: true };
    });
    await test("Student cannot receive projects before completing orientation", async () => {
      await candidate.goto(new URL("/intern", origin).href);
      await expect(candidate.getByRole("heading", { name: "Nội quy trước khi nhận dự án" })).toBeVisible();
      await expect(button(candidate, "Nộp bài")).toBeDisabled();
      await candidate.getByLabel("Tôi đã đọc nội quy").check();
      const quiz = candidate.locator("#workspace-content fieldset");
      for (const [index, option] of [1, 2, 0, 2, 0].entries()) await quiz.nth(index).getByRole("radio").nth(option).check();
      await button(candidate, "Nộp bài").click();
      await expect(candidate.getByText(/Bạn đúng 3\/5/)).toBeVisible();
      await quiz.nth(0).getByRole("radio").first().check();
      await button(candidate, "Nộp lại bài").click();
      await expect(candidate.getByText(/Đã đạt 4\/5/)).toBeVisible();
    });
  }
  const faults = {
    QA_FAIL_TIMEOUT: "AI_PROVIDER_TIMEOUT",
    QA_FAIL_NETWORK: "AI_PROVIDER_UNAVAILABLE",
    QA_FAIL_429: "AI_PROVIDER_RATE_LIMITED",
    QA_FAIL_500: "AI_PROVIDER_UNAVAILABLE",
    QA_FAIL_502: "AI_PROVIDER_UNAVAILABLE",
    QA_FAIL_503: "AI_PROVIDER_UNAVAILABLE",
    QA_FAIL_504: "AI_PROVIDER_UNAVAILABLE",
    QA_FAIL_JSON: "AI_INVALID_RESPONSE",
    QA_FAIL_PARTIAL: "AI_INVALID_RESPONSE",
    QA_FAIL_SCORE: "AI_INVALID_RESPONSE",
  };
  await admin.getByLabel("CV mẫu").setInputFiles(cv);
  const rubricForm = admin.locator("form").filter({ has: admin.getByLabel("Ví dụ chấm") });
  for (const [scenario, code] of Object.entries(faults)) {
    await test(`Rubric preview ${scenario}`, async () => {
      await admin.getByLabel("Ví dụ chấm").fill(scenario);
      const preview = () => clickRequest(admin, /\/cv-rubric\/preview$/, () => button(admin, "Chấm thử").click());
      let response = await preview(), body = await response.json();
      if (response.status() === 429 && body.code === "RATE_LIMITED") {
        const reset = Number(response.headers()["retry-after"]);
        const waitSeconds = reset > 0 && reset <= 60 ? reset : 60;
        result.faultResponses.push({ scenario: "APPLICATION_RATE_LIMIT", status: 429, code: body.code });
        await expect(rubricForm.getByRole("alert")).toBeVisible();
        await delay((waitSeconds + 1) * 1000);
        response = await preview();
        body = await response.json();
      }
      result.faultResponses.push({
        scenario, status: response.status(), code: /^[A-Z_]+$/.test(body.code) ? body.code : null,
      });
      assert.equal(response.status(), 503);
      assert.equal(body.code, code);
      await expect(rubricForm.getByRole("alert")).toBeVisible();
      await expect(button(admin, "Chấm thử")).toBeEnabled();
    });
  }
  await test("Preview recovers after transport failures", async () => {
    await admin.getByLabel("Ví dụ chấm").fill("");
    assert.ok((await clickRequest(admin, /\/cv-rubric\/preview$/, () => button(admin, "Chấm thử").click())).ok());
    await expect(admin.getByText(/Điểm thử 100\/100/)).toBeVisible();
    await admin.screenshot({ path: path.join(evidenceDir, "admin-rubric-dark.png") });
  });
} catch {
  process.exitCode = 1;
} finally {
  await writeFile(path.join(evidenceDir, "browser-smoke.json"), JSON.stringify(result, null, 2));
  await browser.close();
}
