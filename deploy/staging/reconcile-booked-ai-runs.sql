SET XACT_ABORT ON;
SET NOCOUNT ON;
IF DB_NAME() <> N'VIntern_LocalStaging' THROW 51000, N'Expected Local Staging database', 1;
DECLARE @apply bit = TRY_CONVERT(bit, '$(Apply)');
IF @apply IS NULL THROW 51001, N'Specify Apply=0 or Apply=1', 1;

BEGIN TRANSACTION;
DECLARE @matches TABLE (id uniqueidentifier PRIMARY KEY);
INSERT INTO @matches (id)
SELECT ledger.id
FROM ai_runs ledger WITH (UPDLOCK, HOLDLOCK)
JOIN cv_applications app WITH (UPDLOCK, HOLDLOCK)
  ON app.id = TRY_CONVERT(uniqueidentifier, ledger.resourceId)
JOIN interview_bookings booking ON booking.applicationId = app.id
WHERE ledger.status = 'running' AND ledger.completedAt IS NULL
  AND ledger.resourceType = 'cv_application' AND ledger.feature = 'interview-coordination'
  AND app.status = 'booked' AND booking.status = 'confirmed'
  AND app.email LIKE N'cv-%@vintern.test'
  AND (app.leaseUntil IS NULL OR app.leaseUntil <= SYSUTCDATETIME())
  AND ledger.startedAt < booking.createdAt AND ledger.startedAt < DATEADD(minute, -5, SYSUTCDATETIME());

DECLARE @count int = (SELECT COUNT(*) FROM @matches), @closed int = 0;
IF @apply = 1
BEGIN
  UPDATE ledger SET status = 'failed', completedAt = SYSUTCDATETIME(), errorCode = 'AI_RUN_INTERRUPTED'
  FROM ai_runs ledger JOIN @matches matching ON matching.id = ledger.id;
  SET @closed = @@ROWCOUNT;
END;
COMMIT;
SELECT @apply AS apply_mode, @count AS eligible_runs, @closed AS closed_runs;
