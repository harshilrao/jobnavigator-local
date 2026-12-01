<#
.SYNOPSIS
    Sets up the JobSpy Python worker.
.PARAMETER PythonPath
    Optional path to a Python 3.10+ executable for creating the virtual environment.
.EXAMPLE
    .\workers\jobspy\setup.ps1
#>

param([string]$PythonPath)

$ErrorActionPreference = 'Stop'

$workerDir = $PSScriptRoot
$venvDir = Join-Path $workerDir '.venv'
$runningOnWindows = $env:OS -eq 'Windows_NT'
$venvPython = if ($runningOnWindows) { Join-Path $venvDir 'Scripts\python.exe' } else { Join-Path $venvDir 'bin/python' }
$requirements = Join-Path $workerDir 'requirements.txt'

function Resolve-CompatiblePython {
    param([string]$Executable)

    # Windows PowerShell can turn native stderr into a terminating error on redirection.
    $ErrorActionPreference = 'Continue'
    $PSNativeCommandUseErrorActionPreference = $false
    $resolved = & $Executable -c 'import sys; print(sys.executable) if sys.version_info >= (3, 10) else sys.exit(1)' 2>$null
    if ($LASTEXITCODE -eq 0 -and $resolved -is [string] -and (Test-Path -LiteralPath $resolved -PathType Leaf)) {
        return $resolved
    }
}

function Get-RegisteredPython {
    # Listing runtimes works with both Windows launchers and does not trigger an install.
    $ErrorActionPreference = 'Continue'
    $PSNativeCommandUseErrorActionPreference = $false
    foreach ($launcher in (Get-Command py -CommandType Application -All -ErrorAction SilentlyContinue)) {
        foreach ($line in (& $launcher.Source -0p 2>$null)) {
            if ($line -match '\s(?<path>(?:[A-Za-z]:\\|\\\\).*\.exe)\s*$') {
                $Matches.path
            }
        }
    }
}

Write-Host "=== JobSpy Worker Setup ===" -ForegroundColor Green
Write-Host "Worker directory: $workerDir"
Write-Host "Venv directory: $venvDir"

if ((Test-Path -LiteralPath $venvPython -PathType Leaf) -and (Resolve-CompatiblePython $venvPython)) {
    Write-Host "Using the existing virtual environment."
} else {
    if ($PythonPath) {
        if (-not (Test-Path -LiteralPath $PythonPath -PathType Leaf)) {
            throw "Python executable not found at '$PythonPath'."
        }
        $python = Resolve-CompatiblePython (Resolve-Path -LiteralPath $PythonPath).Path
        if (-not $python) {
            throw "The executable at '$PythonPath' could not run Python 3.10 or later."
        }
    } else {
        $python = $null
        $candidates = @(
            if ($runningOnWindows) { Get-RegisteredPython }
            Get-Command python, python3 -CommandType Application -All -ErrorAction SilentlyContinue |
                Select-Object -ExpandProperty Source
        )
        foreach ($candidate in ($candidates | Select-Object -Unique)) {
            $python = Resolve-CompatiblePython $candidate
            if ($python) { break }
        }
        if (-not $python) {
            if ($runningOnWindows) {
                throw 'Python 3.10 or later is required. Run winget install --exact --id Python.Python.3.12, then open a new PowerShell window and rerun setup.ps1.'
            }
            throw 'Python 3.10 or later is required. Install Python with venv support and rerun setup.ps1.'
        }
    }

    Write-Host "Creating the virtual environment with $python"
    & $python -m venv $venvDir
    if ($LASTEXITCODE -ne 0) {
        throw 'Failed to create the JobSpy virtual environment.'
    }
}

Write-Host "Installing requirements from $requirements..."
& $venvPython -m pip --disable-pip-version-check install -r $requirements
if ($LASTEXITCODE -ne 0) {
    throw 'Failed to install the JobSpy dependencies.'
}

Write-Host "Verifying JobSpy installation..."
& $venvPython -c "from importlib.metadata import version; from jobspy import scrape_jobs; print('JobSpy ' + version('python-jobspy'))"
if ($LASTEXITCODE -ne 0) {
    throw 'JobSpy import test failed.'
}

$worker = Join-Path $workerDir 'worker.py'
& $venvPython -m py_compile $worker
if ($LASTEXITCODE -ne 0) {
    throw 'Worker script syntax check failed.'
}

Write-Host "`n=== Setup Complete ===" -ForegroundColor Green
Write-Host "Worker ready at: $worker"
Write-Host "Python executable: $venvPython"
Write-Host "See workers/jobspy/README.md for a diagnostic request."
