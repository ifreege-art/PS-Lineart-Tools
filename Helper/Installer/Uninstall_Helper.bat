@echo off
setlocal
title PS Lineart Tools アンインストール
set "DST=%LOCALAPPDATA%\PSLineartTools"
set "DATA=%APPDATA%\PSLineartTools"
if not defined LOCALAPPDATA goto :fail
if not defined APPDATA goto :fail

echo [1/3] Helperの終了
taskkill /f /im PLTHelper.exe >nul 2>&1
ping -n 3 127.0.0.1 >nul
tasklist /fi "imagename eq PLTHelper.exe" 2>nul | find /i "PLTHelper.exe" >nul
if not errorlevel 1 goto :running

echo [2/3] 自動起動の解除
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v PSLineartToolsHelper /f >nul 2>&1

echo [3/3] プログラムの削除
if exist "%DST%\bin" rmdir /s /q "%DST%\bin"
if exist "%DST%\uxp-plugin" rmdir /s /q "%DST%\uxp-plugin"
rmdir "%DST%" >nul 2>&1
if exist "%DST%\bin" goto :fail

echo.
echo 設定・接続コード・ログは残してあります: %DATA%
echo これらも完全に削除する場合だけ、半角大文字で DELETE と入力して Enter を押してください。
set "ANS="
set /p "ANS=何も入力せず Enter を押すと残します: "
if not "%ANS%"=="DELETE" goto :done
if exist "%DATA%" rmdir /s /q "%DATA%"
echo 設定を削除しました。
:done
echo.
echo アンインストールが完了しました。UXP Developer Tool でプラグインを Remove してください。
pause
exit /b 0

:running
echo Helperを終了できませんでした。タスクトレイから終了して、もう一度実行してください。
pause
exit /b 1
:fail
echo アンインストールに失敗しました。
pause
exit /b 1
