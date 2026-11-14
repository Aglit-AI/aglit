// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ScreenCaptureHelper",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(
            name: "screen-capture-helper",
            targets: ["ScreenCaptureHelper"]
        )
    ],
    dependencies: [
        // Materialized only from the archive/hash pinned by screen-control-upstream.cjs.
        .package(path: ".build/open-computer-use")
    ],
    targets: [
        .executableTarget(
            name: "ScreenCaptureHelper",
            dependencies: [.product(name: "OpenComputerUseKit", package: "open-computer-use")],
            path: "Sources",
            swiftSettings: [.unsafeFlags(["-parse-as-library"])]
        )
    ]
)
