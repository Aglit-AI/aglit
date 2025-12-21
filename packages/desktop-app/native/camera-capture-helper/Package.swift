// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CameraCaptureHelper",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(
            name: "camera-capture-helper",
            targets: ["CameraCaptureHelper"]
        )
    ],
    targets: [
        .executableTarget(
            name: "CameraCaptureHelper",
            path: "Sources"
        )
    ]
)
