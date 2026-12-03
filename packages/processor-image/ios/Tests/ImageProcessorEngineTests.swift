import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import MediaPipelineImageProcessorCore

final class ImageProcessorEngineTests: XCTestCase {
    private var tempDir: URL!
    private var outputBaseDir: URL!
    private var engine: ImageProcessorEngine!

    override func setUpWithError() throws {
        try super.setUpWithError()
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("ImageProcessorEngineTests-\(UUID().uuidString)", isDirectory: true)
        outputBaseDir = tempDir.appendingPathComponent("processed", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        engine = ImageProcessorEngine(baseDirectory: outputBaseDir)
    }

    override func tearDownWithError() throws {
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        try super.tearDownWithError()
    }

    /// Creates a synthetic JPEG with optional EXIF GPS + Orientation tags.
    private func createSyntheticJPEG(
        name: String,
        width: Int,
        height: Int,
        orientation: Int? = nil,
        includeGPS: Bool = false
    ) throws -> URL {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            XCTFail("Failed to create CGContext")
            throw NSError(domain: "Test", code: 1)
        }
        ctx.setFillColor(CGColor(red: 0.2, green: 0.6, blue: 0.9, alpha: 1.0))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let cgImage = ctx.makeImage() else {
            XCTFail("Failed to make CGImage")
            throw NSError(domain: "Test", code: 2)
        }

        let url = tempDir.appendingPathComponent(name)
        guard let dest = CGImageDestinationCreateWithURL(
            url as CFURL,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            XCTFail("Failed to create CGImageDestination")
            throw NSError(domain: "Test", code: 3)
        }

        var props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.9,
        ]
        if let orientation {
            props[kCGImagePropertyOrientation] = orientation
        }
        if includeGPS {
            props[kCGImagePropertyGPSDictionary] = [
                kCGImagePropertyGPSLatitude: 10.762622,
                kCGImagePropertyGPSLatitudeRef: "N",
                kCGImagePropertyGPSLongitude: 106.660172,
                kCGImagePropertyGPSLongitudeRef: "E",
            ]
        }
        CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        return url
    }

    func testRejectsSpoofedNonImageFileWithUnsupportedMediaType() throws {
        let spoofed = tempDir.appendingPathComponent("fake.jpg")
        try Data("This is plain text pretending to be a JPEG".utf8).write(to: spoofed)

        XCTAssertThrowsError(
            try engine.processImage(
                NativeProcessImageRequest(
                    pipelineId: "default",
                    jobId: "job-spoof",
                    inputUri: spoofed.absoluteString,
                    outputFileName: "job-spoof-processed.jpg",
                    format: "jpeg",
                    quality: 0.82,
                    exifPolicy: "strip",
                    maxWidth: 1920,
                    maxHeight: 1920,
                    maxInputBytes: nil,
                    allowedMimeTypes: ["image/jpeg", "image/png"]
                )
            )
        ) { error in
            let procErr = error as? ImageProcessorNativeError
            XCTAssertEqual(procErr?.code, "UNSUPPORTED_MEDIA_TYPE")
        }
    }

    func testResizesLargeImageRespectingAspectRatioAndDoesNotMutateSource() throws {
        let source = try createSyntheticJPEG(name: "large.jpg", width: 800, height: 400)
        let originalData = try Data(contentsOf: source)

        let result = try engine.processImage(
            NativeProcessImageRequest(
                pipelineId: "default",
                jobId: "job-resize",
                inputUri: source.absoluteString,
                outputFileName: "job-resize-processed.jpg",
                format: "jpeg",
                quality: 0.8,
                exifPolicy: "strip",
                maxWidth: 200,
                maxHeight: 200,
                maxInputBytes: nil,
                allowedMimeTypes: ["image/jpeg"]
            )
        )

        XCTAssertEqual(result.width, 200)
        XCTAssertEqual(result.height, 100)
        XCTAssertEqual(result.mimeType, "image/jpeg")
        XCTAssertEqual(result.fileName, "job-resize-processed.jpg")
        XCTAssertGreaterThan(result.sizeBytes, 0)
        XCTAssertTrue(result.metadataModified)

        // Source file must remain completely untouched
        XCTAssertEqual(try Data(contentsOf: source), originalData)
    }

    func testExifPolicyStripRemovesGpsAndAppliesOrientation() throws {
        // Width 300 x Height 150 with Orientation 6 (90° CW) -> upright should be 150 x 300
        let source = try createSyntheticJPEG(
            name: "rotated-gps.jpg",
            width: 300,
            height: 150,
            orientation: 6,
            includeGPS: true
        )

        let result = try engine.processImage(
            NativeProcessImageRequest(
                pipelineId: "default",
                jobId: "job-exif",
                inputUri: source.absoluteString,
                outputFileName: "job-exif-processed.jpg",
                format: "jpeg",
                quality: 0.85,
                exifPolicy: "strip",
                maxWidth: 1000,
                maxHeight: 1000,
                maxInputBytes: nil,
                allowedMimeTypes: ["image/jpeg"]
            )
        )

        // Pixels rotated upright: width=150, height=300
        XCTAssertEqual(result.width, 150)
        XCTAssertEqual(result.height, 300)
        XCTAssertTrue(result.metadataModified)

        let outURL = try XCTUnwrap(URL(string: result.workingUri))
        let outSource = try XCTUnwrap(CGImageSourceCreateWithURL(outURL as CFURL, nil))
        let outProps = CGImageSourceCopyPropertiesAtIndex(outSource, 0, nil) as? [CFString: Any]
        XCTAssertNil(outProps?[kCGImagePropertyGPSDictionary], "GPS metadata must be stripped")
    }

    func testRejectsExceedingMaxInputBytesAndCleansUpTempFileOnFailure() throws {
        let source = try createSyntheticJPEG(name: "oversize.jpg", width: 400, height: 400)
        let size = try Data(contentsOf: source).count

        XCTAssertThrowsError(
            try engine.processImage(
                NativeProcessImageRequest(
                    pipelineId: "default",
                    jobId: "job-big",
                    inputUri: source.absoluteString,
                    outputFileName: "job-big-processed.jpg",
                    format: "jpeg",
                    quality: 0.8,
                    exifPolicy: "strip",
                    maxWidth: nil,
                    maxHeight: nil,
                    maxInputBytes: Int64(max(1, size - 10)),
                    allowedMimeTypes: ["image/jpeg"]
                )
            )
        ) { error in
            let procErr = error as? ImageProcessorNativeError
            XCTAssertEqual(procErr?.code, "PROCESSING_FAILED")
        }

        let expectedOut = outputBaseDir
            .appendingPathComponent("default", isDirectory: true)
            .appendingPathComponent("job-big-processed.jpg")
        XCTAssertFalse(FileManager.default.fileExists(atPath: expectedOut.path))
    }

    func testCancelProcessingAbortsAndLeavesNoOrphanedFile() throws {
        let source = try createSyntheticJPEG(name: "cancel.jpg", width: 400, height: 400)
        engine.cancelProcessing(pipelineId: "default", jobId: "job-cancel")

        XCTAssertThrowsError(
            try engine.processImage(
                NativeProcessImageRequest(
                    pipelineId: "default",
                    jobId: "job-cancel",
                    inputUri: source.absoluteString,
                    outputFileName: "job-cancel-processed.jpg",
                    format: "jpeg",
                    quality: 0.8,
                    exifPolicy: "strip",
                    maxWidth: 200,
                    maxHeight: 200,
                    maxInputBytes: nil,
                    allowedMimeTypes: ["image/jpeg"]
                )
            )
        ) { error in
            let procErr = error as? ImageProcessorNativeError
            XCTAssertEqual(procErr?.code, "CANCELLED")
        }

        let expectedOut = outputBaseDir
            .appendingPathComponent("default", isDirectory: true)
            .appendingPathComponent("job-cancel-processed.jpg")
        XCTAssertFalse(FileManager.default.fileExists(atPath: expectedOut.path))
    }
}
