@echo off
cd /d "%~dp0"
echo Restoring original Gemini Desktop files from .bak backups...
if exist "%~dp0runtime\node.exe" if exist "%~dp0app\gemini_patch.js" (
    "%~dp0runtime\node.exe" "%~dp0app\gemini_patch.js" --restore
    goto :done
)
node "%~dp0gemini_patch.js" --restore
:done
pause
