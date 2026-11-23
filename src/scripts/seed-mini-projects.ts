import 'reflect-metadata';
import 'dotenv/config';
import dataSource from '../database/data-source';
import { MINI_PROJECT_LIBRARY } from '../templates/mini-project-catalog';
import { ensureMiniProjectLibrary } from '../templates/mini-project-seed';
import { ensureMiniProjectAssessments } from '../templates/mini-project-assessment-seed';

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const withAssessments = args.includes('--with-assessments');
  const databaseOption = args.find(arg => arg.startsWith('--expect-database='));
  const expectedDatabase = databaseOption?.slice('--expect-database='.length);
  if (args.some(arg => arg !== '--apply' && arg !== '--with-assessments' && arg !== databaseOption) ||
    new Set(args).size !== args.length || (databaseOption && !expectedDatabase) || (withAssessments && !apply)) {
    throw Error('Usage: seed:mini-projects [--expect-database=NAME] [--apply [--with-assessments]]. Default is read-only preview.');
  }
  const local = ['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST ?? 'localhost');
  if ((!local || process.env.NODE_ENV === 'production') && !expectedDatabase) {
    throw Error('Pass --expect-database=NAME explicitly outside local development.');
  }
  const db = await dataSource.initialize();
  try {
    const [{ name: database }]: Array<{ name: string }> = await db.query('SELECT DB_NAME() AS name');
    if (expectedDatabase && database !== expectedDatabase) throw Error('Selected database does not match --expect-database.');
    if (!apply) {
      const rows: Array<{ code: string; status: string }> = await db.query('SELECT code, status FROM project_templates');
      const existing = new Map(rows.map(row => [row.code.toUpperCase(), row.status]));
      const templates = MINI_PROJECT_LIBRARY.map(template => ({ code: template.code, status: existing.get(template.code!), action: existing.has(template.code!) ? 'preserve' : 'insert' }));
      process.stdout.write(JSON.stringify({ mode: 'preview', database, mutationsPerformed: 0, templates }) + '\n');
      return;
    }
    const [admin]: Array<{ id: string }> = await db.query("SELECT TOP(1) u.id FROM users u JOIN user_roles ur ON ur.userId=u.id JOIN roles r ON r.id=ur.roleId WHERE r.code='admin' AND u.status='active' ORDER BY u.createdAt");
    if (!admin) throw Error('Active Admin required; this command never creates users.');
    const library = await ensureMiniProjectLibrary(db, admin.id);
    const assessments = withAssessments ? await ensureMiniProjectAssessments(db, admin.id) : undefined;
    process.stdout.write(JSON.stringify({ mode: 'apply', database, ...library, assessments }) + '\n');
  } finally { await db.destroy(); }
}
void main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Mini-project seed failed.'); process.exitCode = 1; });
