@echo off
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0viewer.ps1" restart
if errorlevel 1 pause
