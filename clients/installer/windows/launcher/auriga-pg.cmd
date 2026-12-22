@echo off
setlocal
set "ROOT=%~dp0.."
set /p CUR=<"%ROOT%\current.txt"
set "VER=%ROOT%\versions\%CUR%"
"%VER%\upstream\node\node.exe" "%VER%\auriga\runtime\cli.mjs" pg %* --root "%ROOT%"
exit /b %ERRORLEVEL%
