// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ScreenCaptureHelper",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(
            name: "screen-capture-helper",
            targets: ["ScreenCaptureHelper"]
        )
    ],
    targets: [
        .executableTarget(
            name: "ScreenCaptureHelper",
            path: "Sources",
            swiftSettings: [.unsafeFlags(["-parse-as-library"])]
        ),
        .testTarget(
            name: "InputValidationTests",
            dependencies: ["ScreenCaptureHelper"],
            path: "Tests"
        )
    ]
)
