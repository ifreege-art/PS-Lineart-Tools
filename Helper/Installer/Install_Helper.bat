@echo off
setlocal
title PS Lineart Tools インストール
for %%I in ("%~dp0..\..") do set "SRC=%%~fI\"
set "DST=%LOCALAPPDATA%\PSLineartTools"

echo [1/6] Windows環境の確認
if not exist "%SRC%Helper\App\PLTHelper.exe" goto :nozip
if not exist "%SRC%UXP\manifest.json" goto :nozip
if not defined LOCALAPPDATA goto :fail
powershell -NoProfile -Command "if ([Environment]::OSVersion.Version.Build -lt 22000 -or -not [Environment]::Is64BitOperatingSystem) { exit 1 }"
if errorlevel 1 echo   注意: Windows 11 64bit 以外は動作を確認していません。

echo [2/6] 古いHelperの終了
taskkill /f /im PLTHelper.exe >nul 2>&1
ping -n 3 127.0.0.1 >nul
tasklist /fi "imagename eq PLTHelper.exe" 2>nul | find /i "PLTHelper.exe" >nul
if not errorlevel 1 goto :running

echo [3/6] ファイルの配置  %DST%
if not exist "%DST%\bin" mkdir "%DST%\bin"
copy /y "%SRC%Helper\App\PLTHelper.exe" "%DST%\bin\PLTHelper.exe" >nul
if errorlevel 1 goto :fail
robocopy "%SRC%UXP" "%DST%\uxp-plugin" /MIR /NFL /NDL /NJH /NJS >nul
if errorlevel 8 goto :fail

echo [4/6] 自動起動の登録
"%DST%\bin\PLTHelper.exe" --install-autostart --quiet
if errorlevel 1 goto :fail

echo [5/6] Helperの起動
start "" "%DST%\bin\PLTHelper.exe" --background

echo [6/6] 接続口の確認  127.0.0.1:47321
powershell -NoProfile -Command "$ok=$false; foreach($i in 1..20){ try { $c=New-Object Net.Sockets.TcpClient('127.0.0.1',47321); $c.Close(); $ok=$true; break } catch { Start-Sleep -Milliseconds 500 } }; if(-not $ok){ exit 1 }"
if errorlevel 1 goto :noport
tasklist /fi "imagename eq PLTHelper.exe" 2>nul | find /i "PLTHelper.exe" >nul
if errorlevel 1 goto :noport

echo.
echo Helper のインストールと起動が完了しました。
echo.
echo ---- UXPプラグインは、この作業だけでは読み込まれません ----
echo UXP Developer Tool で次の操作をしてください。
echo   初回・前の版から移るとき: 古いプラグインを Remove し、Add Plugin で下のファイルを指定して Load
echo   同じ場所を登録済みのとき: Reload または Load
echo   %DST%\uxp-plugin\manifest.json
echo 接続コードが未登録の場合は、タスクトレイのアイコンを右クリックして「接続コードをコピー」してください。
echo.
pause
exit /b 0

:nozip
echo 必要なファイルがありません。ZIPを「すべて展開」してから実行してください。
goto :end
:running
echo 古いHelperを終了できませんでした。タスクトレイから終了するか、Windowsを再起動してください。
goto :end
:noport
echo Helperを起動しましたが、接続口を確認できませんでした。セキュリティソフトの警告の有無を確認してください。
echo ログ: %%APPDATA%%\PSLineartTools\logs
goto :end
:fail
echo インストールに失敗しました。
:end
echo.
pause
exit /b 1
