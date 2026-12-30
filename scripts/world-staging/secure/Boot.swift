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
// One fixed raw disk. No NIC, vsock or directory share.
let lock = open("vm.lock", O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
guard lock >= 0, flock(lock, LOCK_EX | LOCK_NB) == 0 else { exit(1) }
let disk = base.appendingPathComponent("journeys.img")
let attrs = try FileManager.default.attributesOfItem(atPath: disk.path)
guard attrs[.type] as? FileAttributeType == .typeRegular,
      attrs[.referenceCount] as? Int == 1, attrs[.size] as? Int == 1073741824,
      attrs[.ownerAccountID] as? Int == Int(getuid()),
      attrs[.posixPermissions] as? Int == 0o600 else { exit(1) }
let attachment = try VZDiskImageStorageDeviceAttachment(url: disk, readOnly: false)
config.storageDevices = [VZVirtioBlockDeviceConfiguration(attachment: attachment)]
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
