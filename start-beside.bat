@echo off
:: Runs this copy next to another DupeNoMore. It only looks: it never moves, renames
:: or deletes your files. It has its own address, settings and results.
set PORT=8899
set DNM_LOOK_ONLY=1
call "%~dp0start.bat" & exit /b
