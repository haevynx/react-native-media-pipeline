import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

public struct ImageProcessorNativeError: Error, LocalizedError, Equatable {
    public let code: String
    public let message: String

    public init(code: String, message: String) {
        self.code = code
        self.message = message
    }

    public var errorDescription: String? { message }

    public static func invalidSource(_ message: String) -> Self {
        Self(code: "INVALID_SOURCE", message: message)
    }

    public static func fileNotFound(_ message: String) -> Self {
        Self(code: "FILE_NOT_FOUND", message: message)
    }

    public static func unsupportedMediaType(_ message: String) -> Self {
        Self(code: "UNSUPPORTED_MEDIA_TYPE", message: message)
    }

    public static func processingFailed(_ message: String) -> Self {
        Self(code: "PROCESSING_FAILED", message: message)
    }

    public static func cancelled(_ message: String = "Image processing cancelled") -> Self {
        Self(code: "CANCELLED", message: message)
    }
}

public struct NativeProcessImageRequest: Equatable {
    public let pipelineId: String
    public let jobId: String
    public let inputUri: String
    public let outputFileName: String
    public let format: String
    public let quality: Double
    public let exifPolicy: String
    public let maxWidth: Int?
    public let maxHeight: Int?
    public let maxInputBytes: Int64?
    public let allowedMimeTypes: [String]?

    public init(
        pipelineId: String,
        jobId: String,
        inputUri: String,
        outputFileName: String,
        format: String,
        quality: Double,
        exifPolicy: String,
        maxWidth: Int?,
        maxHeight: Int?,
        maxInputBytes: Int64?,
        allowedMimeTypes: [String]?
    ) {
        self.pipelineId = pipelineId
        self.jobId = jobId
        self.inputUri = inputUri
        self.outputFileName = outputFileName
        self.format = format
        self.quality = quality
        self.exifPolicy = exifPolicy
        self.maxWidth = maxWidth
        self.maxHeight = maxHeight
        self.maxInputBytes = maxInputBytes
        self.allowedMimeTypes = allowedMimeTypes
    }
}

public struct NativeProcessImageResult: Equatable {
    public let workingUri: String
    public let mimeType: String
    public let fileName: String
    public let sizeBytes: Int64
    public let width: Int
    public let height: Int
    public let metadataModified: Bool
}

public struct NativeImageMetadataResult: Equatable {
    public let mimeType: String
    public let width: Int
    public let height: Int
    public let sizeBytes: Int64
    public let orientation: Int?
    public let hasExif: Bool
}

public final class ImageProcessorEngine {
    private static let heifBrands: Set<String> = [
        "heic", "heix", "hevc", "hevx", "mif1", "msf1", "heim", "heis",
    ]

    private let baseDirectory: URL
    private let fileManager: FileManager
    private let lock = NSLock()
    private var cancelledKeys = Set<String>()

    public init(baseDirectory: URL? = nil, fileManager: FileManager = .default) {
        if let baseDirectory {
            self.baseDirectory = baseDirectory
        } else {
            let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? fileManager.temporaryDirectory
            self.baseDirectory = appSupport.appendingPathComponent("MediaPipelineProcessed", isDirectory: true)
        }
        self.fileManager = fileManager
    }

    public func cancelProcessing(pipelineId: String, jobId: String) {
        let key = "\(pipelineId)::\(jobId)"
        lock.lock()
        cancelledKeys.insert(key)
        lock.unlock()
    }

    private func isCancelled(pipelineId: String, jobId: String) -> Bool {
        let key = "\(pipelineId)::\(jobId)"
        lock.lock()
        let result = cancelledKeys.contains(key)
        lock.unlock()
        return result
    }

    private func clearCancellation(pipelineId: String, jobId: String) {
        let key = "\(pipelineId)::\(jobId)"
        lock.lock()
        cancelledKeys.remove(key)
        lock.unlock()
    }

