# Cross-Platform Desktop Automation Architecture

## Overview

The desktop automation system has been refactored to support multiple platforms (macOS, Windows, Linux) through a clean interface-based architecture. This allows platform-specific implementations while maintaining a unified API.

## Architecture

### Interface Layer

**`IDesktopAutomation`** - Defines the contract that all platform implementations must follow:
- Mouse operations: `click()`, `moveCursor()`, `drag()`
- Keyboard operations: `type()`
- Scrolling: `scroll()`
- Window management: `getWindows()`, `focusWindow()`
- Display information: `getDisplays()`, `getCursorPosition()`
- Capability detection: `isAvailable()`, `getAutomationMethod()`

### Execution Timeouts

- Desktop tools rely on a single shared timeout window of **5 seconds** for automation calls (AppleScript and other native helpers).
- UI-facing schemas no longer expose per-call timeout controls; adjustments must happen centrally in the automation layer if we need to revisit the default.
- This keeps behavior predictable and tightens failure detection when target apps hang or broadcasts stall.

### Platform Implementations

#### macOS (`MacOSDesktopAutomation`)
**Status:** ✅ Fully Implemented

**Automation Method:**
- **AppleScript/CoreGraphics** - Native macOS automation via System Events and Quartz events

**Features:**
- App identification via bundle IDs (e.g., `com.apple.reminders`)
- Window management using platform-specific enumeration helpers (AppleScript/PowerShell/wmctrl)
- macOS enumeration excludes named internal Electron infrastructure windows before app-level open, focus, capture, or input selects a target; hidden renderers must keep a stable internal-only window title
- Display detection via `system_profiler`
- Fast running-application enumeration via AppleScript

**Requirements:**
- macOS only (`process.platform === 'darwin'`)
- Built-in: `osascript` (AppleScript) for window metadata and interaction
- Accessibility and Screen Recording permissions granted to Aglit AI

#### Windows (`WindowsDesktopAutomation`)
**Status:** ✅ Implemented (RobotJS-based)

**Automation Methods:**
- **RobotJS** (primary) - Native Node.js desktop automation
- Uses `@hurdlegroup/robotjs` fork (actively maintained)
- Platform-specific window enumerators (PowerShell/wmctrl)

**Features:**
- ✅ Mouse control (click, move, drag)
- ✅ Keyboard input (type with character delay support)
- ✅ Scrolling (all directions)
- ✅ Window enumeration via platform-specific helpers
- ✅ Display detection (primary screen)
- ✅ Cursor position tracking
- ⚠️ Window focusing (not yet implemented - needs Win32 API)
- ⚠️ Multi-monitor support limited (primary screen only)

**Requirements:**
- Windows only (`process.platform === 'win32'`)
- **Optional dependency:** `@hurdlegroup/robotjs`
- Windows Build Tools (for compiling native modules)
- Visual Studio Build Tools or windows-build-tools

**Installation:**
```bash
npm install --save-optional @hurdlegroup/robotjs
```

**Limitations:**
- Lazy-loaded to avoid breaking other platforms
- Returns clear error if RobotJS not installed
- Multi-monitor support requires additional Win32 API integration
- Window focusing not yet implemented (fallback: return false)

#### Linux (`LinuxDesktopAutomation`)
**Status:** ✅ Implemented (RobotJS-based, X11)

**Automation Methods:**
- **RobotJS** (primary, X11 only) - Native Node.js desktop automation
- Uses `@hurdlegroup/robotjs` fork (actively maintained)
- Platform-specific window enumerators (PowerShell/wmctrl)
- **Note:** Wayland support requires ydotool (not yet implemented)

**Features:**
- ✅ Mouse control (click, move, drag) - X11 only
- ✅ Keyboard input (type with character delay support)
- ✅ Scrolling (all directions)
- ✅ Window enumeration via platform-specific helpers
- ✅ Display detection (primary screen)
- ✅ Cursor position tracking
- ⚠️ Window focusing (not yet implemented - needs wmctrl/xdotool)
- ⚠️ Multi-monitor support limited (primary screen only)
- ⚠️ Wayland support (not yet available - needs ydotool)

**Requirements:**
- Linux only (`process.platform === 'linux'`)
- **X11 display server** (Wayland not yet supported)
- **Optional dependency:** `@hurdlegroup/robotjs`
- Build dependencies (see below)

**Installation:**
```bash
# Install RobotJS
npm install --save-optional @hurdlegroup/robotjs

# Install build dependencies
# Ubuntu/Debian:
sudo apt-get install libxtst-dev libpng++-dev

# Fedora:
sudo dnf install libXtst-devel libpng-devel

# Arch:
sudo pacman -S libxtst libpng
```

