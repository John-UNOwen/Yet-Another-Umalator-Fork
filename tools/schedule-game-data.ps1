<#
.SYNOPSIS
Registers (or removes) a daily Windows scheduled task that runs
`node tools/update-game-data.mjs --commit` in this repository.

.DESCRIPTION
The task runs as the current user, only while they are signed in, daily at the
given time, and catches up after a missed run. Each run that finds a new game
master.mdb commits the update to a data/game-<date>-<hash> branch off master and
leaves the checkout as it was. Nothing is pushed. Output is appended to
umalator-data-update.log in the local app data folder.

.EXAMPLE
pwsh tools/schedule-game-data.ps1
pwsh tools/schedule-game-data.ps1 -At 21:30
pwsh tools/schedule-game-data.ps1 -Remove
#>
param(
	[string]$At = '06:00',
	[string]$RepoPath = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
	[switch]$Remove
)

$ErrorActionPreference = 'Stop'
$name = 'Umalator game data update'

if ($Remove) {
	Unregister-ScheduledTask -TaskName $name -Confirm:$false
	Write-Output "Removed the scheduled task '$name'."
	return
}

$node = (Get-Command node).Source
$log = Join-Path $env:LOCALAPPDATA 'umalator-data-update.log'
# cmd /c for the log redirect; the date line separates runs in the log.
$command = "echo ==== %DATE% %TIME% >> `"$log`" && `"$node`" tools\update-game-data.mjs --commit >> `"$log`" 2>&1"

$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $command" -WorkingDirectory $RepoPath
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30)

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings `
	-Description "Copies the Global client's master.mdb into $RepoPath and commits the data update to a data/game-* branch (never pushes)." `
	-Force | Out-Null

Write-Output "Registered '$name': daily at $At in $RepoPath, log at $log."
