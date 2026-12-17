import { MigrationInterface, QueryRunner } from 'typeorm';

export class TrackMeetingDisplaySignals1797321600000 implements MigrationInterface {
  private async replace(q: QueryRunner, display: boolean) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Display signal migration must be transactional',1;
      DECLARE @constraint sysname;
      IF (SELECT COUNT(*) FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'interview_meeting_signals')
        AND (parent_column_id=COLUMNPROPERTY(OBJECT_ID(N'interview_meeting_signals'),'type','ColumnId') OR name='CK_interview_meeting_signals_type'))<>1
        THROW 51000,'Expected exactly one signal type constraint',1;
      SELECT @constraint=name FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'interview_meeting_signals')
        AND (parent_column_id=COLUMNPROPERTY(OBJECT_ID(N'interview_meeting_signals'),'type','ColumnId') OR name='CK_interview_meeting_signals_type');
      DECLARE @ddl nvarchar(max)=N'ALTER TABLE interview_meeting_signals DROP CONSTRAINT '+QUOTENAME(@constraint);
      EXEC sys.sp_executesql @ddl;
      ALTER TABLE interview_meeting_signals WITH CHECK ADD CONSTRAINT CK_interview_meeting_signals_type
        CHECK(type IN('tab_hidden','tab_visible','window_blurred','window_focused','reconnected'${display
          ? ",'screen_share_monitor','screen_share_window','screen_share_browser','screen_share_unknown','screen_share_stopped'" : ''}));`);
  }
  async up(q: QueryRunner) { await this.replace(q, true); }
  async down(q: QueryRunner) {
    await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Display signal rollback must be transactional',1;
      IF EXISTS(SELECT 1 FROM interview_meeting_signals WITH(TABLOCKX,HOLDLOCK) WHERE type LIKE 'screen[_]share[_]%')
        THROW 51000,'Preserve display signal history before rollback',1;`);
    await this.replace(q, false);
  }
}
