// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "ClaudeLedgerSpike",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "ClaudeLedgerSpike", swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(
            name: "ClaudeLedgerSpikeTests",
            dependencies: ["ClaudeLedgerSpike"],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
