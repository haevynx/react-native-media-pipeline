// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MediaPipelineImageProcessorCore",
    platforms: [
        .iOS(.v15),
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "MediaPipelineImageProcessorCore",
            targets: ["MediaPipelineImageProcessorCore"]
        ),
    ],
    targets: [
        .target(
            name: "MediaPipelineImageProcessorCore",
            path: ".",
            exclude: [
                "MediaPipelineImageProcessorModule.swift",
                "MediaPipelineImageProcessorModule.mm",
                "Tests",
                "Package.swift",
            ],
            sources: [
                "ImageProcessorEngine.swift",
            ]
        ),
        .testTarget(
            name: "MediaPipelineImageProcessorCoreTests",
            dependencies: ["MediaPipelineImageProcessorCore"],
            path: "Tests",
            sources: [
                "ImageProcessorEngineTests.swift",
            ]
        ),
    ]
)
