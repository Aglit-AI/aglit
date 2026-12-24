import Virtualization
let base = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let config = VZVirtualMachineConfiguration()
config.cpuCount = 1
config.memorySize = 512 * 1024 * 1024
let boot = VZLinuxBootLoader(kernelURL: base.appendingPathComponent("kernel"))
boot.initialRamdiskURL = base.appendingPathComponent("current.gz")
boot.commandLine = "console=hvc0 panic=2 quiet"
config.bootLoader = boot
config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
let port = VZVirtioConsoleDeviceSerialPortConfiguration()
port.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: .standardInput, fileHandleForWriting: .standardOutput)
config.serialPorts = [port]
// No NIC, vsock, storage or host file shares.
try config.validate()
let vm = VZVirtualMachine(configuration: config)
vm.start { result in
    if case .failure(let error) = result { print(error); exit(1) }
}
let timer = DispatchSource.makeTimerSource(queue: .main)
timer.schedule(deadline: .now() + 3, repeating: 2)
timer.setEventHandler { if vm.state == .stopped || vm.state == .error { exit(1) } }
timer.resume()
dispatchMain()
