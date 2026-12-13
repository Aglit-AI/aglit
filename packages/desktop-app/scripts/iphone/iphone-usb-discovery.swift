import CoreMediaIO
import Foundation

// Let the bridge own USB display discovery across viewer lifetimes. Releasing
// the last discovery client reconfigures USB and breaks the XCTest tunnel.
// No capture session, video output, or phone input is created here.
var address = CMIOObjectPropertyAddress(
    mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyAllowScreenCaptureDevices),
    mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
    mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain)
)
var enabled: UInt32 = 1
let status = CMIOObjectSetPropertyData(
    CMIOObjectID(kCMIOObjectSystemObject), &address, 0, nil,
    UInt32(MemoryLayout<UInt32>.size), &enabled
)
guard status == noErr else { exit(1) }

// The bridge owns the only writer. Exit even if it is killed unexpectedly.
DispatchQueue.global().async {
    _ = FileHandle.standardInput.readDataToEndOfFile()
    exit(0)
}
RunLoop.main.run()
