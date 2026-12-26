@echo off
title WST Archive Inbox - One-Time Setup
cd /d "%~dp0"
echo ============================================================
echo   Westbury Square Townhomes - Archive Inbox Setup
echo ============================================================
echo.

where python >nul 2>&1
if errorlevel 1 (
    echo ERROR: Python was not found on PATH.
    echo Please install Python 3.12 or 3.13 from https://www.python.org/downloads/
    echo Make sure to check "Add python.exe to PATH" during installation.
    echo.
    pause
    exit /b 1
)

echo [1/3] Installing required Python libraries (pymupdf, google-genai, boto3, requests)...
python -m pip install --upgrade pymupdf google-genai boto3 requests
if errorlevel 1 (
    echo.
    echo ERROR: Failed to install Python packages. Check internet connection and try again.
    pause
    exit /b 1
)

echo.
echo [2/3] Creating Desktop inbox folder and shortcut...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$desktop = [Environment]::GetFolderPath('Desktop');" ^
  "$inbox = Join-Path $desktop 'WST Archive Inbox';" ^
  "New-Item -ItemType Directory -Force -Path $inbox, (Join-Path $inbox 'Processed'), (Join-Path $inbox 'Failed') | Out-Null;" ^
  "$ws = New-Object -ComObject WScript.Shell;" ^
  "$lnk = $ws.CreateShortcut((Join-Path $desktop 'Process WST Archive Inbox.lnk'));" ^
  "$lnk.TargetPath = '%~dp0Run Archive Inbox.bat';" ^
  "$lnk.WorkingDirectory = '%~dp0';" ^
  "$lnk.Description = 'Process new files dropped into WST Archive Inbox';" ^
  "$lnk.Save();" ^
  "Write-Host 'Created inbox folder :' $inbox;" ^
  "Write-Host 'Created shortcut     :' (Join-Path $desktop 'Process WST Archive Inbox.lnk');"

echo.
echo [3/3] Checking archive-inbox.env...
if not exist "%~dp0archive-inbox.env" (
    echo WARNING: archive-inbox.env is missing from %~dp0
    echo Copy archive-inbox.env into this folder before running Process WST Archive Inbox.
) else (
    echo Found archive-inbox.env!
)

echo.
echo Setup complete! Drop a test PDF into "WST Archive Inbox" on the Desktop
echo and double-click "Process WST Archive Inbox".
echo.
pause
