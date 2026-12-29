import type { MigrationInterface, QueryRunner } from 'typeorm';
import { upgradeBundledLearningLibrary } from '../../templates/learning-library-seed';

export class UpgradeLearningDeliveryGuides1797322400000 implements MigrationInterface {
  async up(query: QueryRunner): Promise<void> {
    await upgradeBundledLearningLibrary(query.manager);
  }

  async down(): Promise<void> {
    // Published revisions are retained because active and finished sessions can reference them.
  }
}
