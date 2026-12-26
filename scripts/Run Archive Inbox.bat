@echo off
title WST Archive Inbox Processor
cd /d "D:\www\wst-web\wst-admin"
echo ============================================================
echo   Westbury Square Townhomes - Archive Inbox Processor
echo ============================================================
echo.
python scripts\process_archive_inbox.py %*
echo.
pause
