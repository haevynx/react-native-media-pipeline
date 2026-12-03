// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MediaPipelineCore",
    platforms: [
        .iOS(.v15),
        .macOS(.v12),
    ],
    products: [
        .library(
            name: "MediaPipelineCore",
            targets: ["MediaPipelineCore"]
        ),
    ],
    targets: [
        .target(
            name: "MediaPipelineCore",
            path: ".",
            exclude: [
                "MediaPipelineModule.swift",
                "MediaPipelineModule.mm",
                "Tests",
            ],
            sources: [
                "SQLiteStore.swift",
                "FileStager.swift",
                "MediaPipelineBackgroundHandler.swift",
                "HttpTransferEngine.swift",
            ],
            linkerSettings: [
                .linkedLibrary("sqlite3"),
            ]
        ),
        .testTarget(
            name: "MediaPipelineCoreTests",
            dependencies: ["MediaPipelineCore"],
            path: "Tests"
        ),
    ]
)
