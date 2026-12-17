import { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive provenance for the exact CV retained by an interview admission. */
export class SnapshotAdmissionCvHash1796530800000 implements MigrationInterface {
 async up(q:QueryRunner){
  await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Admission CV hash migration must be transactional',1;
   ALTER TABLE interview_admissions ADD cvFileSha256 char(64) NULL;`);
  await q.query(`ALTER TABLE interview_admissions ADD CONSTRAINT CK_admission_cv_hash CHECK(
    cvFileSha256 IS NULL OR (cvFileId IS NOT NULL AND LEN(cvFileSha256)=64
     AND cvFileSha256 COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'));
   UPDATE i SET cvFileSha256=LOWER(a.fileSha256)
   FROM interview_admissions i JOIN cv_applications a ON a.id=i.applicationId AND a.fileId=i.cvFileId
   WHERE LEN(a.fileSha256)=64 AND LOWER(a.fileSha256) COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%';`);
 }
 async down(q:QueryRunner){
  await q.query(`IF @@TRANCOUNT=0 THROW 51000,'Admission CV hash rollback must be transactional',1;
   IF EXISTS(SELECT 1 FROM interview_admissions WITH(TABLOCKX,HOLDLOCK) WHERE cvFileSha256 IS NOT NULL)
    THROW 51000,'Preserve admitted CV hash snapshots before rollback',1;
   ALTER TABLE interview_admissions DROP CONSTRAINT CK_admission_cv_hash;
   ALTER TABLE interview_admissions DROP COLUMN cvFileSha256;`);
 }
}
