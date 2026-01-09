// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "aglit-sdk-extension",
  platforms: [.macOS(.v13)],
  products: [
    .executable(name: "aglit-sdk-extension", targets: ["SdkXpcBroker"]),
  ],
  targets: [
    .executableTarget(
      name: "SdkXpcBroker",
      dependencies: []
    ),
  ]
)
