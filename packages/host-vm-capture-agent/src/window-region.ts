import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { runCommand, shellQuote } from './command.js';
import type {
  HostVmAdapterKind,
  HostVmCaptureConfig,
  HostVmFrame,
  HostVmInputEvent,
  HostVmInputResult,
  HostVmWindowBounds,
} from './types.js';

export interface HostWindowDriver {
  findWindow(): Promise<{ title: string | null; bounds: HostVmWindowBounds } | null>;
  capture(bounds: HostVmWindowBounds, timeoutMs: number): Promise<Buffer>;
  input(bounds: HostVmWindowBounds, event: HostVmInputEvent): Promise<void>;
}

export class WindowRegionVmAdapter {
  readonly kind: HostVmAdapterKind;

  constructor(
    kind: HostVmAdapterKind,
    private readonly config: HostVmCaptureConfig,
    private readonly driver: HostWindowDriver
  ) {
    this.kind = kind;
  }

  async health() {
    const window = await this.driver.findWindow();
    const bounds = window?.bounds ?? this.config.windowBounds;
    return {
      ok: Boolean(bounds),
      adapter: this.kind,
      platform: process.platform,
      vmName: this.config.vmName,
      windowTitle: window?.title ?? this.config.windowTitle,
      bounds: bounds ?? null,
      ...(bounds ? {} : { message: 'VM console window was not found' }),
    };
  }

  async captureFrame(): Promise<HostVmFrame> {
    const window = await this.driver.findWindow();
    const bounds = window?.bounds ?? this.config.windowBounds;
    if (!bounds) {
      throw new Error('VM console window was not found');
    }
    const png = await this.driver.capture(bounds, this.config.captureTimeoutMs);
    return {
      ok: true,
      adapter: this.kind,
      capturedAt: new Date().toISOString(),
      contentType: 'image/png',
      width: bounds.width,
      height: bounds.height,
      png,
    };
  }

  async dispatchInput(event: HostVmInputEvent): Promise<HostVmInputResult> {
    const window = await this.driver.findWindow();
    const bounds = window?.bounds ?? this.config.windowBounds;
    if (!bounds) {
      return {
        ok: false,
        adapter: this.kind,
        handled: false,
        message: 'VM console window was not found',
      };
    }
    await this.driver.input(bounds, event);
    return { ok: true, adapter: this.kind, handled: true };
  }
}

export const absolutePoint = (
  bounds: HostVmWindowBounds,
  x: number | undefined,
  y: number | undefined
): { x: number; y: number } => {
  const safeX = Number.isFinite(x) ? Math.max(0, Math.min(bounds.width, Math.round(x!))) : 0;
  const safeY = Number.isFinite(y) ? Math.max(0, Math.min(bounds.height, Math.round(y!))) : 0;
  return { x: bounds.x + safeX, y: bounds.y + safeY };
};

export class MacOsWindowDriver implements HostWindowDriver {
  constructor(
    private readonly processNames: string[],
    private readonly titleHint: string | null
  ) {}

