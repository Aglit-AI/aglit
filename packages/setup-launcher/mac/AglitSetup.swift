// Aglit Setup for macOS. No UI of its own: it opens Terminal and runs the same
// install command aglit.ai shows (packages/web-app/src/installerCommands.json),
// then quits. The command is baked into the signed Info.plist at build time.
//
// It opens a .command file with Terminal through Launch Services (/usr/bin/open), so macOS asks
// for no Automation ("control Terminal") permission. Terminal runs it as the
// signed-in user, never elevated. LSUIElement keeps it out of the Dock.
import Foundation

func openInstaller() -> Bool {
  guard let command = Bundle.main.object(forInfoDictionaryKey: "AglitInstallerCommand") as? String,
        command.hasPrefix("curl -fsSL https://"), !command.contains("\n") else {
    NSLog("Aglit Setup: install command missing from Info.plist")
    return false
  }
  let files = FileManager.default
  let directory = files.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("ai.aglit.setup", isDirectory: true)
  let script = directory.appendingPathComponent("Aglit Setup.command")
  do {
    try files.createDirectory(at: directory, withIntermediateDirectories: true,
                              attributes: [.posixPermissions: 0o700])
    if files.fileExists(atPath: script.path) { try files.removeItem(at: script) }
  } catch {
    NSLog("Aglit Setup: could not prepare %@: %@", directory.path, error.localizedDescription)
    return false
  }
  // The script removes itself first, then hands over to the regular installer. Terminal ends the
  // session with the script, so finish in the user's own login shell: the installer tells people
  // to resume "in this window", and that shell also has the new aglit command on its PATH.
  let body = "#!/bin/sh\nrm -f \"$0\"\nclear\n" + command + "\nexec \"${SHELL:-/bin/zsh}\" -l\n"
  guard files.createFile(atPath: script.path, contents: Data(body.utf8),
                         attributes: [.posixPermissions: 0o700]) else {
    NSLog("Aglit Setup: could not write %@", script.path)
    return false
  }
  // /usr/bin/open goes through Launch Services like a double-click, so no Automation prompt.
  let open = Process()
  open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
  open.arguments = ["-a", "Terminal", script.path]
  do {
    try open.run()
    open.waitUntilExit()
  } catch {
    NSLog("Aglit Setup: could not open Terminal: %@", error.localizedDescription)
    return false
  }
  if open.terminationStatus != 0 { NSLog("Aglit Setup: open -a Terminal exited %d", open.terminationStatus) }
  return open.terminationStatus == 0
}

exit(openInstaller() ? 0 : 1)
