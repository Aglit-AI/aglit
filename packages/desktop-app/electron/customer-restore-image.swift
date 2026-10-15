import Foundation
import Virtualization

// User-requested VM storage: Foundation includes capacity macOS can reclaim.
// No cleanup is performed here; write errors remain authoritative.
if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--important-capacity" {
    guard CommandLine.arguments[2].hasPrefix("/") else { exit(1) }
    do {
        let url = URL(fileURLWithPath: CommandLine.arguments[2])
        let values = try url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        guard let bytes = values.volumeAvailableCapacityForImportantUsage,
              bytes >= 0 && bytes <= 9_007_199_254_740_991 else { exit(1) }
        print(bytes)
        exit(0)
    } catch { exit(1) }
}

func accept(_ result: Result<VZMacOSRestoreImage, Error>, catalog: Bool) {
    switch result {
    case .success(let image):
        guard image.mostFeaturefulSupportedConfiguration != nil else {
            fputs("No supported Apple restore image\n", stderr); exit(1)
        }
        if catalog {
            guard image.url.scheme == "https", let host = image.url.host,
                  host == "updates.cdn-apple.com" || host == "updates-http.cdn-apple.com" else {
                fputs("Unsupported Apple restore catalog URL\n", stderr); exit(1)
            }
            print(image.url.absoluteString)
        } else { print("supported-apple-restore") }
        exit(0)
    case .failure:
        fputs("Apple restore image unavailable or invalid\n", stderr); exit(1)
    }
}
// Both URL discovery and compatibility inspection run in native Virtualization.framework.
if CommandLine.arguments.count == 1 {
    VZMacOSRestoreImage.fetchLatestSupported { accept($0, catalog: true) }
} else if CommandLine.arguments.count == 2 && CommandLine.arguments[1].hasPrefix("/") {
    VZMacOSRestoreImage.load(from: URL(fileURLWithPath: CommandLine.arguments[1])) { accept($0, catalog: false) }
} else { exit(1) }
RunLoop.main.run()