  async findWindow(): Promise<{ title: string | null; bounds: HostVmWindowBounds } | null> {
    const titleFilter = this.titleHint ?? '';
    const script = `
      tell application "System Events"
        set procNames to ${JSON.stringify(this.processNames)}
        set titleHint to ${JSON.stringify(titleFilter)}
        repeat with procName in procNames
          if exists process (procName as text) then
            tell process (procName as text)
              repeat with w in windows
                set windowTitle to name of w as text
                if titleHint is "" or windowTitle contains titleHint then
                  set p to position of w
                  set s to size of w
                  return windowTitle & "\t" & (item 1 of p) & "\t" & (item 2 of p) & "\t" & (item 1 of s) & "\t" & (item 2 of s)
                end if
              end repeat
            end tell
          end if
        end repeat
      end tell
      return ""
    `;
    const { stdout } = await runCommand('/usr/bin/osascript', ['-e', script], { timeoutMs: 3000 });
    const parts = stdout.trim().split('\t');
    if (parts.length < 5) {
      return null;
    }
    const [, x, y, width, height] = parts;
    const bounds = {
      x: Number.parseInt(x!, 10),
      y: Number.parseInt(y!, 10),
      width: Number.parseInt(width!, 10),
      height: Number.parseInt(height!, 10),
    };
    if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.width) || bounds.width <= 0) {
      return null;
    }
    return { title: parts[0] || null, bounds };
  }

  async capture(bounds: HostVmWindowBounds, timeoutMs: number): Promise<Buffer> {
    const outputPath = path.join(os.tmpdir(), `aglit-host-vm-frame-${process.pid}-${Date.now()}.png`);
    try {
      await runCommand(
        '/usr/sbin/screencapture',
        ['-x', '-t', 'png', '-R', `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`, outputPath],
        { timeoutMs }
      );
      return await fs.readFile(outputPath);
    } finally {
      await fs.rm(outputPath, { force: true }).catch(() => undefined);
    }
  }

  async input(bounds: HostVmWindowBounds, event: HostVmInputEvent): Promise<void> {
    if (event.type === 'type') {
      await runCommand('/usr/bin/osascript', ['-e', `tell application "System Events" to keystroke ${JSON.stringify(event.text)}`], {
        timeoutMs: 3000,
      });
      return;
    }
    if (event.type === 'key') {
      await runCommand('/usr/bin/osascript', ['-e', buildMacKeyScript(event.key)], { timeoutMs: 3000 });
      return;
    }
    if (event.type === 'click' || event.type === 'move' || event.type === 'mouseDown' || event.type === 'mouseUp') {
      const point = absolutePoint(bounds, event.x, event.y);
      const action = event.type === 'move' ? 'mousemove' : 'click';
      await runCommand('/usr/bin/python3', ['-c', macQuartzMouseScript(action, point.x, point.y)], { timeoutMs: 3000 });
      return;
    }
    if (event.type === 'drag') {
      const from = absolutePoint(bounds, event.fromX, event.fromY);
      const to = absolutePoint(bounds, event.toX, event.toY);
      await runCommand('/usr/bin/python3', ['-c', macQuartzDragScript(from.x, from.y, to.x, to.y)], {
        timeoutMs: 5000,
      });
      return;
    }
    if (event.type === 'scroll') {
      const point = absolutePoint(bounds, event.x, event.y);
      await runCommand(
        '/usr/bin/python3',
        ['-c', macQuartzScrollScript(point.x, point.y, event.deltaX ?? 0, event.deltaY ?? 0)],
        { timeoutMs: 3000 }
      );
    }
  }
}

const buildMacKeyScript = (key: string): string => {
  const normalized = key.length === 1 ? `keystroke ${JSON.stringify(key)}` : `key code ${macKeyCode(key)}`;
  return `tell application "System Events" to ${normalized}`;
};

const macKeyCode = (key: string): number => {
  const map: Record<string, number> = {
    Enter: 36,
    Return: 36,
    Escape: 53,
    Backspace: 51,
    Delete: 51,
    Tab: 48,
    ArrowLeft: 123,
    ArrowRight: 124,
    ArrowDown: 125,
    ArrowUp: 126,
    Space: 49,
  };
  return map[key] ?? 36;
};

const macQuartzMouseScript = (action: string, x: number, y: number): string => `
import Quartz
x=${x}
y=${y}
move=Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, (x, y), Quartz.kCGMouseButtonLeft)
Quartz.CGEventPost(Quartz.kCGHIDEventTap, move)
if ${JSON.stringify(action)} == "click":
    down=Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDown, (x, y), Quartz.kCGMouseButtonLeft)
    up=Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseUp, (x, y), Quartz.kCGMouseButtonLeft)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)
`;

const macQuartzDragScript = (fromX: number, fromY: number, toX: number, toY: number): string => `
import Quartz, time
down=Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDown, (${fromX}, ${fromY}), Quartz.kCGMouseButtonLeft)
Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)
move=Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDragged, (${toX}, ${toY}), Quartz.kCGMouseButtonLeft)
Quartz.CGEventPost(Quartz.kCGHIDEventTap, move)
time.sleep(0.05)
up=Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseUp, (${toX}, ${toY}), Quartz.kCGMouseButtonLeft)
Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)
`;

const macQuartzScrollScript = (x: number, y: number, deltaX: number, deltaY: number): string => `
import Quartz
move=Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, (${x}, ${y}), Quartz.kCGMouseButtonLeft)
Quartz.CGEventPost(Quartz.kCGHIDEventTap, move)
event=Quartz.CGEventCreateScrollWheelEvent(None, Quartz.kCGScrollEventUnitPixel, 2, ${Math.round(deltaY)}, ${Math.round(deltaX)})
Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)
`;

export class WindowsWindowDriver implements HostWindowDriver {
  constructor(private readonly titleHint: string | null) {}

