@echo off
title PlusIQ Plasiyer Sistemi - Ofis Server Guncelleyici (GitHub)
cd /d "%~dp0"
echo =================================================================
echo   PLUSIQ PLASIYER SISTEMI - OFIS SERVER OTOMATIK GUNCELLEME ARACI
echo =================================================================
echo   GitHub uzerinden en guncel surum indiriliyor...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $zip = Join-Path $env:TEMP 'plasiyer_latest.zip'; $ext = Join-Path $env:TEMP 'plasiyer_extract'; if (Test-Path $ext) { Remove-Item $ext -Recurse -Force }; Invoke-WebRequest -Uri 'https://github.com/bagcakaya/Plasiyer/archive/refs/heads/main.zip' -OutFile $zip; Expand-Archive -Path $zip -DestinationPath $ext -Force; $src = Join-Path $ext 'Plasiyer-main'; Copy-Item -Path (Join-Path $src 'server\src\*') -Destination 'server\src' -Recurse -Force; Copy-Item -Path (Join-Path $src 'client\src\*') -Destination 'client\src' -Recurse -Force; if (Test-Path (Join-Path $src 'client\public')) { Copy-Item -Path (Join-Path $src 'client\public\*') -Destination 'client\public' -Recurse -Force }; if (Test-Path (Join-Path $src 'client\index.html')) { Copy-Item -Path (Join-Path $src 'client\index.html') -Destination 'client\index.html' -Force }; if (Test-Path (Join-Path $src 'MASAUSTUNE_EKLE.bat')) { Copy-Item -Path (Join-Path $src 'MASAUSTUNE_EKLE.bat') -Destination 'MASAUSTUNE_EKLE.bat' -Force }; Copy-Item -Path (Join-Path $src 'client\package.json') -Destination 'client\package.json' -Force; Copy-Item -Path (Join-Path $src 'client\vite.config.ts') -Destination 'client\vite.config.ts' -Force; $d=[System.Environment]::GetFolderPath('Desktop'); $oldLnk=Join-Path $d 'Mobil Plasiyer.lnk'; $newLnk=Join-Path $d 'PlusIQ Plasiyer Sistemi.lnk'; if ((Test-Path $oldLnk) -or (Test-Path $newLnk)) { if (Test-Path $oldLnk) { Remove-Item $oldLnk -Force }; $vbs=Join-Path (Get-Location).Path 'server\open-desktop-app.vbs'; $ico=Join-Path (Get-Location).Path 'client\public\plusiq-plasiyer.ico'; $w=New-Object -ComObject WScript.Shell; $s=$w.CreateShortcut($newLnk); $s.TargetPath='C:\Windows\System32\wscript.exe'; $s.Arguments='\"'+$vbs+'\"'; $s.WorkingDirectory=(Get-Location).Path; if (Test-Path $ico) { $s.IconLocation=$ico+',0' }; $s.Save(); Start-Process 'ie4uinit.exe' -ArgumentList '-show' -ErrorAction SilentlyContinue }; Write-Host '[1/2] Dosyalar guncellendi, arayuz derleniyor...' -ForegroundColor Cyan; npm.cmd --prefix client run build; Write-Host '[2/2] Arka plan servisi yeniden baslatiliyor...' -ForegroundColor Green"
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo [UYARI] Otomatik indirme basarisiz oldu. Lutfen guncel client\dist ve server\src klasorlerini kopyalayiniz.
    pause
    exit /b 1
)
call "%~dp0SESSIZ_BASLAT.bat"
echo.
echo [TAMAMLANDI] Server basariyla en son surume guncellendi!
pause
