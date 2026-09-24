@echo off
rem DSH Desktop 1.1.0 in-place patch - double-click to install.
rem Asks for one UAC confirmation, quits the app, swaps resources\app.asar
rem (keeping a one-time backup app.asar.bak-pre-1.1.0), then offers a
rem normal / safe-mode / later relaunch.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-patch-1.1.0.ps1"
