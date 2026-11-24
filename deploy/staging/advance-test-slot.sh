#!/usr/bin/env bash
set -euo pipefail

runtime="${1:?Staging runtime directory required}"
email="${2:?Synthetic candidate email required}"
[[ "$email" =~ ^cv-([a-f0-9]{8})@vintern\.test$ ]] || exit 2
tag="${BASH_REMATCH[1]}"
cd "$(dirname "$0")/.."
docker compose --env-file "$runtime/release.env" -f compose.staging.yaml exec -T sql bash -ec '
  tool=/opt/mssql-tools18/bin/sqlcmd
  test -x "$tool" || tool=/opt/mssql-tools/bin/sqlcmd
  SQLCMDPASSWORD="$MSSQL_SA_PASSWORD" exec "$tool" -S localhost -U sa -C -b -d VIntern_LocalStaging
' <<SQL
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME()<>N'VIntern_LocalStaging' THROW 51000,N'Unexpected database',1;
BEGIN TRANSACTION;
UPDATE s SET startsAt=DATEADD(minute,-1,SYSUTCDATETIME())
FROM interview_slots s
JOIN interview_bookings b ON b.slotId=s.id
JOIN cv_applications a ON a.id=b.applicationId AND a.roundId=s.roundId
JOIN recruitment_rounds r ON r.id=s.roundId
WHERE a.email=N'$email' AND r.name=N'Đợt Local Staging $tag'
  AND a.status='booked' AND b.status='confirmed' AND s.startsAt>SYSUTCDATETIME();
IF @@ROWCOUNT<>1 THROW 51000,N'Expected exactly one booked synthetic slot',1;
COMMIT;
SQL
