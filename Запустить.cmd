@echo off
cd /d "%~dp0"
python -B -c "import http.server,functools,webbrowser; s=http.server.ThreadingHTTPServer(('127.0.0.1',8765),functools.partial(http.server.SimpleHTTPRequestHandler,directory='docs')); webbrowser.open('http://127.0.0.1:8765/'); s.serve_forever()"
if errorlevel 1 pause
