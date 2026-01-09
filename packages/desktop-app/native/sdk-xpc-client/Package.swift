// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "sdk-xpc-client",
  platforms: [.macOS(.v13)],
  products: [
    .executable(name: "sdk-xpc-client", targets: ["SdkXpcClient"]),
  ],
  targets: [
    .executableTarget(
      name: "SdkXpcClient",
      dependencies: []
    ),
  ]
)
