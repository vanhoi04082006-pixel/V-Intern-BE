#!/usr/bin/env bash
set -euo pipefail

# Run inside the Local Staging SQL container. Each rehearsal is independently
# restorable and receives new file names. Keep the result for review.
[[ "${MSSQL_PID:-}" == Developer && -n "${MSSQL_SA_PASSWORD:-}" ]] || exit 2
sqlcmd=/opt/mssql-tools18/bin/sqlcmd
test -x "$sqlcmd" || sqlcmd=/opt/mssql-tools/bin/sqlcmd
export SQLCMDPASSWORD="$MSSQL_SA_PASSWORD"

stamp="$(date -u +%Y%m%d%H%M%S)"
source=VIntern_LocalStaging
target="${source}_Restore_${stamp}"
backup="/var/opt/mssql/data/${target}.bak"

test ! -e "$backup"
"$sqlcmd" -S localhost -U sa -C -l 10 -b <<SQL
SET NOCOUNT ON;
IF DB_ID(N'$source') IS NULL OR DB_ID(N'$target') IS NOT NULL
    THROW 51000,N'Unexpected staging restore source or target',1;
IF NOT EXISTS (SELECT 1 FROM sys.master_files WHERE database_id=DB_ID(N'$source') AND name=N'$source' AND type=0)
   OR NOT EXISTS (SELECT 1 FROM sys.master_files WHERE database_id=DB_ID(N'$source') AND name=N'${source}_log' AND type=1)
    THROW 51000,N'Unexpected staging SQL logical file names',1;
BACKUP DATABASE [$source] TO DISK=N'$backup' WITH COPY_ONLY,CHECKSUM,COMPRESSION;
RESTORE VERIFYONLY FROM DISK=N'$backup' WITH CHECKSUM;
RESTORE DATABASE [$target] FROM DISK=N'$backup' WITH CHECKSUM,
    MOVE N'$source' TO N'/var/opt/mssql/data/$target.mdf',
    MOVE N'${source}_log' TO N'/var/opt/mssql/data/${target}_log.ldf', RECOVERY;
DBCC CHECKDB(N'$target') WITH NO_INFOMSGS;
DECLARE @liveMigrations int=(SELECT COUNT(*) FROM [$source].dbo.migrations),
        @restoredMigrations int=(SELECT COUNT(*) FROM [$target].dbo.migrations);
IF @liveMigrations=0 OR @liveMigrations<>@restoredMigrations
    THROW 51000,N'Staging migration history differs after restore',1;
SELECT N'$target' AS restoredDatabase,@restoredMigrations AS migrations,
       (SELECT COUNT(*) FROM [$target].dbo.users) AS restoredUsers,
       (SELECT COUNT(*) FROM [$target].dbo.cv_applications) AS restoredApplications;
GO
SQL
