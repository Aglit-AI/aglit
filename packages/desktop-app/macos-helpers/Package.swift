// swift-tools-version:5.7

import PackageDescription

let package = Package(
  name: "AglitMacHelpers",
  platforms: [
    .macOS(.v12)
  ],
  products: [
    .executable(name: "running-applications", targets: ["RunningApplications"])
  ],
  targets: [
    .executableTarget(
      name: "RunningApplications",
      path: "Sources/RunningApplications"
    )
  ]
)
