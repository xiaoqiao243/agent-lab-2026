@echo off
REM Harness Bench headless agent wrapper - forward all args to node
REM Force UTF-8 code page so non-ASCII prompts survive argument forwarding
chcp 65001 >nul
node "%~dp0dsh.cjs" %*
