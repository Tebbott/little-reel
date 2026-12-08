# Little Reel installer / updater for Windows.  irm https://raw.githubusercontent.com/Tebbott/little-reel/main/get.ps1 | iex
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $dir = if ($env:LITTLE_REEL_DIR) { $env:LITTLE_REEL_DIR } else { Join-Path $env:LOCALAPPDATA 'LittleReel' }

    function Update-Path {
        $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    }
    function Find-Python {
        # skip the Microsoft Store placeholder that answers to "python" without being Python
        Get-Command python -All -ErrorAction SilentlyContinue |
            Where-Object { $_.Source -notlike '*\WindowsApps\*' } | Select-Object -First 1 -ExpandProperty Source
    }
    function Add-Tool($name, $id) {
        if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
            throw "Please install 'App Installer' from the Microsoft Store, then run this again."
        }
        Write-Host "`nInstalling $name..." -ForegroundColor Cyan
        winget install --exact --id $id
        Update-Path
    }

    try {
        Update-Path
        if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Add-Tool 'Node.js' 'OpenJS.NodeJS.LTS' }
        if (-not (Find-Python)) { Add-Tool 'Python' 'Python.Python.3.13' }
        if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { Add-Tool 'FFmpeg' 'Gyan.FFmpeg' }
        $python = Find-Python
        if (-not $python -or -not (Get-Command node, ffmpeg -ErrorAction SilentlyContinue)) {
            throw 'A tool was installed but is not visible yet. Restart the computer and run this again.'
        }

        Write-Host "`nDownloading Little Reel to $dir" -ForegroundColor Cyan
        $tmp = Join-Path $env:TEMP ('little-reel-' + [guid]::NewGuid())
        New-Item -ItemType Directory -Force $tmp, $dir | Out-Null
        Invoke-WebRequest -UseBasicParsing 'https://github.com/Tebbott/little-reel/archive/refs/heads/main.zip' -OutFile "$tmp\app.zip"
        Expand-Archive "$tmp\app.zip" $tmp
        # copies the program over any older one; config, favourites and caches are left alone
        Copy-Item "$tmp\little-reel-main\*" $dir -Recurse -Force
        Remove-Item $tmp -Recurse -Force

        & $python "$dir\install.py"
        if ($LASTEXITCODE) { throw 'Setup did not finish.' }

        $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut(
            (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Little Reel.lnk'))
        $shortcut.TargetPath = "$dir\start.bat"
        $shortcut.WorkingDirectory = $dir
        $shortcut.Save()
        Write-Host "`nAll set. Double-click 'Little Reel' on your desktop." -ForegroundColor Green
    }
    catch {
        Write-Host "`nInstall stopped: $_" -ForegroundColor Red
    }
}
