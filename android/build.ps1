# Compila la app Android sin Gradle: javac -> d8 -> aapt2 -> zipalign -> apksigner.
# Resultado: ui\cabina.apk (el agente lo sirve en http://<pc>:47800/ui/cabina.apk)
# (no "Stop": en PowerShell 5.1 los avisos de javac por stderr cortarían el script; se chequea $LASTEXITCODE)
$ErrorActionPreference = "Continue"
# Necesita un JDK (17+) y el Android SDK con build-tools y una plataforma (34+). Usa ANDROID_HOME y JAVA_HOME si están.
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "C:\tools\android-sdk" }
if (-not $env:JAVA_HOME) { $env:JAVA_HOME = (Get-ChildItem "C:\tools\jdk" -Directory | Select-Object -First 1).FullName }
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
$bt = (Get-ChildItem "$sdk\build-tools" -Directory | Sort-Object { [version]$_.Name } | Select-Object -Last 1).FullName
$jar = (Get-ChildItem "$sdk\platforms" -Directory | Sort-Object { [int]($_.Name -replace '\D', '') } | Select-Object -Last 1).FullName + "\android.jar"
$here = $PSScriptRoot
$out = Join-Path $env:LOCALAPPDATA "cabina\build"
$ks = Join-Path $env:LOCALAPPDATA "cabina\cabina.keystore"   # tu propia firma: se crea la primera vez
$pass = if ($env:CABINA_KS_PASS) { $env:CABINA_KS_PASS } else { "cabina123" }

Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$out\classes", "$out\dex" | Out-Null

& javac -source 8 -target 8 -nowarn -bootclasspath $jar -d "$out\classes" (Get-ChildItem "$here\src" -Recurse -Filter *.java).FullName
if ($LASTEXITCODE) { throw "javac" }
& "$bt\d8.bat" --release --min-api 21 --lib $jar --output "$out\dex" (Get-ChildItem "$out\classes" -Recurse -Filter *.class).FullName
if ($LASTEXITCODE) { throw "d8" }
& "$bt\aapt2.exe" link -o "$out\base.apk" -I $jar --manifest "$here\AndroidManifest.xml" --min-sdk-version 21 --target-sdk-version 34
if ($LASTEXITCODE) { throw "aapt2" }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open("$out\base.apk", "Update")
[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$out\dex\classes.dex", "classes.dex")
$zip.Dispose()

& "$bt\zipalign.exe" -f 4 "$out\base.apk" "$out\aligned.apk"
if ($LASTEXITCODE) { throw "zipalign" }
if (-not (Test-Path $ks)) {
    & keytool -genkeypair -keystore $ks -alias cabina -keyalg RSA -keysize 2048 -validity 10000 -storepass $pass -keypass $pass -dname "CN=Cabina" | Out-Null
}
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:$pass --out "$here\..\ui\cabina.apk" "$out\aligned.apk"
if ($LASTEXITCODE) { throw "apksigner" }
"OK: " + (Get-Item "$here\..\ui\cabina.apk").Length + " bytes"
