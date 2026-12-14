# Windows terminal read timing, 14 December 2026

EFTO-1498 measured Windows PowerShell in one Eglit Staging chat terminal on
5.0.25444.0 with 156.857 GiB free on C:. The two long reads overlapped the
sleep. Neither added another two minutes after the command finished.

## Reproduction

Submit each line separately with Enter. After the second line, call `view`
on the same terminal with `wait_seconds=120`. Repeat the pair, then call
`view` without a wait on the idle terminal. Compare the tool start, shell
timestamps and capture time on the same device. All times below are UTC.

```powershell
Write-Output ('Quick '+[datetime]::UtcNow.ToString('o'))
Write-Output ('Start '+[datetime]::UtcNow.ToString('o')); Start-Sleep -Seconds 120; Write-Output ('End '+[datetime]::UtcNow.ToString('o'))
```

| Staging measurement | First pass | Repeat |
| --- | ---: | ---: |
| Quick input duration | 4.886 s | 1.077 s |
| Long input duration | 1.133 s | 1.049 s |
| Long read started | 21:53:51.160 | 21:58:21.109 |
| PowerShell start | 21:53:46.258 | 21:58:15.790 |
| PowerShell end | 21:55:46.283 | 22:00:15.792 |
| Read result | 21:55:47.655 | 22:00:16.706 |
| Read duration | 116.495 s | 115.597 s |
| Time from shell end to result | 1.372 s | 0.914 s |
| Quick submission to print | 0.314 s | 10.124 s |
| Quick submission to result with output | 5.079 s | 11.310 s |
| Wait outcome | finished | finished |

## Where the time went

The device session timeline pairs each tool start with its result. The
first quick call ran from 21:53:27.085 to 21:53:32.164 (5.079 s). PowerShell
printed at 21:53:27.399, just 314 ms after the call began. The input
duration covers only part of that call. The repeat quick command required a
separate read. Its 11.310 s total included a 7.393 s gap between calls,
overlapping the wait for the shell to print. The result followed the print
by 1.186 s.

The first delayed submission
started at 21:53:40.174, roughly six seconds before the shell printed its
start line. Its initial preview had no output. The later read returned both
lines. The device log recorded 147.4 ms and 198.7 ms storage writes for this terminal
around the start of the command. Those timings alone do not explain the gap.

The control read on the same idle terminal returned no new output in
139 ms (22:00:25.580 to 22:00:25.719). Both long reads waited for the shell to finish. Neither timed out.
The first read began with 115.123 s of sleep remaining. Its result arrived
1.372 s after the end timestamp. The second arrived 0.914 s after the end
timestamp.

In [the read handler](../../packages/desktop-app/api/src/services/tool/first-party-providers/terminal/tools/view-terminal.ts),
a timed view checks for an active command every 250 ms and confirms idle
for 750 ms before capturing output. The 120 s limit applies to one wait.
It does not stop the shell process. Repeating timed reads on an unfinished
scan can therefore occupy several minutes. For a progress check, omit
`wait_seconds`. For completion, check the result and prompt before sending
another command.

These are repeat measurements on the same build. No runtime change was
made. The 3–12 minute Production stall and the non-returning directory
scan were not reproduced. The measurements do not establish disk pressure
as a cause. On recurrence, correlate the affected terminal's submission,
PowerShell start and end, each read outcome and the device result time
before attributing the delay to command execution or output delivery.
