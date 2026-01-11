import CoreBluetooth
import Foundation

final class BluetoothPermissionPrompt: NSObject, CBCentralManagerDelegate {
    private var manager: CBCentralManager?
    private var hasStartedScan = false

    func start() {
        manager = CBCentralManager(delegate: self, queue: .main, options: [
            CBCentralManagerOptionShowPowerAlertKey: true
        ])
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard !hasStartedScan else { return }
        if central.state == .poweredOn {
            hasStartedScan = true
            central.scanForPeripherals(withServices: nil, options: [
                CBCentralManagerScanOptionAllowDuplicatesKey: false
            ])
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                central.stopScan()
            }
        }
    }
}

struct HelperConfig {
    let hassPath: String
    let configDir: String
    let hassArgs: [String]
    let promptOnly: Bool
}

func parseArgs() -> HelperConfig? {
    var hassPath: String?
    var configDir: String?
    var hassArgs: [String] = []
    var promptOnly = false

    var index = 1
    let args = CommandLine.arguments
    while index < args.count {
        let arg = args[index]
        switch arg {
        case "--hass":
            if index + 1 < args.count {
                hassPath = args[index + 1]
                index += 2
            } else {
                index += 1
            }
        case "--config":
            if index + 1 < args.count {
                configDir = args[index + 1]
                index += 2
            } else {
                index += 1
            }
        case "--":
            if index + 1 < args.count {
                hassArgs = Array(args[(index + 1)...])
            }
            index = args.count
        case "--prompt-only":
            promptOnly = true
            index += 1
        default:
            hassArgs.append(arg)
            index += 1
        }
    }

    guard promptOnly || (hassPath != nil && configDir != nil) else {
        return nil
    }

    let resolvedHass = hassPath ?? ""
    let resolvedConfig = configDir ?? ""
    let resolvedArgs = hassArgs.isEmpty && !resolvedConfig.isEmpty
        ? ["-c", resolvedConfig]
        : hassArgs
    return HelperConfig(hassPath: resolvedHass, configDir: resolvedConfig, hassArgs: resolvedArgs, promptOnly: promptOnly)
}

func main() {
    guard let config = parseArgs() else {
        FileHandle.standardError.write(Data("Usage: aglit-ai-home-assistant --hass <path> --config <dir> [-- <args>] [--prompt-only]\n".utf8))
        exit(2)
    }

    FileHandle.standardError.write(Data("[HomeAssistantHelper] Starting with CoreBluetooth prompt.\n".utf8))
    let blePrompt = BluetoothPermissionPrompt()
    blePrompt.start()

    if config.promptOnly {
        RunLoop.current.run(until: Date().addingTimeInterval(10))
        exit(0)
    }

    let child = Process()
    child.executableURL = URL(fileURLWithPath: config.hassPath)
    child.arguments = config.hassArgs
    child.environment = ProcessInfo.processInfo.environment

    let stdoutPipe = Pipe()
    let stderrPipe = Pipe()
    child.standardOutput = stdoutPipe
    child.standardError = stderrPipe

    stdoutPipe.fileHandleForReading.readabilityHandler = { handle in
        let data = handle.availableData
        if !data.isEmpty {
            FileHandle.standardOutput.write(data)
        }
    }

    stderrPipe.fileHandleForReading.readabilityHandler = { handle in
        let data = handle.availableData
        if !data.isEmpty {
            FileHandle.standardError.write(data)
        }
    }

    child.terminationHandler = { process in
        stdoutPipe.fileHandleForReading.readabilityHandler = nil
        stderrPipe.fileHandleForReading.readabilityHandler = nil
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        exit(process.terminationStatus)
    }

    do {
        try child.run()
    } catch {
        let message = "Failed to start Home Assistant: \(error)\n"
        FileHandle.standardError.write(Data(message.utf8))
        exit(1)
    }

    RunLoop.current.run()
}

main()
