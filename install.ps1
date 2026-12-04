# Instala Cabina en esta PC (Windows 10/11): entorno de Python, arranque con Windows y, si querés, los hooks de Claude Code.
#   powershell -ExecutionPolicy Bypass -File install.ps1               instala y arranca
#   powershell -ExecutionPolicy Bypass -File install.ps1 -ClaudeHooks  además conecta Claude Code (permisos y dictado)
param([switch]$ClaudeHooks)
$ErrorActionPreference = "Stop"
$repo = $PSScriptRoot
$data = Join-Path $env:LOCALAPPDATA "cabina"
$venv = Join-Path $data "venv"
$py = Join-Path $venv "Scripts\python.exe"

if (-not (Get-Command python -ErrorAction SilentlyContinue)) { throw "Falta Python 3.11 o más nuevo: https://www.python.org/downloads/" }
New-Item -ItemType Directory -Force $data | Out-Null

Write-Host "1/4  Entorno de Python en $venv"
if (-not (Test-Path $py)) { python -m venv $venv }
& $py -m pip install --quiet --disable-pip-version-check -r (Join-Path $repo "agent\requirements.txt")

Write-Host "2/4  Configuración en $data\config.json"
$cfg = Join-Path $data "config.json"
if (-not (Test-Path $cfg)) { '{"tokens": {}}' | Set-Content $cfg -Encoding UTF8 }
Copy-Item (Join-Path $repo "config.example.json") (Join-Path $data "config.example.json") -Force

Write-Host "3/4  App de la tablet"
$apk = Join-Path $repo "ui\cabina.apk"
if (-not (Test-Path $apk)) {
    $origin = (git -C $repo remote get-url origin 2>$null) -replace '\.git$', ''
    if ($origin -match 'github\.com[:/](.+)$') {
        try { Invoke-WebRequest "https://github.com/$($Matches[1])/releases/latest/download/cabina.apk" -OutFile $apk -UseBasicParsing }
        catch { Write-Warning "No pude bajar cabina.apk de Releases: bajala a mano o compilala con android\build.ps1" }
    } else { Write-Warning "Bajá cabina.apk de la página de Releases del repo y ponela en ui\, o compilala con android\build.ps1" }
}

Write-Host "4/4  Arranque con Windows"
$vbs = Join-Path $env:LOCALAPPDATA 'cabina\Cabina.vbs'
@"
' Cabina: arranca el agente de la tablet con Windows, sin ventana, y lo vuelve a abrir si se cierra.
' Si ya hay uno corriendo (por ejemplo, lo abrio el instalador), solo vigila. Si falla al arrancar, reintenta cada 15 s.
Set sh = CreateObject("WScript.Shell")
Set wmi = GetObject("winmgmts:")
sh.CurrentDirectory = "$repo\agent"
Do
    If wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name LIKE 'python%' AND CommandLine LIKE '%cabina.py%'").Count = 0 Then
        sh.Run """$py"" ""$repo\agent\cabina.py""", 0, True
    End If
    WScript.Sleep 15000
Loop
"@ | Set-Content $vbs -Encoding ASCII
# Tarea al iniciar sesión: arranca enseguida (la carpeta Inicio de Windows lo demora minutos) y sin límite de tiempo
$accion = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`""
$cuando = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$ajustes = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Cabina' -Action $accion -Trigger $cuando -Settings $ajustes -Force | Out-Null
Remove-Item (Join-Path ([Environment]::GetFolderPath('Startup')) 'Cabina.vbs') -ErrorAction SilentlyContinue  # instalaciones anteriores

if ($ClaudeHooks) { & $py (Join-Path $repo "agent\setup_hooks.py") }

$running = Get-NetTCPConnection -LocalPort 47800 -State Listen -ErrorAction SilentlyContinue
if ($running) { Stop-Process -Id $running.OwningProcess -Force; Start-Sleep 2 }
# el vigilante anterior (si quedó uno) se cierra: el nuevo abre el agente
Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" | Where-Object { $_.CommandLine -like '*Cabina.vbs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Process wscript.exe -ArgumentList "`"$vbs`""

$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.PrefixOrigin -in 'Dhcp', 'Manual' -and $_.IPAddress -notlike '169.*' } | Select-Object -First 1).IPAddress
Write-Host ""
Write-Host "Listo. En la tablet (misma red Wi-Fi):"
Write-Host "  1. Abrí http://${ip}:47800/ui/cabina.apk e instalá la app."
Write-Host "  2. Abrí Cabina: muestra un código. Aceptalo en esta PC en http://127.0.0.1:47800/admin"
Write-Host "  3. Tocá el botón Inicio de la tablet y elegí Cabina > Siempre."
Write-Host "La primera vez, Windows pregunta si deja pasar a Python por el firewall: permitilo en redes privadas."
Write-Host "Para conectar clima, inversiones, finanzas y servidores, mirá $data\config.example.json y el README."
