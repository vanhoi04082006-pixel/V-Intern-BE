import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import { DataSource, type EntityManager } from 'typeorm';
import { LEARNING_LIBRARY, LEGACY_LEARNING_LIBRARY, PREVIOUS_LEARNING_LIBRARY } from './learning-library';
import type { CreateTemplateDto } from './template.dto';
import { publicTemplateDefinition, validateTemplateContent } from './template-package';
import { appendTemplateRevision, storedTemplateAssessment } from './template-revisions.store';
import { validateBlueprint } from './blueprint-validation';

type CatalogRow = { id: string; version: number; definitionJson: string; status: string };
async function catalogRow(em: EntityManager, code: string | undefined): Promise<CatalogRow | undefined> {
  const [row] = await em.query('SELECT id,version,definitionJson,status FROM project_templates WITH(UPDLOCK,HOLDLOCK) WHERE code=@0', [code]) as CatalogRow[];
  return row;
}

async function upgradeKnownTemplate(em: EntityManager, row: CatalogRow, template: CreateTemplateDto, actor: string | null) {
  if (row.status !== 'active') return false;
  const prior = JSON.parse(row.definitionJson);
  const legacy = LEGACY_LEARNING_LIBRARY.find(value => value.code === template.code);
  const previous = PREVIOUS_LEARNING_LIBRARY.find(value => value.code === template.code);
  const known = (row.version === 1 && legacy && isDeepStrictEqual(prior, legacy)) ||
    (previous && isDeepStrictEqual(prior, publicTemplateDefinition(previous)));
  if (!known) return false;
  const assessment = await storedTemplateAssessment(em, row.id, row.version);
  validateBlueprint(template);
  validateTemplateContent(template, assessment ?? template.assessment);
  const definitionJson = JSON.stringify(publicTemplateDefinition(template));
  await appendTemplateRevision(em, row.id, row.version, row.definitionJson, actor);
  await em.query('UPDATE project_templates SET definitionJson=@1,version=version+1 WHERE id=@0', [row.id, definitionJson]);
  await appendTemplateRevision(em, row.id, row.version + 1, definitionJson, actor, assessment ?? template.assessment);
  return true;
}

/** Apply documentation upgrades to installed bundled course materials only. */
export async function upgradeBundledLearningLibrary(em: EntityManager) {
  for (const template of LEARNING_LIBRARY) {
    const row = await catalogRow(em, template.code);
    if (row) await upgradeKnownTemplate(em, row, template, null);
  }
}

/** Upgrade bundled definitions only when content still matches a known prior version. */
export async function ensureLearningLibrary(db: DataSource, actor: string) {
  const result = { inserted: 0, upgraded: 0, preserved: 0 };
  for (const template of LEARNING_LIBRARY) {
    validateBlueprint(template);
    validateTemplateContent(template, template.assessment);
    const definitionJson = JSON.stringify(publicTemplateDefinition(template));
    const action = await db.transaction(async em => {
      const row = await catalogRow(em, template.code);
      if (!row) {
        const id = randomUUID();
        await em.query('INSERT INTO project_templates(id,code,name,category,difficulty,definitionJson,createdById) VALUES(@0,@1,@2,@3,@4,@5,@6)', [id, template.code, template.name, template.category, template.difficulty, definitionJson, actor]);
        await appendTemplateRevision(em, id, 1, definitionJson, actor, template.assessment);
        return 'inserted' as const;
      }
      return await upgradeKnownTemplate(em, row, template, actor) ? 'upgraded' as const : 'preserved' as const;
    });
    result[action]++;
  }
  return result;
}
