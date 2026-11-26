#!/usr/bin/env bash
set -euo pipefail

case "${STAGING_DB_PASSWORD:-}" in
  ''|*[!a-fA-F0-9]*) printf 'Missing or invalid staging password\n' >&2; exit 1 ;;
esac
test "${#STAGING_DB_PASSWORD}" -eq 64

sqlcmd=/opt/mssql-tools18/bin/sqlcmd
test -x "$sqlcmd" || sqlcmd=/opt/mssql-tools/bin/sqlcmd
export SQLCMDPASSWORD="$MSSQL_SA_PASSWORD"

"$sqlcmd" -S sql -U sa -C -l 10 -b <<SQL
SET NOCOUNT ON;
IF DB_ID(N'VIntern_LocalStaging') IS NULL CREATE DATABASE [VIntern_LocalStaging];
GO
IF SUSER_ID(N'vintern_staging') IS NULL
    CREATE LOGIN [vintern_staging] WITH PASSWORD=N'V1!${STAGING_DB_PASSWORD}';
GO
USE [VIntern_LocalStaging];
IF USER_ID(N'vintern_staging') IS NULL CREATE USER [vintern_staging] FOR LOGIN [vintern_staging];
IF IS_ROLEMEMBER(N'db_owner',N'vintern_staging')<>1 ALTER ROLE [db_owner] ADD MEMBER [vintern_staging];
GO
SQL
