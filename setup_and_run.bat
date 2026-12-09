@echo off
cd /d %~dp0
echo Installing (first time only, needs internet + Node.js)...
call npm install
call npm start
pause
