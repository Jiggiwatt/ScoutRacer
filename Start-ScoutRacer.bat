@echo off
title ScoutRacer - Buggy Racing Timer
cd /d "%~dp0"

echo ========================================================
echo   ScoutRacer - Buggy Racing Timer
echo ========================================================
echo.
echo Starting local server...
echo Keep this window open while running races.
echo Close this window (or press Ctrl+C) when finished.
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
if errorlevel 1 (
    echo.
    echo ScoutRacer encountered an error and could not start.
    pause
)
