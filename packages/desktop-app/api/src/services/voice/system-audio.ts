import { spawn } from 'node:child_process';

/** No shell interpolation or text in command-line/process listings. */
async function audioCommand(command: string, args: string[], signal: AbortSignal, input = '') {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, signal });
    const deadline = setTimeout(() => { child.kill(); reject(Error('Device speech command timed out')); }, 120_000);
    child.once('error', () => { clearTimeout(deadline); reject(Error('Device speech command unavailable')); });
    child.once('close', code => {
      clearTimeout(deadline);
      code === 0 ? resolve() : reject(Error('Device speech command failed'));
    });
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
}
const powershell = 'powershell.exe';
export async function synthesizeBuiltInSpeech(text: string, outputPath: string, signal: AbortSignal) {
  if (process.platform === 'darwin') {
    await audioCommand('/usr/bin/say', ['-o', outputPath, '--file-format=WAVE', '--data-format=LEI16@22050', '-f', '-'], signal, text);
  } else if (process.platform === 'win32') {
    // Both values travel over stdin; neither can become PowerShell source.
    await audioCommand(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "Add-Type -AssemblyName System.Speech; $v = [Console]::In.ReadToEnd() | ConvertFrom-Json; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; try { $s.SetOutputToWaveFile($v.path); $s.Speak([string]$v.text) } finally { $s.Dispose() }"],
      signal, JSON.stringify({ path: outputPath, text }));
  } else {
    await audioCommand('espeak', ['--stdin', '-w', outputPath], signal, text);
  }
}
export async function playDeviceSpeech(outputPath: string, signal: AbortSignal) {
  if (process.platform === 'darwin') await audioCommand('/usr/bin/afplay', [outputPath], signal);
  else if (process.platform === 'win32') await audioCommand(powershell,
    ['-NoProfile', '-NonInteractive', '-Command',
      "$p = New-Object System.Media.SoundPlayer([Console]::In.ReadToEnd()); try { $p.PlaySync() } finally { $p.Dispose() }"],
    signal, outputPath);
  else await audioCommand('aplay', [outputPath], signal);
}