**Limitations:**
- **X11 only** - RobotJS doesn't work on Wayland
- Lazy-loaded to avoid breaking other platforms
- Returns clear error if RobotJS not installed or missing build deps
- Multi-monitor support requires parsing xrandr output
- Window focusing not yet implemented (would need wmctrl/xdotool)

**Future Enhancements:**
- Wayland support via ydotool (shell out to command)
- Multi-monitor support via xrandr parsing
- Window focusing via wmctrl/xdotool
- Desktop environment detection

## Service Layer

### `DesktopService`

The service acts as a **factory** that creates the appropriate platform implementation:

```typescript
constructor() {
  this.automation = this.createPlatformAutomation();
}

private createPlatformAutomation(): IDesktopAutomation {
  switch (process.platform) {
    case 'darwin': return new MacOSDesktopAutomation();
    case 'win32': return new WindowsDesktopAutomation();
    case 'linux': return new LinuxDesktopAutomation();
  }
}
```

**Public Methods:**
- All automation methods delegate to `this.automation`
- Platform detection via `isAvailable()`
- Automation method reporting via `getAutomationMethod()`

**Backwards Compatibility:**
- Legacy helpers remain available while newer AppleScript utilities are rolled out.
- `checkMacOS()` kept but `checkPlatformSupported()` is the new standard

## Provider Layer

### `DesktopProvider`

**Tool Visibility:**
- Returns empty array for unsupported platforms
- Shows all tools on macOS, Windows, Linux
- Tools return "not yet implemented" errors on Windows/Linux until completed

**Platform Checks:**
```typescript
getTools(): ProviderTool[] {
  if (!['darwin', 'win32', 'linux'].includes(process.platform)) {
    return []; // Hide tools on unsupported platforms
  }
  // Return all tools
}

callTool(toolName, args): Promise<CallToolResult> {
  // Check if platform supported
  if (!supportedPlatforms.includes(process.platform)) {
    return error;
  }

  // Check if automation available
  if (!await this.desktopService.isAvailable()) {
    return "not yet implemented" error;
  }

  // Execute tool
}
```

## Tool Implementation

**No changes required** to existing tools! They continue to use `DesktopService` methods which now automatically delegate to the correct platform implementation.

Example from `ClickTool`:
```typescript
// This works on all platforms - the service handles platform differences
await this.desktopService.click(x, y, clickType);
```

## Benefits

1. **Unified API:** Same interface across all platforms
2. **Clean Separation:** Platform-specific code isolated in implementation classes
3. **Easy Testing:** Mock `IDesktopAutomation` for unit tests
4. **Future-Proof:** Add new platforms or methods without changing existing code
5. **Gradual Migration:** Windows/Linux implementations can be added incrementally
6. **Backwards Compatible:** Existing tools and code work without changes

## Migration Path

### Phase 1: ✅ Complete (Current State)
- Interface definition created
- macOS implementation extracted and working
- Windows/Linux stubs created
- Service factory implemented
- Provider filtering added
- Type checks passing

### Phase 2: Windows Implementation (Future)
- Install `windows-automation` or native module dependencies
- Implement `WindowsDesktopAutomation` methods
- Test on Windows VM
- Update documentation

### Phase 3: Linux Implementation (Future)
- Detect X11 vs Wayland
- Implement `LinuxDesktopAutomation` using xdotool/ydotool
- Test on Linux VM
- Update documentation

## Testing

**macOS:** All existing functionality preserved
```bash
# HMR will pick up changes automatically
# Test desktop tools in the running app
```

**Windows/Linux:** Tools visible but return "not yet implemented" errors
```bash
# On Windows or Linux, desktop tools will appear in the UI
# but executing them will return a clear error message
```

## File Structure

```
platforms/
├── IDesktopAutomation.ts           # Interface definition
├── README.md                        # This file
├── macos/
│   └── MacOSDesktopAutomation.ts   # macOS implementation (complete)
├── windows/
│   └── WindowsDesktopAutomation.ts # Windows stub
└── linux/
    └── LinuxDesktopAutomation.ts   # Linux stub
```

## Future Enhancements

1. **Windows Implementation:**
   - Investigate AutoHotkey integration
   - Alternative: Native Win32 API bindings
   - Use platform-specific helpers for window enumeration

2. **Linux Implementation:**
   - Detect X11 vs Wayland at runtime
   - Use xdotool for X11, ydotool for Wayland
   - Support multiple desktop environments

3. **VM Service:**
   - Apply same pattern to VM management
   - Create `IVMProvider` interface
   - Implementations: UTM (macOS), VirtualBox (all), Hyper-V (Windows), KVM (Linux)

4. **Additional Platforms:**
   - ChromeOS (via Linux container)
   - WSL2 (via Windows host integration)
