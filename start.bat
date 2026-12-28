@echo off
setlocal EnableDelayedExpansion
title DupeNoMore
cd /d "%~dp0"

where node >nul 2>&1
if !ERRORLEVEL! EQU 0 goto run
echo [!] Node.js not found. Installing via winget...
winget install --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
if !ERRORLEVEL! NEQ 0 (
    echo.
    echo [ERROR] Could not install Node.js automatically.
    echo         Please install it from https://nodejs.org ^(LTS version^)
    echo         then run start.bat again.
    echo.
    pause
    exit /b 1
)
for /f "tokens=2*" %%a in ('reg query "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment" /v PATH 2^>nul') do set "PATH=%%b"
set "PATH=!PATH!;%ProgramFiles%\nodejs"
where node >nul 2>&1
if !ERRORLEVEL! NEQ 0 (
    echo.
    echo [!] Node.js installed but PATH not updated yet.
    echo     Please close this window and run start.bat again.
    echo.
    pause
    exit /b 1
)

:run
:: One block: cmd has read it whole before it starts, so an update can replace this file meanwhile
(
    node launch.js
    if errorlevel 1 pause
    exit /b
)
