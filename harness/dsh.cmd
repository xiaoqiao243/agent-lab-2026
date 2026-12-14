@echo off
REM Harness Bench 可执行文件包装：把 Runner 传入的全部参数原样转发给 Node 程序
node "%~dp0dsh.cjs" %*