    public static func detectMimeFromMagicBytes(_ data: Data) -> String? {
        let bytes = [UInt8](data.prefix(12))
        guard bytes.count >= 4 else { return nil }

        if bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
            return "image/jpeg"
        }
        if bytes.count >= 8 &&
            bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 &&
            bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A {
            return "image/png"
        }
        if bytes.count >= 12 &&
            bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46 &&
            bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50 {
            return "image/webp"
        }
        if bytes.count >= 12 &&
            bytes[4] == 0x66 && bytes[5] == 0x74 && bytes[6] == 0x79 && bytes[7] == 0x70 {
            let brand = String(bytes: bytes[8..<12], encoding: .ascii)?.lowercased() ?? ""
            if heifBrands.contains(brand) {
                return "image/heic"
            }
        }
        return nil
    }

    public func getImageMetadata(inputUri: String) throws -> NativeImageMetadataResult {
        let sourceURL = try validateSourceUri(inputUri)
        let sizeBytes = try readFileSize(at: sourceURL)
        let detectedMime = try sniffMime(at: sourceURL)

        guard let imageSource = CGImageSourceCreateWithURL(sourceURL as CFURL, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(imageSource, 0, nil) as? [CFString: Any]
        else {
            throw ImageProcessorNativeError.processingFailed("Failed to read image properties")
        }

        let width = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        let height = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        let orientation = (props[kCGImagePropertyOrientation] as? NSNumber)?.intValue
        let hasExif = props[kCGImagePropertyExifDictionary] != nil || props[kCGImagePropertyGPSDictionary] != nil

        return NativeImageMetadataResult(
            mimeType: detectedMime,
            width: width,
            height: height,
            sizeBytes: sizeBytes,
            orientation: orientation,
            hasExif: hasExif
        )
    }

    public func processImage(_ request: NativeProcessImageRequest) throws -> NativeProcessImageResult {
        defer { clearCancellation(pipelineId: request.pipelineId, jobId: request.jobId) }

        try validatePathSegment(request.pipelineId, label: "pipelineId")
        try validatePathSegment(request.jobId, label: "jobId")
        try validatePathSegment(request.outputFileName, label: "outputFileName")

        if isCancelled(pipelineId: request.pipelineId, jobId: request.jobId) {
            throw ImageProcessorNativeError.cancelled()
        }

        let sourceURL = try validateSourceUri(request.inputUri)
        let inputSize = try readFileSize(at: sourceURL)
        if let maxBytes = request.maxInputBytes, inputSize > maxBytes {
            throw ImageProcessorNativeError.processingFailed(
                "Input image size (\(inputSize) bytes) exceeds maxInputBytes (\(maxBytes) bytes)"
            )
        }

        let detectedMime = try sniffMime(at: sourceURL)
        if let allowed = request.allowedMimeTypes, !allowed.isEmpty {
            let lowerAllowed = Set(allowed.map { $0.lowercased() })
            if !lowerAllowed.contains(detectedMime.lowercased()) {
                throw ImageProcessorNativeError.unsupportedMediaType(
                    "Detected image MIME type '\(detectedMime)' is not in allowedMimeTypes"
                )
            }
        }

        guard let imageSource = CGImageSourceCreateWithURL(sourceURL as CFURL, nil) else {
            throw ImageProcessorNativeError.processingFailed("Failed to open image source")
        }
        let sourceProps = (CGImageSourceCopyPropertiesAtIndex(imageSource, 0, nil) as? [CFString: Any]) ?? [:]
        let rawWidth = (sourceProps[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        let rawHeight = (sourceProps[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        let orientation = (sourceProps[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        let swapsAxes = orientation == 5 || orientation == 6 || orientation == 7 || orientation == 8
        let displayWidth = swapsAxes ? rawHeight : rawWidth
        let displayHeight = swapsAxes ? rawWidth : rawHeight

        guard displayWidth > 0 && displayHeight > 0 else {
            throw ImageProcessorNativeError.processingFailed("Image has invalid dimensions")
        }

        // Compute target max pixel dimension respecting aspect ratio without upscaling
        var scale = 1.0
        if let maxW = request.maxWidth, maxW > 0, displayWidth > maxW {
            scale = min(scale, Double(maxW) / Double(displayWidth))
        }
        if let maxH = request.maxHeight, maxH > 0, displayHeight > maxH {
            scale = min(scale, Double(maxH) / Double(displayHeight))
        }
        let maxPixelDimension = max(1, Int(round(Double(max(displayWidth, displayHeight)) * scale)))

        if isCancelled(pipelineId: request.pipelineId, jobId: request.jobId) {
            throw ImageProcessorNativeError.cancelled()
        }

        // Downsample directly via ImageIO without decoding full raw bitmap into memory;
        // always apply orientation transform for 'strip' so upright pixels are preserved when EXIF is removed.
        let applyTransform = request.exifPolicy != "keep_all"
        let thumbnailOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: applyTransform,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelDimension,
        ]
        guard let outputImage = CGImageSourceCreateThumbnailAtIndex(
            imageSource,
            0,
            thumbnailOptions as CFDictionary
        ) else {
            throw ImageProcessorNativeError.processingFailed("Failed to decode or downsample image")
        }

        if isCancelled(pipelineId: request.pipelineId, jobId: request.jobId) {
            throw ImageProcessorNativeError.cancelled()
        }

        let (utType, outputMime) = resolveOutputType(requestedFormat: request.format, detectedMime: detectedMime)

        let pipelineDir = baseDirectory.appendingPathComponent(request.pipelineId, isDirectory: true)
        try fileManager.createDirectory(at: pipelineDir, withIntermediateDirectories: true)
        let outputURL = pipelineDir.appendingPathComponent(request.outputFileName, isDirectory: false)
        let tempURL = pipelineDir.appendingPathComponent(".\(UUID().uuidString).tmp", isDirectory: false)

        do {
            guard let dest = CGImageDestinationCreateWithURL(tempURL as CFURL, utType as CFString, 1, nil) else {
                throw ImageProcessorNativeError.processingFailed("Failed to create image destination for \(outputMime)")
            }

            var destProps: [CFString: Any] = [
                kCGImageDestinationLossyCompressionQuality: min(max(request.quality, 0.01), 1.0),
            ]
            let metadataModified: Bool
            switch request.exifPolicy {
            case "keep_all":
                for (key, value) in sourceProps {
                    destProps[key] = value
                }
                metadataModified = false
            case "keep_orientation":
                destProps[kCGImagePropertyOrientation] = 1
                metadataModified = true
            default:
                // 'strip' — omit EXIF/GPS/TIFF/IPTC dictionaries completely
                metadataModified = true
            }

            CGImageDestinationAddImage(dest, outputImage, destProps as CFDictionary)
            guard CGImageDestinationFinalize(dest) else {
                throw ImageProcessorNativeError.processingFailed("Failed to encode output image")
            }

            if isCancelled(pipelineId: request.pipelineId, jobId: request.jobId) {
                throw ImageProcessorNativeError.cancelled()
            }

            if fileManager.fileExists(atPath: outputURL.path) {
                try fileManager.removeItem(at: outputURL)
            }
            try fileManager.moveItem(at: tempURL, to: outputURL)

            let outSize = try readFileSize(at: outputURL)
            return NativeProcessImageResult(
                workingUri: outputURL.absoluteString,
                mimeType: outputMime,
                fileName: request.outputFileName,
                sizeBytes: outSize,
                width: outputImage.width,
                height: outputImage.height,
                metadataModified: metadataModified
            )
        } catch {
            try? fileManager.removeItem(at: tempURL)
            if isCancelled(pipelineId: request.pipelineId, jobId: request.jobId) {
                try? fileManager.removeItem(at: outputURL)
            }
            throw error
        }
    }

    private func resolveOutputType(requestedFormat: String, detectedMime: String) -> (String, String) {
        let target: String
        if requestedFormat == "original" {
            switch detectedMime {
            case "image/png": target = "png"
            case "image/heic": target = "heic"
            default: target = "jpeg"
            }
        } else {
            target = requestedFormat.lowercased()
        }

        switch target {
        case "png":
            return (UTType.png.identifier, "image/png")
        case "heic":
            return (UTType.heic.identifier, "image/heic")
        default:
            // iOS CGImageDestination does not natively encode WebP; fall back cleanly to JPEG when 'webp' is requested
            return (UTType.jpeg.identifier, "image/jpeg")
        }
    }

    private func sniffMime(at url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let header = (try handle.read(upToCount: 16)) ?? Data()
        guard let mime = Self.detectMimeFromMagicBytes(header) else {
            throw ImageProcessorNativeError.unsupportedMediaType("File magic bytes do not match a supported image format")
        }
        return mime
    }

    private func readFileSize(at url: URL) throws -> Int64 {
        let attrs = try fileManager.attributesOfItem(atPath: url.path)
        return (attrs[.size] as? NSNumber)?.int64Value ?? 0
    }

    private func validateSourceUri(_ rawUri: String) throws -> URL {
        let trimmed = rawUri.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw ImageProcessorNativeError.invalidSource("inputUri must not be empty")
        }
        let lower = trimmed.lowercased()
        if lower.hasPrefix("ph://") {
            throw ImageProcessorNativeError.invalidSource("PhotoKit ph:// URIs are not supported")
        }
        if trimmed.contains("\0") || lower.contains("%00") {
            throw ImageProcessorNativeError.invalidSource("inputUri contains invalid NUL bytes")
        }
        let decoded = trimmed.removingPercentEncoding ?? trimmed
        if containsTraversal(trimmed) || containsTraversal(decoded) {
            throw ImageProcessorNativeError.invalidSource("inputUri contains disallowed path traversal")
        }
        let url: URL
        if lower.hasPrefix("file://") {
            guard let parsed = URL(string: trimmed), parsed.isFileURL else {
                throw ImageProcessorNativeError.invalidSource("Malformed file:// URI")
            }
            url = parsed
        } else if trimmed.hasPrefix("/") {
            url = URL(fileURLWithPath: trimmed)
        } else {
            throw ImageProcessorNativeError.invalidSource("Unsupported URI scheme")
        }

        var isDir: ObjCBool = false
        guard fileManager.fileExists(atPath: url.path, isDirectory: &isDir), !isDir.boolValue else {
            throw ImageProcessorNativeError.fileNotFound("Image file not found: \(url.lastPathComponent)")
        }
        return url
    }

    private func validatePathSegment(_ segment: String, label: String) throws {
        guard !segment.isEmpty,
              segment != ".",
              segment != "..",
              !segment.contains("/"),
              !segment.contains("\\"),
              !segment.contains("\0")
        else {
            throw ImageProcessorNativeError.invalidSource("Invalid \(label) path segment")
        }
    }

    private func containsTraversal(_ value: String) -> Bool {
        value.replacingOccurrences(of: "\\", with: "/")
            .split(separator: "/", omittingEmptySubsequences: false)
            .contains("..")
    }
}
