@echo off
title ScoutRacer - Update Application
cd /d "%~dp0"

echo ========================================================
echo   ScoutRacer - Check for Updates
echo ========================================================
echo.
echo Downloading the latest ScoutRacer version from GitHub...
echo Your saved race files (data\) and settings (config\)
echo will NOT be overwritten.
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1"

echo.
pause
