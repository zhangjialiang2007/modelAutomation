@echo off
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0viewer.ps1" stop
if errorlevel 1 pause
