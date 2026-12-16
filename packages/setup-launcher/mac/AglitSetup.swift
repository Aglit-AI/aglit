// Aglit Setup for macOS. It is not an installer: it opens Terminal and runs the
// same install command aglit.ai shows (packages/web-app/src/installerCommands.json).
// The command is baked into the signed Info.plist at build time.
//
// It opens a .command file with Terminal through Launch Services, so macOS asks
// for no Automation ("control Terminal") permission. Terminal runs it as the
// signed-in user, never elevated.
import AppKit

final class SetupDelegate: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.activate(ignoringOtherApps: true)
    guard let command = Bundle.main.object(forInfoDictionaryKey: "AglitInstallerCommand") as? String,
          command.hasPrefix("curl -fsSL https://"), !command.contains("\n") else {
      fail("This copy of Aglit Setup is damaged. Download it again from aglit.ai.")
      return
    }
    let intro = NSAlert()
    intro.messageText = "Set up Aglit"
    intro.informativeText = "Terminal will open and install Aglit. Follow the steps there to sign in.\n\n" +
      "It runs the same command shown on aglit.ai:\n" + command
    intro.addButton(withTitle: "Continue")
    intro.addButton(withTitle: "Cancel")
    guard intro.runModal() == .alertFirstButtonReturn else {
      NSApp.terminate(nil)
      return
    }
    do {
      let script = try writeScript(command)
      guard let terminal = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Terminal") else {
        fail("Terminal is missing from this Mac. Open a terminal app and run:\n" + command)
        return
      }
      let configuration = NSWorkspace.OpenConfiguration()
      configuration.activates = true
      NSWorkspace.shared.open([script], withApplicationAt: terminal, configuration: configuration) { _, error in
        DispatchQueue.main.async {
          if let error {
            NSLog("Aglit Setup could not open Terminal: %@", error.localizedDescription)
            self.fail("Aglit Setup could not open Terminal. Open Terminal and run:\n" + command)
          } else {
            NSApp.terminate(nil)
          }
        }
      }
    } catch {
      NSLog("Aglit Setup could not prepare the setup script: %@", error.localizedDescription)
      fail("Aglit Setup could not prepare setup. Open Terminal and run:\n" + command)
    }
  }

  private func writeScript(_ command: String) throws -> URL {
    let files = FileManager.default
    let directory = files.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("ai.aglit.setup", isDirectory: true)
    try files.createDirectory(at: directory, withIntermediateDirectories: true,
                              attributes: [.posixPermissions: 0o700])
    let script = directory.appendingPathComponent("Aglit Setup.command")
    if files.fileExists(atPath: script.path) { try files.removeItem(at: script) }
    // The script removes itself first, then hands over to the regular installer.
    let body = "#!/bin/sh\nrm -f \"$0\"\nclear\nprintf '%s\\n\\n' 'Setting up Aglit. Follow the steps below.'\n" +
      command + "\n"
    guard files.createFile(atPath: script.path, contents: Data(body.utf8),
                           attributes: [.posixPermissions: 0o700]) else {
      throw CocoaError(.fileWriteUnknown)
    }
    return script
  }

  private func fail(_ message: String) {
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = "Aglit Setup"
    alert.informativeText = message
    alert.addButton(withTitle: "OK")
    alert.runModal()
    NSApp.terminate(nil)
  }
}

let app = NSApplication.shared
let delegate = SetupDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
