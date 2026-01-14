// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "kokoro-tts-helper",
    platforms: [
        .macOS(.v15)
    ],
    dependencies: [
        .package(url: "https://github.com/mlalma/kokoro-ios.git", branch: "main")
    ],
    targets: [
        .executableTarget(
            name: "kokoro-tts-helper",
            dependencies: [
                .product(name: "KokoroSwift", package: "kokoro-ios")
            ],
            path: "Sources/kokoro-tts-helper"
        )
    ]
)
