import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';

type MacWebRtcInputCommand = {
  type: 'move' | 'click' | 'drag' | 'scroll' | 'type' | 'key';
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  deltaX?: number;
  deltaY?: number;
  clickType?: 'left' | 'right' | 'double';
  text?: string;
  key?: string;
  modifiers?: {
    shift?: boolean;
    control?: boolean;
    option?: boolean;
    command?: boolean;
  };
};

type WorkerResponse = {
  id?: string;
  ok?: boolean;
  error?: string;
};

type PendingRequest = {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const MAC_INPUT_WORKER_START_TIMEOUT_MS = 30_000;
const MAC_INPUT_WORKER_REQUEST_TIMEOUT_MS = 5_000;
const MAC_INPUT_WORKER_TYPE_TIMEOUT_MS = 30_000;
const READY_ID = '__ready__';

let worker: ChildProcessWithoutNullStreams | null = null;
let workerScriptPath: string | null = null;
let workerStartPromise: Promise<void> | null = null;
let nextRequestId = 0;
let stdoutBuffer = '';
const pendingRequests = new Map<string, PendingRequest>();

const swiftWorkerSource = String.raw`
import Foundation
import CoreGraphics
import ApplicationServices
import AppKit
import Darwin

struct Modifiers: Codable {
  let shift: Bool?
  let control: Bool?
  let option: Bool?
  let command: Bool?
}

struct Command: Codable {
  let id: String
  let type: String
  let x: Double?
  let y: Double?
  let fromX: Double?
  let fromY: Double?
  let toX: Double?
  let toY: Double?
  let deltaX: Double?
  let deltaY: Double?
  let clickType: String?
  let text: String?
  let key: String?
  let modifiers: Modifiers?
}

func respond(_ id: String, _ ok: Bool, _ error: String? = nil) {
  var payload: [String: Any] = ["id": id, "ok": ok]
  if let error = error {
    payload["error"] = error
  }
  if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
     let line = String(data: data, encoding: .utf8) {
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
    fflush(stdout)
  }
}

func requiredPoint(_ x: Double?, _ y: Double?) throws -> CGPoint {
  guard let x = x, let y = y else {
    throw NSError(domain: "AglitInputWorker", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing point"])
  }
  return CGPoint(x: x, y: y)
}

func eventSource() throws -> CGEventSource {
  guard let source = CGEventSource(stateID: .combinedSessionState) else {
    throw NSError(domain: "AglitInputWorker", code: 2, userInfo: [NSLocalizedDescriptionKey: "Unable to create event source"])
  }
  return source
}

func moveMouse(_ point: CGPoint, _ source: CGEventSource) throws {
  CGWarpMouseCursorPosition(point)
  CGAssociateMouseAndMouseCursorPosition(boolean_t(1))
  guard let event = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) else {
    throw NSError(domain: "AglitInputWorker", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to create move event"])
  }
  event.post(tap: .cghidEventTap)
}

func clickMouse(_ point: CGPoint, clickType: String?) throws {
  let source = try eventSource()
  try moveMouse(point, source)
  usleep(8_000)
  let rightClick = clickType == "right"
  let clickCount = clickType == "double" ? 2 : 1
  let button: CGMouseButton = rightClick ? .right : .left
  let downType: CGEventType = rightClick ? .rightMouseDown : .leftMouseDown
  let upType: CGEventType = rightClick ? .rightMouseUp : .leftMouseUp
  for index in 0..<clickCount {
    guard let down = CGEvent(mouseEventSource: source, mouseType: downType, mouseCursorPosition: point, mouseButton: button),
          let up = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: point, mouseButton: button) else {
      throw NSError(domain: "AglitInputWorker", code: 4, userInfo: [NSLocalizedDescriptionKey: "Failed to create click event"])
    }
    down.setIntegerValueField(.mouseEventClickState, value: Int64(index + 1))
    up.setIntegerValueField(.mouseEventClickState, value: Int64(index + 1))
    down.post(tap: .cghidEventTap)
    usleep(18_000)
    up.post(tap: .cghidEventTap)
    if index < clickCount - 1 {
      usleep(35_000)
    }
  }
}

func dragMouse(from start: CGPoint, to end: CGPoint) throws {
  let source = try eventSource()
  try moveMouse(start, source)
  usleep(8_000)
  guard let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left),
        let drag = CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: end, mouseButton: .left),
        let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left) else {
    throw NSError(domain: "AglitInputWorker", code: 5, userInfo: [NSLocalizedDescriptionKey: "Failed to create drag event"])
  }
  down.post(tap: .cghidEventTap)
  usleep(12_000)
  drag.post(tap: .cghidEventTap)
  usleep(12_000)
  up.post(tap: .cghidEventTap)
}

func typeText(_ text: String) {
  for scalar in text.unicodeScalars {
    let characters = Array(String(scalar).utf16)
    characters.withUnsafeBufferPointer { buffer in
      guard let baseAddress = buffer.baseAddress else { return }
      if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
        down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
        down.post(tap: .cghidEventTap)
      }
      if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
        up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
        up.post(tap: .cghidEventTap)
      }
    }
  }
}

func keyCodeFor(_ rawKey: String) -> CGKeyCode? {
  let key = rawKey.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let map: [String: CGKeyCode] = [
    "enter": 36, "return": 36, "tab": 48, "escape": 53, "esc": 53,
    "backspace": 51, "delete": 117, "forwarddelete": 117,
    "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "up": 126, "arrowup": 126, "down": 125, "arrowdown": 125,
    "left": 123, "arrowleft": 123, "right": 124, "arrowright": 124,
    "space": 49, " ": 49
  ]
  if let mapped = map[key] {
    return mapped
  }
  if key.count == 1 {
    return nil
  }
  return nil
}

func flagsFor(_ modifiers: Modifiers?) -> CGEventFlags {
  var raw: UInt64 = 0
  if modifiers?.shift == true { raw |= CGEventFlags.maskShift.rawValue }
  if modifiers?.control == true { raw |= CGEventFlags.maskControl.rawValue }
  if modifiers?.option == true { raw |= CGEventFlags.maskAlternate.rawValue }
  if modifiers?.command == true { raw |= CGEventFlags.maskCommand.rawValue }
  return CGEventFlags(rawValue: raw)
}

func pressKey(_ key: String, modifiers: Modifiers?) throws {
  if key.trimmingCharacters(in: .whitespacesAndNewlines).count == 1,
     keyCodeFor(key) == nil,
     modifiers == nil || (modifiers?.shift != true && modifiers?.control != true && modifiers?.option != true && modifiers?.command != true) {
    typeText(key)
    return
  }
  guard let code = keyCodeFor(key) else {
    if key.count == 1 {
      typeText(key)
      return
    }
    throw NSError(domain: "AglitInputWorker", code: 6, userInfo: [NSLocalizedDescriptionKey: "Unsupported key: \(key)"])
  }
  let flags = flagsFor(modifiers)
  guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
        let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else {
    throw NSError(domain: "AglitInputWorker", code: 7, userInfo: [NSLocalizedDescriptionKey: "Failed to create key event"])
  }
  down.flags = flags
  up.flags = flags
  down.post(tap: .cghidEventTap)
  usleep(18_000)
  up.post(tap: .cghidEventTap)
}

func scroll(_ command: Command) throws {
  let source = try eventSource()
  let vertical = Int32(max(-2000, min(2000, -(command.deltaY ?? 0))))
  let horizontal = Int32(max(-2000, min(2000, -(command.deltaX ?? 0))))
  guard let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: vertical, wheel2: horizontal, wheel3: 0) else {
    throw NSError(domain: "AglitInputWorker", code: 8, userInfo: [NSLocalizedDescriptionKey: "Failed to create scroll event"])
  }
  event.post(tap: .cghidEventTap)
}

func handle(_ command: Command) throws {
  switch command.type {
  case "move":
    try moveMouse(requiredPoint(command.x, command.y), eventSource())
  case "click":
    try clickMouse(requiredPoint(command.x, command.y), clickType: command.clickType)
  case "drag":
    try dragMouse(from: requiredPoint(command.fromX, command.fromY), to: requiredPoint(command.toX, command.toY))
  case "scroll":
    try scroll(command)
  case "type":
    typeText(command.text ?? "")
  case "key":
    try pressKey(command.key ?? "", modifiers: command.modifiers)
  default:
    throw NSError(domain: "AglitInputWorker", code: 9, userInfo: [NSLocalizedDescriptionKey: "Unsupported input type: \(command.type)"])
  }
}

let decoder = JSONDecoder()
respond("__ready__", true)
while let line = readLine() {
  guard let data = line.data(using: .utf8) else {
    continue
  }
  do {
    let command = try decoder.decode(Command.self, from: data)
    try handle(command)
    respond(command.id, true)
  } catch {
    let id = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["id"] as? String ?? "unknown"
    respond(id, false, String(describing: error))
  }
}
`;

const resetWorker = (error?: Error): void => {
  for (const pending of pendingRequests.values()) {
    clearTimeout(pending.timer);
    if (error) {
      pending.reject(error);
    }
  }
  pendingRequests.clear();
  if (workerScriptPath) {
    fs.rm(workerScriptPath, { force: true }, () => {});
  }
  worker = null;
  workerScriptPath = null;
  workerStartPromise = null;
  stdoutBuffer = '';
};

const handleWorkerLine = (line: string): void => {
  if (!line.trim()) {
    return;
  }
  let response: WorkerResponse;
  try {
    response = JSON.parse(line) as WorkerResponse;
  } catch {
    console.warn('[macos-webrtc-input-worker] Ignoring non-JSON worker output', { line });
    return;
  }
  const id = response.id;
  if (!id) {
    return;
  }
  const pending = pendingRequests.get(id);
  if (!pending) {
    return;
  }
  pendingRequests.delete(id);
  clearTimeout(pending.timer);
  if (response.ok) {
    pending.resolve();
  } else {
    pending.reject(new Error(response.error || 'macOS input worker command failed'));
  }
};

const startWorker = (): Promise<void> => {
  if (process.platform !== 'darwin') {
    return Promise.resolve();
  }
  if (worker && !worker.killed) {
    return workerStartPromise ?? Promise.resolve();
  }
  if (workerStartPromise) {
    return workerStartPromise;
  }

  workerScriptPath = path.join(
    os.tmpdir(),
    `aglit-macos-webrtc-input-worker-${process.pid}-${Date.now()}.swift`
  );
  fs.writeFileSync(workerScriptPath, swiftWorkerSource, 'utf8');
  worker = spawn('/usr/bin/swift', [workerScriptPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  workerStartPromise = new Promise<void>((resolve, reject) => {
    const startupTimer = setTimeout(() => {
      const error = new Error(
        `macOS input worker did not start within ${MAC_INPUT_WORKER_START_TIMEOUT_MS}ms`
      );
      reject(error);
      try {
        worker?.kill('SIGKILL');
      } catch {
        // Ignore cleanup races.
      }
      resetWorker(error);
    }, MAC_INPUT_WORKER_START_TIMEOUT_MS);

    pendingRequests.set(READY_ID, {
      resolve: () => {
        clearTimeout(startupTimer);
        resolve();
      },
      reject: error => {
        clearTimeout(startupTimer);
        reject(error);
      },
      timer: startupTimer,
    });
  });

  worker.stdout.on('data', chunk => {
    stdoutBuffer += chunk.toString();
    let newlineIndex = stdoutBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = stdoutBuffer.slice(0, newlineIndex);
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      handleWorkerLine(line);
      newlineIndex = stdoutBuffer.indexOf('\n');
    }
  });
  worker.stderr.on('data', chunk => {
    const text = chunk.toString().trim();
    if (text) {
      console.warn('[macos-webrtc-input-worker] stderr', text.slice(0, 1000));
    }
  });
  worker.on('error', error => {
    resetWorker(error);
  });
  worker.on('exit', (code, signal) => {
    resetWorker(new Error(`macOS input worker exited (code=${code}, signal=${signal})`));
  });

  return workerStartPromise;
};

export const prewarmMacWebRtcInputWorker = (): void => {
  if (process.platform !== 'darwin') {
    return;
  }
  void startWorker().catch(error => {
    console.warn('[macos-webrtc-input-worker] Failed to prewarm worker', error);
  });
};

export const dispatchMacWebRtcInput = async (
  command: MacWebRtcInputCommand,
  timeoutMs: number = command.type === 'type'
    ? MAC_INPUT_WORKER_TYPE_TIMEOUT_MS
    : MAC_INPUT_WORKER_REQUEST_TIMEOUT_MS,
  options: { waitForResponse?: boolean } = {}
): Promise<void> => {
  await startWorker();
  if (!worker || worker.killed || !worker.stdin.writable) {
    throw new Error('macOS input worker is not writable');
  }
  const id = `input-${Date.now()}-${++nextRequestId}`;
  if (options.waitForResponse === false) {
    await new Promise<void>((resolve, reject) => {
      worker!.stdin.write(`${JSON.stringify({ id, ...command })}\n`, error => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error(`macOS input worker command timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    pendingRequests.set(id, { resolve, reject, timer });
    worker!.stdin.write(`${JSON.stringify({ id, ...command })}\n`, error => {
      if (!error) {
        return;
      }
      pendingRequests.delete(id);
      clearTimeout(timer);
      reject(error);
    });
  });
};

if (process.platform === 'darwin') {
  setTimeout(prewarmMacWebRtcInputWorker, 5_000).unref?.();
}