  async findWindow(): Promise<{ title: string | null; bounds: HostVmWindowBounds } | null> {
    const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr extra);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@
$hint = ${JSON.stringify(this.titleHint ?? 'Virtual Machine Connection')}
$found = $null
[W]::EnumWindows({ param($h,$l)
  if (-not [W]::IsWindowVisible($h)) { return $true }
  $sb = New-Object System.Text.StringBuilder 512
  [void][W]::GetWindowText($h, $sb, $sb.Capacity)
  $title = $sb.ToString()
  if ($title -and $title.Contains($hint)) {
    $rect = New-Object W+RECT
    [void][W]::GetWindowRect($h, [ref]$rect)
    $script:found = $title + [char]9 + $rect.Left + [char]9 + $rect.Top + [char]9 + ($rect.Right - $rect.Left) + [char]9 + ($rect.Bottom - $rect.Top)
    return $false
  }
  return $true
}, [IntPtr]::Zero) | Out-Null
$found
`;
    const { stdout } = await runCommand('powershell.exe', ['-NoProfile', '-Command', script], { timeoutMs: 5000 });
    const parts = stdout.trim().split('\t');
    if (parts.length < 5) return null;
    return {
      title: parts[0] || null,
      bounds: {
        x: Number.parseInt(parts[1]!, 10),
        y: Number.parseInt(parts[2]!, 10),
        width: Number.parseInt(parts[3]!, 10),
        height: Number.parseInt(parts[4]!, 10),
      },
    };
  }

  async capture(bounds: HostVmWindowBounds, timeoutMs: number): Promise<Buffer> {
    const outputPath = path.join(os.tmpdir(), `aglit-host-vm-frame-${process.pid}-${Date.now()}.png`);
    const script = `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap ${bounds.width}, ${bounds.height}
$graphics = [System.Drawing.Graphics]::FromImage($bmp)
$graphics.CopyFromScreen(${bounds.x}, ${bounds.y}, 0, 0, $bmp.Size)
$bmp.Save(${JSON.stringify(outputPath)}, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bmp.Dispose()
`;
    try {
      await runCommand('powershell.exe', ['-NoProfile', '-Command', script], { timeoutMs });
      return await fs.readFile(outputPath);
    } finally {
      await fs.rm(outputPath, { force: true }).catch(() => undefined);
    }
  }

  async input(bounds: HostVmWindowBounds, event: HostVmInputEvent): Promise<void> {
    if (event.type === 'type') {
      await runCommand(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${JSON.stringify(event.text)})`,
        ],
        { timeoutMs: 3000 }
      );
      return;
    }
    if (event.type === 'key') {
      await runCommand(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${JSON.stringify(windowsSendKey(event.key))})`,
        ],
        { timeoutMs: 3000 }
      );
      return;
    }
    if (event.type === 'click' || event.type === 'move' || event.type === 'mouseDown' || event.type === 'mouseUp') {
      const point = absolutePoint(bounds, event.x, event.y);
      await runCommand('powershell.exe', ['-NoProfile', '-Command', windowsMouseScript(point.x, point.y, event.type)], {
        timeoutMs: 3000,
      });
      return;
    }
    if (event.type === 'drag') {
      const from = absolutePoint(bounds, event.fromX, event.fromY);
      const to = absolutePoint(bounds, event.toX, event.toY);
      await runCommand('powershell.exe', ['-NoProfile', '-Command', windowsDragScript(from.x, from.y, to.x, to.y)], {
        timeoutMs: 5000,
      });
    }
  }
}

const windowsSendKey = (key: string): string => {
  const map: Record<string, string> = {
    Enter: '{ENTER}',
    Return: '{ENTER}',
    Escape: '{ESC}',
    Backspace: '{BACKSPACE}',
    Delete: '{DELETE}',
    Tab: '{TAB}',
    ArrowLeft: '{LEFT}',
    ArrowRight: '{RIGHT}',
    ArrowDown: '{DOWN}',
    ArrowUp: '{UP}',
    Space: ' ',
  };
  return map[key] ?? key;
};

const windowsMousePreamble = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class M {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
"@
`;

const windowsMouseScript = (x: number, y: number, type: string): string => {
  const down = '[M]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero)';
  const up = '[M]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)';
  const action =
    type === 'mouseDown' ? down : type === 'mouseUp' ? up : type === 'click' ? `${down}; ${up}` : '';
  return `${windowsMousePreamble}[M]::SetCursorPos(${x}, ${y}) | Out-Null; ${action}`;
};

const windowsDragScript = (fromX: number, fromY: number, toX: number, toY: number): string =>
  `${windowsMousePreamble}[M]::SetCursorPos(${fromX}, ${fromY}) | Out-Null; [M]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 50; [M]::SetCursorPos(${toX}, ${toY}) | Out-Null; Start-Sleep -Milliseconds 50; [M]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)`;

export class LinuxWindowDriver implements HostWindowDriver {
  constructor(private readonly titleHint: string | null) {}

  async findWindow(): Promise<{ title: string | null; bounds: HostVmWindowBounds } | null> {
    const hint = this.titleHint ?? 'QEMU';
    const script = `id=$(xdotool search --name ${shellQuote(hint)} | head -1); [ -n "$id" ] || exit 2; xdotool getwindowname "$id"; xwininfo -id "$id" | awk '/Absolute upper-left X/ {x=$4} /Absolute upper-left Y/ {y=$4} /Width:/ {w=$2} /Height:/ {h=$2} END {print x "\\t" y "\\t" w "\\t" h}'`;
    const { stdout } = await runCommand('/usr/bin/env', ['bash', '-lc', script], { timeoutMs: 5000 });
    const lines = stdout.trim().split('\n');
    const parts = (lines[1] ?? '').split('\t');
    if (parts.length < 4) return null;
    return {
      title: lines[0] || null,
      bounds: {
        x: Number.parseInt(parts[0]!, 10),
        y: Number.parseInt(parts[1]!, 10),
        width: Number.parseInt(parts[2]!, 10),
        height: Number.parseInt(parts[3]!, 10),
      },
    };
  }

  async capture(bounds: HostVmWindowBounds, timeoutMs: number): Promise<Buffer> {
    const outputPath = path.join(os.tmpdir(), `aglit-host-vm-frame-${process.pid}-${Date.now()}.png`);
    try {
      await runCommand('/usr/bin/env', ['bash', '-lc', `import -window root -crop ${bounds.width}x${bounds.height}+${bounds.x}+${bounds.y} ${shellQuote(outputPath)}`], {
        timeoutMs,
      });
      return await fs.readFile(outputPath);
    } finally {
      await fs.rm(outputPath, { force: true }).catch(() => undefined);
    }
  }

  async input(bounds: HostVmWindowBounds, event: HostVmInputEvent): Promise<void> {
    if (event.type === 'click' || event.type === 'move') {
      const point = absolutePoint(bounds, event.x, event.y);
      await runCommand('/usr/bin/env', ['bash', '-lc', `xdotool mousemove ${point.x} ${point.y}${event.type === 'click' ? ' click 1' : ''}`], {
        timeoutMs: 3000,
      });
      return;
    }
    if (event.type === 'mouseDown' || event.type === 'mouseUp') {
      const point = absolutePoint(bounds, event.x, event.y);
      await runCommand(
        '/usr/bin/env',
        ['bash', '-lc', `xdotool mousemove ${point.x} ${point.y} ${event.type === 'mouseDown' ? 'mousedown' : 'mouseup'} 1`],
        { timeoutMs: 3000 }
      );
      return;
    }
    if (event.type === 'drag') {
      const from = absolutePoint(bounds, event.fromX, event.fromY);
      const to = absolutePoint(bounds, event.toX, event.toY);
      await runCommand(
        '/usr/bin/env',
        ['bash', '-lc', `xdotool mousemove ${from.x} ${from.y} mousedown 1 mousemove ${to.x} ${to.y} mouseup 1`],
        { timeoutMs: 5000 }
      );
      return;
    }
    if (event.type === 'type') {
      await runCommand('/usr/bin/env', ['bash', '-lc', `xdotool type -- ${shellQuote(event.text)}`], {
        timeoutMs: 3000,
      });
      return;
    }
    if (event.type === 'key') {
      await runCommand('/usr/bin/env', ['bash', '-lc', `xdotool key ${shellQuote(linuxKeyName(event.key))}`], {
        timeoutMs: 3000,
      });
      return;
    }
    if (event.type === 'scroll') {
      const point = absolutePoint(bounds, event.x, event.y);
      const clicks = Math.max(1, Math.min(8, Math.round(Math.abs(event.deltaY ?? 0) / 120) || 1));
      const button = (event.deltaY ?? 0) > 0 ? 5 : 4;
      await runCommand(
        '/usr/bin/env',
        ['bash', '-lc', `xdotool mousemove ${point.x} ${point.y} click --repeat ${clicks} ${button}`],
        { timeoutMs: 3000 }
      );
    }
  }
}

const linuxKeyName = (key: string): string => {
  const map: Record<string, string> = {
    Enter: 'Return',
    Return: 'Return',
    Escape: 'Escape',
    Backspace: 'BackSpace',
    Delete: 'Delete',
    Tab: 'Tab',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    ArrowDown: 'Down',
    ArrowUp: 'Up',
    Space: 'space',
  };
  return map[key] ?? key;
};
