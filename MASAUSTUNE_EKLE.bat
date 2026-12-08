@echo off
title PlusIQ Plasiyer Sistemi - Masaustu Kisayolu Olusturucu
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=[System.Environment]::GetFolderPath('Desktop');foreach($legacy in @('ERP12 Mobil Plasiyer.lnk','Mobil Plasiyer.lnk')){$lp=Join-Path $d $legacy;if(Test-Path $lp){Remove-Item $lp -Force}};$p=Join-Path $d 'PlusIQ Plasiyer Sistemi.lnk';$vbs=Join-Path (Get-Location).Path 'server\open-desktop-app.vbs';$ico=Join-Path (Get-Location).Path 'client\public\plusiq-plasiyer.ico';$w=New-Object -ComObject WScript.Shell;$s=$w.CreateShortcut($p);$s.TargetPath='C:\Windows\System32\wscript.exe';$s.Arguments='\"'+$vbs+'\"';$s.WorkingDirectory=(Get-Location).Path;if(Test-Path $ico){$s.IconLocation=$ico+',0'};$s.Save();Start-Process 'ie4uinit.exe' -ArgumentList '-show' -ErrorAction SilentlyContinue;Write-Host 'Masaustune PlusIQ Plasiyer Sistemi kisayolu basariyla eklendi!'"
pause
