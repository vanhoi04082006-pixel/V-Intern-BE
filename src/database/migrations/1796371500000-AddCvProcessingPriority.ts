import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCvProcessingPriority1796371500000 implements MigrationInterface {
  private async actionConstraint(q: QueryRunner, priority: boolean) {
    const checks: Array<{ name: string }> = await q.query(`SELECT name FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('cv_monitor_commands')
      AND (parent_column_id=COLUMNPROPERTY(OBJECT_ID('cv_monitor_commands'),'action','ColumnId') OR name='CK_cv_monitor_command_action')`);
    if (checks.length !== 1) throw Error('Expected one CV monitor action constraint');
    await q.query(`ALTER TABLE cv_monitor_commands DROP CONSTRAINT [${checks[0].name.replace(/]/g, ']]')}];
      ALTER TABLE cv_monitor_commands ADD CONSTRAINT CK_cv_monitor_command_action CHECK(action IN('retry','cancel'${priority ? ",'priority'" : ''}));`);
  }
  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE cv_applications ADD processingPriority smallint NOT NULL CONSTRAINT DF_cv_processing_priority DEFAULT 0
      CONSTRAINT CK_cv_processing_priority CHECK(processingPriority BETWEEN -10 AND 10);
      ALTER TABLE cv_processing_history ADD processingPriority smallint NULL CONSTRAINT CK_cv_history_priority CHECK(processingPriority BETWEEN -10 AND 10);`);
    await this.actionConstraint(q, true);
  }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Run guarded CV priority rollback inside a transaction',1;
      IF EXISTS(SELECT 1 FROM cv_applications WITH(UPDLOCK,HOLDLOCK) WHERE processingPriority<>0)
      OR EXISTS(SELECT 1 FROM cv_processing_history WITH(UPDLOCK,HOLDLOCK) WHERE processingPriority IS NOT NULL)
      OR EXISTS(SELECT 1 FROM cv_monitor_commands WITH(UPDLOCK,HOLDLOCK) WHERE action='priority')
      THROW 51000,'Preserve CV priority history before rollback',1;`);
    await this.actionConstraint(q, false);
    await q.query(`ALTER TABLE cv_processing_history DROP CONSTRAINT CK_cv_history_priority;
      ALTER TABLE cv_processing_history DROP COLUMN processingPriority;
      ALTER TABLE cv_applications DROP CONSTRAINT CK_cv_processing_priority,DF_cv_processing_priority;
      ALTER TABLE cv_applications DROP COLUMN processingPriority;`);
  }
}
