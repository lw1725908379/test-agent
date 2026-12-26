@echo off
setlocal
set "NODE_BIN=%RN_ANDROID_NODE%"
if not defined NODE_BIN for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE_BIN set "NODE_BIN=%%I"
if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_BIN if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_BIN=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_BIN if exist "C:\Program Files\Adobe\Adobe Creative Cloud Experience\libs\node.exe" set "NODE_BIN=C:\Program Files\Adobe\Adobe Creative Cloud Experience\libs\node.exe"
if not defined NODE_BIN for /f "delims=" %%I in ('dir /b /s "%LOCALAPPDATA%\fnm_multishells\node.exe" 2^>nul') do if not defined NODE_BIN set "NODE_BIN=%%I"
if not defined NODE_BIN (
  echo Node.js not found. Set RN_ANDROID_NODE to node.exe or install Node.js 22+. 1>&2
  exit /b 2
)
"%NODE_BIN%" "%~dp0rn.mjs" %*
exit /b %ERRORLEVEL%
