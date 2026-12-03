import Foundation

public struct MediaPipelineNativeError: Error, LocalizedError, Equatable {
    public let code: String
    public let message: String

    public init(code: String, message: String) {
        self.code = code
        self.message = message
    }

    public var errorDescription: String? {
        return message
    }

    public static func invalidSource(_ message: String) -> MediaPipelineNativeError {
        MediaPipelineNativeError(code: "INVALID_SOURCE", message: message)
    }

    public static func fileNotFound(_ message: String) -> MediaPipelineNativeError {
        MediaPipelineNativeError(code: "FILE_NOT_FOUND", message: message)
    }

    public static func fileAccessDenied(_ message: String) -> MediaPipelineNativeError {
        MediaPipelineNativeError(code: "FILE_ACCESS_DENIED", message: message)
    }

    public static func storageError(_ message: String) -> MediaPipelineNativeError {
        MediaPipelineNativeError(code: "STORAGE_ERROR", message: message)
    }

    public static func unknown(_ message: String) -> MediaPipelineNativeError {
        MediaPipelineNativeError(code: "UNKNOWN", message: message)
    }
}

public struct NativeStagedFileResult: Equatable {
    public let workingUri: String
    public let sizeBytes: Int64

    public init(workingUri: String, sizeBytes: Int64) {
        self.workingUri = workingUri
        self.sizeBytes = sizeBytes
    }
}

public final class FileStager {
    private let baseDirectory: URL
    private let fileManager: FileManager

    public init(baseDirectory: URL? = nil, fileManager: FileManager = .default) {
        if let baseDirectory {
            self.baseDirectory = baseDirectory
        } else {
            let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? fileManager.temporaryDirectory
            self.baseDirectory = appSupport.appendingPathComponent("MediaPipeline", isDirectory: true)
        }
        self.fileManager = fileManager
    }

    /// Validates that a URI is a safe local file URI (no `ph://`, no `..` traversal, no unsupported scheme)
    /// and resolves it to a local `URL`.
    public static func validateLocalFileUri(_ rawUri: String) throws -> URL {
        let trimmed = rawUri.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw MediaPipelineNativeError.invalidSource("Source URI must not be empty")
        }

        let lower = trimmed.lowercased()
        if lower.hasPrefix("ph://") {
            throw MediaPipelineNativeError.invalidSource(
                "PhotoKit ph:// URIs are not supported in v0.1; export to a file:// URI first"
            )
        }

        // Reject NUL bytes
        if trimmed.contains("\0") || lower.contains("%00") {
            throw MediaPipelineNativeError.invalidSource("Source URI contains invalid NUL characters")
        }

        // Check both raw and percent-decoded forms for path traversal segments (`..`)
        let decoded = trimmed.removingPercentEncoding ?? trimmed
        if containsPathTraversal(trimmed) || containsPathTraversal(decoded) {
            throw MediaPipelineNativeError.invalidSource("Source URI contains disallowed path traversal ('..')")
        }

        let fileURL: URL
        if lower.hasPrefix("file://") {
            guard let parsed = URL(string: trimmed), parsed.isFileURL else {
                throw MediaPipelineNativeError.invalidSource("Malformed file:// URI")
            }
            if containsPathTraversal(parsed.path) {
                throw MediaPipelineNativeError.invalidSource("Source URI path contains disallowed traversal ('..')")
            }
            fileURL = parsed
        } else if trimmed.hasPrefix("/") {
            fileURL = URL(fileURLWithPath: trimmed)
        } else {
            throw MediaPipelineNativeError.invalidSource(
                "Unsupported URI scheme on iOS; only file:// URIs are supported"
            )
        }

