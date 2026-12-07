@echo off
chcp 65001 >nul
title 屏幕定时截图
echo 启动屏幕定时截图（每 30 秒一张，保存到 E:\yanshi）
echo 关闭本窗口即可停止。
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0screen_capture.ps1" -OutDir "E:\yanshi" -IntervalMinutes 0.5 -Screen Primary
pause
