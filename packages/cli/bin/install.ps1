param([ValidateSet('production', 'staging')][string]$Channel = 'production')

& {
    param([string]$Channel)
    $ErrorActionPreference = 'Stop'
    # Windows PowerShell 5.1 repaints progress for each download buffer.
    $ProgressPreference = 'SilentlyContinue'
    $family = 'windows'
    $major = 'unknown'
    $cpu = 'other'
    $stage = 'PLATFORM'
    $reason = 'FAILED'
    # Only offer a help link. Never transmit terminal output or open a browser.
    trap {
        if ($stage) {
            $site = if ($Channel -eq 'staging') { 'https://staging.aglit.ai' } else { 'https://aglit.ai' }
            Write-Host "[AGLIT-$stage-$reason] Optional setup help (shares code, OS version and CPU type with Google Analytics only if you allow analytics):"
            Write-Host "$site/download/#setup=$family.$major.$cpu.$stage.$reason"
        }
        break
    }
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        $family = 'other'
        $reason = 'UNSUPPORTED_OS'
        throw 'This command requires Windows. On an Apple silicon Mac use the Terminal command at https://aglit.ai/download/.'
    }
    # Legacy PowerShell can report a compatibility version through OSVersion.
    # Leave unknown builds alone if the registry cannot be read.
    $build = 0
    try {
        $build = [int](Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name CurrentBuildNumber)
    } catch { $build = 0 }
    if ($build -ge 22000) { $major = 'nt_10_22000_plus' }
    elseif ($build -ge 10240) { $major = 'nt_10_pre_22000' }
    elseif ($build -ge 6000) { $major = 'nt_6' }
    $architecture = $env:PROCESSOR_ARCHITEW6432
    if (!$architecture) { $architecture = $env:PROCESSOR_ARCHITECTURE }
    switch ($architecture) {
        'AMD64' { $cpu = 'x64' }
        'ARM64' { $cpu = 'arm64' }
        'x86' { $cpu = 'x86' }
    }
    if ($build -gt 0 -and $build -lt 10240) {
        $reason = 'UNSUPPORTED_OS'
        throw 'Aglit Computer Use requires Windows 10 or later on an x64 PC.'
    }
    if ($cpu -ne 'x64') {
        $reason = 'UNSUPPORTED_ARCH'
        throw 'Aglit Computer Use currently requires Windows x64.'
    }
    $stage = 'ELEVATED'
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Open PowerShell without "Run as administrator" and run the install command again.'
    }
    Write-Host 'Installing Aglit for this PC. Keep PowerShell open while setup downloads.'
    $stage = 'FOLDER'
    $root = Join-Path $env:LOCALAPPDATA "Aglit CLI\$Channel"
    $bin = Join-Path $env:LOCALAPPDATA 'Aglit CLI\bin'
    $work = Join-Path $root ("install-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $work, $bin -Force | Out-Null
    try {
        $stage = 'NODE'
        $version = '22.23.5'
        $node = Join-Path $root "node-$version.exe"
        $expected = '247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a'
        if (!(Test-Path -LiteralPath $node) -or (Get-FileHash -Algorithm SHA256 -LiteralPath $node).Hash -ne $expected) {
            Write-Host 'Downloading and verifying the tools Aglit needs...'
            $download = Join-Path $work 'node.exe'
            Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v$version/win-x64/node.exe" -OutFile $download
            if ((Get-FileHash -Algorithm SHA256 -LiteralPath $download).Hash -ne $expected) {
                $reason = 'INTEGRITY'
                throw 'Node runtime checksum differs.'
            }
            Move-Item -LiteralPath $download -Destination $node -Force
        }
        Write-Host 'Getting the Aglit command and starting guided setup...'
        $stage = 'RELEASE'
        $bootstrap = Join-Path $work 'bootstrap.cjs'
        $origin = 'https://unpkg.com/@aglit-ai/cli'
        $command = 'aglit'
        $marker = '(^|[;,}])((if\s*\(require\.main\s*===\s*module\)\s*)|(require\.main\s*===\s*module\s*&&\s*))[A-Za-z_$][A-Za-z0-9_$]*\(process\.argv\[2\],\s*process\.argv\[3\]\)\.catch\('
        $tag = 'latest'
        if ($Channel -eq 'staging') {
            $command = 'aglit-staging'
            $tag = 'staging'
        }
        # The release step writes this package's exact version and the SHA-256 of its
        # src/runtime-download.cjs here. Both are empty in an unreleased copy. Staging
        # shares the production installer, so its bootstrap still follows the tag.
        $bootstrapVersion = ''
        $bootstrapSha256 = ''
        if ($Channel -eq 'production' -and $bootstrapVersion -and $bootstrapSha256) {
            Invoke-WebRequest -UseBasicParsing -Uri "$origin@$bootstrapVersion/src/runtime-download.cjs" -OutFile $bootstrap
            $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $bootstrap).Hash.ToLowerInvariant()
            if ($actual -ne $bootstrapSha256) {
                $reason = 'INTEGRITY'
                throw "The Aglit setup script for release $bootstrapVersion differs from its checksum (expected $bootstrapSha256, got $actual). Nothing was run."
            }
        } else {
            try {
                Invoke-WebRequest -UseBasicParsing -Uri "$origin@${tag}-win32-x64/src/runtime-download.cjs" -OutFile $bootstrap
                if (!(Select-String -Quiet -LiteralPath $bootstrap -Pattern $marker)) { throw 'Platform installer unavailable.' }
            } catch {
                Invoke-WebRequest -UseBasicParsing -Uri "$origin@$tag/src/runtime-download.cjs" -OutFile $bootstrap
            }
        }
        if (!(Select-String -Quiet -LiteralPath $bootstrap -Pattern $marker)) {
            throw 'The selected release does not include the terminal installer yet.'
        }
        $stage = 'HANDOFF'
        & $node $bootstrap $root $Channel
        $result = $LASTEXITCODE
        # The CLI reports its own nonzero exits, including cancellation.
        $stage = if ($result -eq 0) { 'LAUNCHER' } else { $null }
        $launcher = Join-Path $root "$command.cjs"
        if (!(Test-Path -LiteralPath $launcher)) {
            throw 'Aglit could not install the command. Check your connection and run the installer again.'
        } else {
            $cmd = Join-Path $work "$command.cmd"
            # cmd.exe reads batch files in the console code page. Keep the file
            # ASCII and let cmd expand the profile directory at run time.
            $line = '"%~dp0..\{0}\node-{1}.exe" "%~dp0..\{0}\{2}.cjs" %*' -f $Channel, $version, $command
            [IO.File]::WriteAllLines($cmd, [string[]]@('@echo off', 'setlocal DisableDelayedExpansion', $line), [Text.Encoding]::ASCII)
            Move-Item -LiteralPath $cmd -Destination (Join-Path $bin "$command.cmd") -Force
            $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
            if (($userPath -split ';') -notcontains $bin) {
                [Environment]::SetEnvironmentVariable('Path', (($userPath, $bin | Where-Object { $_ }) -join ';'), 'User')
            }
            if (($env:Path -split ';') -notcontains $bin) { $env:Path += ";$bin" }
        }
        if ($result -ne 0) {
            $resume = '& "$env:LOCALAPPDATA\Aglit CLI\bin\' + $command + '.cmd" init'
            throw "Setup did not finish (exit $result). To resume in this window, run $resume"
        }
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
} $Channel
