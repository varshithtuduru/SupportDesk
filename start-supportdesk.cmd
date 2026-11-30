@echo off
cd /d "%~dp0"
echo Starting SupportDesk v1...
echo Keep this window open while using the application.
echo Open http://127.0.0.1:5173 in your browser once the server is ready.
node demo/server.mjs
pause
