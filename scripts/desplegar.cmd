@echo off
rem Despliegue a test.proacademymx.com. Solo necesita Node.js 20.3+.
rem Uso: scripts\desplegar.cmd [--zip] [--limpiar] [--sin-build] [--dry-run]
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   No se encontro node. Instala Node.js 20.3 o superior:
  echo   https://nodejs.org
  echo.
  exit /b 2
)
node "%~dp0desplegar.mjs" %*
exit /b %ERRORLEVEL%
