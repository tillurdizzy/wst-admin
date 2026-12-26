@echo off
title WST Archive Inbox Processor
cd /d "%~dp0"
echo ============================================================
echo   Westbury Square Townhomes - Archive Inbox Processor
echo ============================================================
echo.
python "%~dp0process_archive_inbox.py" %*
echo.
pause