        return fileURL
    }

    public static func validateReadableFileUri(_ rawUri: String, fileManager: FileManager = .default) throws -> URL {
        let fileURL = try validateLocalFileUri(rawUri)
        var isDir: ObjCBool = false
        guard fileManager.fileExists(atPath: fileURL.path, isDirectory: &isDir) else {
            throw MediaPipelineNativeError.fileNotFound("File does not exist at path: \(fileURL.lastPathComponent)")
        }
        guard !isDir.boolValue else {
            throw MediaPipelineNativeError.invalidSource("Source URI points to a directory, not a file")
        }
        guard fileManager.isReadableFile(atPath: fileURL.path) else {
            throw MediaPipelineNativeError.fileAccessDenied("File is not readable: \(fileURL.lastPathComponent)")
        }
        return fileURL
    }

    public func stageSourceFile(
        pipelineId: String,
        jobId: String,
        sourceUri: String
    ) throws -> NativeStagedFileResult {
        try validatePathSegment(pipelineId, label: "pipelineId")
        try validatePathSegment(jobId, label: "jobId")

        let sourceURL = try Self.validateReadableFileUri(sourceUri, fileManager: fileManager)

        let jobDir = baseDirectory
            .appendingPathComponent(pipelineId, isDirectory: true)
            .appendingPathComponent(jobId, isDirectory: true)

        do {
            try fileManager.createDirectory(at: jobDir, withIntermediateDirectories: true)
        } catch {
            throw MediaPipelineNativeError.storageError("Failed to create staging directory: \(error.localizedDescription)")
        }

        let rawName = sourceURL.lastPathComponent
        let sanitizedName = sanitizeFileName(rawName.isEmpty ? "media.bin" : rawName)
        let destURL = jobDir.appendingPathComponent(sanitizedName, isDirectory: false)

        do {
            if fileManager.fileExists(atPath: destURL.path) {
                try fileManager.removeItem(at: destURL)
            }
            try fileManager.copyItem(at: sourceURL, to: destURL)
        } catch let nsError as NSError {
            if nsError.domain == NSCocoaErrorDomain && nsError.code == NSFileReadNoPermissionError {
                throw MediaPipelineNativeError.fileAccessDenied("Permission denied reading source file")
            }
            throw MediaPipelineNativeError.storageError("Failed to stage source file: \(nsError.localizedDescription)")
        }

        let attributes = try? fileManager.attributesOfItem(atPath: destURL.path)
        let sizeBytes = (attributes?[.size] as? NSNumber)?.int64Value ?? 0

        return NativeStagedFileResult(
            workingUri: destURL.absoluteString,
            sizeBytes: sizeBytes
        )
    }

    public func deleteWorkingFile(workingUri: String) throws {
        let fileURL = try Self.validateLocalFileUri(workingUri)
        let resolvedBase = baseDirectory.standardizedFileURL.resolvingSymlinksInPath().path
        let basePrefix = resolvedBase.hasSuffix("/") ? resolvedBase : resolvedBase + "/"
        let resolvedTarget = fileURL.standardizedFileURL.resolvingSymlinksInPath().path
        guard resolvedTarget.hasPrefix(basePrefix) else {
            throw MediaPipelineNativeError.invalidSource(
                "Working file URI must reside inside the pipeline staging directory"
            )
        }
        if fileManager.fileExists(atPath: fileURL.path) {
            do {
                try fileManager.removeItem(at: fileURL)
            } catch {
                throw MediaPipelineNativeError.storageError("Failed to delete working file: \(error.localizedDescription)")
            }
        }
    }

    private func validatePathSegment(_ segment: String, label: String) throws {
        guard !segment.isEmpty,
              segment != ".",
              segment != "..",
              !segment.contains("/"),
              !segment.contains("\\"),
              !segment.contains("\0")
        else {
            throw MediaPipelineNativeError.invalidSource("Invalid \(label) path segment")
        }
    }

    private func sanitizeFileName(_ name: String) -> String {
        let stripped = name
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: "\0", with: "_")
        if stripped.isEmpty || stripped == "." || stripped == ".." {
            return "media.bin"
        }
        return stripped
    }

    private static func containsPathTraversal(_ value: String) -> Bool {
        let normalized = value.replacingOccurrences(of: "\\", with: "/")
        let components = normalized.split(separator: "/", omittingEmptySubsequences: false)
        return components.contains("..")
    }
}
