// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "VirtualDisplayHelper",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(
            name: "virtual-display-helper",
            targets: ["VirtualDisplayHelper"]
        )
    ],
    targets: [
        .executableTarget(
            name: "VirtualDisplayHelper",
            path: "Sources"
        )
    ]
)
