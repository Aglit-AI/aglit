// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HomeAssistantHelper",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(
            name: "aglit-ai-home-assistant",
            targets: ["HomeAssistantHelper"]
        )
    ],
    targets: [
        .executableTarget(
            name: "HomeAssistantHelper",
            path: "Sources"
        )
    ]
)
