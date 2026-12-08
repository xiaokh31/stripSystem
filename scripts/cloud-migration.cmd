@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem PUBLIC-DEPLOY-08: Windows (office host) entry for scripts/cloud-migration.sh.
rem Locates Git for Windows bash and forwards the arguments unchanged. Only the
rem subcommands that belong on the Windows host are accepted here; the cloud VM
rem runs scripts/cloud-migration.sh directly.
rem
rem   scripts\cloud-migration.cmd source-preflight [--apply]
rem   scripts\cloud-migration.cmd source-freeze --role operator --apply
rem   scripts\cloud-migration.cmd source-export --recipients FILE --apply
rem   scripts\cloud-migration.cmd source-rollback-prepare --apply
rem   scripts\cloud-migration.cmd source-rollback-import --set DIR --apply
rem   scripts\cloud-migration.cmd source-start --confirm-cloud-connector-stopped --apply
rem   scripts\cloud-migration.cmd cutover-checklist [--record N --role operator --apply]

if "%~1"=="" goto usage
if /I "%~1"=="help" goto usage
if /I "%~1"=="--help" goto usage
if /I "%~1"=="source-preflight" goto allowed
if /I "%~1"=="source-freeze" goto allowed
if /I "%~1"=="source-export" goto allowed
if /I "%~1"=="source-rollback-prepare" goto allowed
if /I "%~1"=="source-rollback-import" goto allowed
if /I "%~1"=="source-start" goto allowed
if /I "%~1"=="cutover-checklist" goto allowed
echo CLOUD_OPS_FAILED:MIGRATION_WINDOWS_SUBCOMMAND_NOT_ALLOWED 1>&2
echo   target-* and cloud-* subcommands run on the cloud VM with scripts/cloud-migration.sh 1>&2
exit /b 1

:allowed
set "SCRIPT_DIR=%~dp0"
set "GIT_BASH="
if defined BESTAR_GIT_BASH if exist "%BESTAR_GIT_BASH%" set "GIT_BASH=%BESTAR_GIT_BASH%"
if not defined GIT_BASH if exist "%ProgramFiles%\Git\bin\bash.exe" set "GIT_BASH=%ProgramFiles%\Git\bin\bash.exe"
if not defined GIT_BASH if defined ProgramW6432 if exist "%ProgramW6432%\Git\bin\bash.exe" set "GIT_BASH=%ProgramW6432%\Git\bin\bash.exe"
if not defined GIT_BASH if defined ProgramFiles(x86) if exist "%ProgramFiles(x86)%\Git\bin\bash.exe" set "GIT_BASH=%ProgramFiles(x86)%\Git\bin\bash.exe"
if not defined GIT_BASH if defined LocalAppData if exist "%LocalAppData%\Programs\Git\bin\bash.exe" set "GIT_BASH=%LocalAppData%\Programs\Git\bin\bash.exe"
if not defined GIT_BASH goto missing_bash
if not exist "%SCRIPT_DIR%cloud-migration.sh" goto missing_script

set "RUN_SCRIPT=%SCRIPT_DIR%cloud-migration.sh"
set "RUN_SCRIPT=%RUN_SCRIPT:\=/%"
"%GIT_BASH%" "%RUN_SCRIPT%" %*
exit /b %ERRORLEVEL%

:usage
echo Usage (office Windows host, PowerShell or cmd, from the repository root):
echo   scripts\cloud-migration.cmd source-preflight [--apply]
echo   scripts\cloud-migration.cmd source-freeze --role operator --apply
echo   scripts\cloud-migration.cmd source-export --recipients FILE --apply
echo   scripts\cloud-migration.cmd source-rollback-prepare --apply
echo   scripts\cloud-migration.cmd source-rollback-import --set DIR --apply
echo   scripts\cloud-migration.cmd source-start --confirm-cloud-connector-stopped --apply
echo   scripts\cloud-migration.cmd cutover-checklist [--record N --role operator^|checker --apply]
echo Without --apply every command is a dry run. See docs\runbooks\cloud-migration-cutover.md.
exit /b 64

:missing_bash
echo CLOUD_OPS_FAILED:MIGRATION_GIT_BASH_MISSING 1>&2
exit /b 1

:missing_script
echo CLOUD_OPS_FAILED:MIGRATION_SCRIPT_MISSING 1>&2
exit /b 1
