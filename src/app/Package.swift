// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "ClaudeLedger",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "ClaudeLedger", swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(
            name: "ClaudeLedgerTests",
            dependencies: ["ClaudeLedger"],
            exclude: ["popover.json"],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
