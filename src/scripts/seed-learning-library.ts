import "reflect-metadata";
import "dotenv/config";
import dataSource from "../database/data-source";
import { ensureRecruitmentQuestions } from "../recruitment/question-seed";
import { LEARNING_LIBRARY } from "../templates/learning-library";
import { ensureLearningLibrary } from "../templates/learning-library-seed";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const databaseOption = args.find((arg) => arg.startsWith("--expect-database="));
  const expectedDatabase = databaseOption?.slice("--expect-database=".length);
  if (args.some((arg) => arg !== "--apply" && arg !== databaseOption) ||
      new Set(args).size !== args.length || (databaseOption && !expectedDatabase) ||
      (apply && !expectedDatabase)) {
    throw new Error("Usage: seed:library [--expect-database=NAME [--apply]]. No arguments retains local development seeding.");
  }
  const localDevelopment = process.env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST ?? "localhost");
  if (!localDevelopment && !expectedDatabase) {
    throw new Error("Pass --expect-database=NAME explicitly outside local development.");
  }
  const db = await dataSource.initialize();
  try {
    const [{ name: database }]: Array<{ name: string }> = await db.query("SELECT DB_NAME() AS name");
    if (expectedDatabase && database !== expectedDatabase) {
      throw new Error("Selected database does not match --expect-database.");
    }
    if (expectedDatabase && !apply) {
      const rows: Array<{ code: string }> = await db.query("SELECT code FROM project_templates");
      const existing = new Set(rows.map((row) => row.code.toUpperCase()));
      const templates = LEARNING_LIBRARY.map(({ code }) => ({ code, present: existing.has(code!) }));
      process.stdout.write(JSON.stringify({ mode: "preview", database, templates }) + "\n");
      return;
    }
    const admins: Array<{ id: string }> = await db.query(
      "SELECT TOP(1) u.id FROM users u JOIN user_roles ur ON ur.userId=u.id JOIN roles r ON r.id=ur.roleId WHERE r.code=@0 AND u.status=@1 ORDER BY u.createdAt",
      ["admin", "active"],
    );
    if (!admins.length)
      throw new Error("Run bootstrap:admin before seed:library.");
    const library = await ensureLearningLibrary(db, admins[0].id);
    process.stdout.write(
      JSON.stringify({
        mode: "apply",
        database,
        templates: library,
        questions: await ensureRecruitmentQuestions(db),
      }) + "\n",
    );
  } finally {
    await db.destroy();
  }
}
void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Library seed failed.",
  );
  process.exitCode = 1;
});
