const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('notification action completion runs on main exactly once across callback races', { skip: process.platform !== 'darwin' }, () => {
  const source = fs.readFileSync(path.join(__dirname, '../ios/AglitAI/AppDelegate.swift'), 'utf8');
  const gate = source.slice(source.indexOf('private final class NotificationActionCompletionGate'), source.indexOf('\nclass ReactNativeDelegate:'));
  assert.ok(gate.startsWith('private final class NotificationActionCompletionGate'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-notification-completion-'));
  try {
    const harness = `import Foundation
struct UIBackgroundTaskIdentifier: Equatable {
  let rawValue: Int
  static let invalid = UIBackgroundTaskIdentifier(rawValue: -1)
}
final class UIApplication {
  static let shared = UIApplication()
  var ended: [Int] = []
  func endBackgroundTask(_ identifier: UIBackgroundTaskIdentifier) {
    precondition(Thread.isMainThread, "background task ended off-main")
    ended.append(identifier.rawValue)
  }
}
${gate}
func drain(until predicate: () -> Bool) {
  let deadline = Date().addingTimeInterval(3)
  while !predicate() && Date() < deadline {
    RunLoop.main.run(until: Date().addingTimeInterval(0.01))
  }
  precondition(predicate(), "completion never delivered")
}
var completions = 0
private let raced = NotificationActionCompletionGate {
  precondition(Thread.isMainThread, "notification completion entered UIKit off-main")
  completions += 1
}
raced.setBackgroundTaskIdentifier(UIBackgroundTaskIdentifier(rawValue: 42))
let workers = DispatchGroup()
for _ in 0..<32 {
  workers.enter()
  DispatchQueue.global().async { raced.finish(); workers.leave() }
}
workers.wait()
drain { completions == 1 && UIApplication.shared.ended == [42] }
raced.finish()
precondition(completions == 1)

// A deadline may fire before beginBackgroundTask returns its identifier.
var lateCompletions = 0
private let late = NotificationActionCompletionGate {
  precondition(Thread.isMainThread)
  lateCompletions += 1
}
workers.enter()
DispatchQueue.global().async {
  late.finish()
  late.setBackgroundTaskIdentifier(UIBackgroundTaskIdentifier(rawValue: 43))
  late.finish()
  workers.leave()
}
workers.wait()
drain { lateCompletions == 1 && UIApplication.shared.ended == [42, 43] }

var immediateCompletions = 0
private let immediate = NotificationActionCompletionGate {
  precondition(Thread.isMainThread)
  immediateCompletions += 1
}
immediate.finish()
immediate.finish()
precondition(immediateCompletions == 1)
precondition(UIApplication.shared.ended == [42, 43])
print("PASS: background completion, 32-way race, late identifier, main-thread completion")
`;
    const swiftPath = path.join(directory, 'main.swift');
    const executable = path.join(directory, 'completion-test');
    fs.writeFileSync(swiftPath, harness);
    execFileSync('xcrun', ['swiftc', '-swift-version', '5', swiftPath, '-o', executable], { timeout: 60000 });
    const output = execFileSync(executable, [], { encoding: 'utf8', timeout: 10000 });
    assert.match(output, /PASS: background completion/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
