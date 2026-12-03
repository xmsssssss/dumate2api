@echo off
rem Windows release entry: delegate to the fork's single-port launcher.
call "%~dp0start-dev.bat" %*
exit /b %errorlevel%
