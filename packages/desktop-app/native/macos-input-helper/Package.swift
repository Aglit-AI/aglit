// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MacosInputHelper",
    platforms: [
        .macOS(.v12)
    ],
    products: [
        .executable(
            name: "macos-input-helper",
            targets: ["MacosInputHelper"]
        )
    ],
    targets: [
        .executableTarget(
            name: "MacosInputHelper",
            path: "Sources"
        )
    ]
)
