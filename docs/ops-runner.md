# Vasco Ops Runner

Separate serial runner for automation YAML v2. Claude must run the checks and build
before launch. The existing server build includes `server/runner/**/*.ts` and promotes
the entry to `dist-server/server/runner/index.js`. No task has been registered here.

The launcher uses Python 3.12 at
`C:\Users\vasco\AppData\Local\Programs\Python\Python312\python.exe` and
`C:\Users\vasco\vasco-os`. It removes inherited database overrides so the runner uses
the UI's default `~/.cloudcli/ops.db`. `VASCO_OS_HOME` defaults to `~/.vasco-os`.
Console output goes to `logs/ops-runner.log`; lifecycle logs go to
`<VASCO_OS_HOME>/runner/runner.log`. No secret environment variables reach children.

Vasco runs these exact commands himself in PowerShell (path = the installed checkout after merge):

```powershell
$runnerRoot = 'C:\Users\vasco\vasco-command-center'
$runnerUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$runnerAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $runnerRoot + '\start-ops-runner.ps1"') -WorkingDirectory $runnerRoot
$runnerTrigger = New-ScheduledTaskTrigger -AtLogOn -User $runnerUser
$runnerPrincipal = New-ScheduledTaskPrincipal -UserId $runnerUser -LogonType Interactive -RunLevel Limited
$runnerSettings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Vasco Ops Runner' -Action $runnerAction -Trigger $runnerTrigger -Principal $runnerPrincipal -Settings $runnerSettings
```

The invocation-only `-ExecutionPolicy Bypass` matches the existing command-center
launcher's documented usage; it does not change machine or user policy. The launcher
stays alive while its hidden child runs, propagating its exit code for restart-on-failure.
It refuses an existing runner process; the database lease also prevents simultaneous owners.

SIGINT/SIGTERM stops ticks, kills the child tree, records `runner_stopped`, then releases
the lease. Forced Windows task termination may bypass signal handlers: the next owner
waits for the 60-second lease age and records leftover running work as
`runner_interrupted`. It never automatically repeats that run.

Approvals suspend a run and free the execution slot. Approval resumes the stored config
snapshot and rechecks the whitelist hash. The run timeout is wall-clock time from its
first start, including approval waits and retry backoff. Routing proposal decisions are
records only; the runner never modifies proposal files or routing.yaml.

Runner-local types and the ops adapter are deliberate scope exceptions to backend
module conventions: this task may not edit `server/shared` or `server/modules`.
The current v2 parser rejects the optional `approval` block. Discovery validates the
narrow `approval.approvers` extension locally, then passes the rest to the existing
parser and restores the extension in the snapshot. No ops module was modified.

Tests under `server/runner/tests` use temporary databases/directories and injected
clocks/spawners. They were written without executing tests, lint, typecheck, or build.
