import Foundation

/// Coordinates iOS background URLSession launch events between `AppDelegate`
/// (`application(_:handleEventsForBackgroundURLSession:completionHandler:)`)
/// and `HttpTransferEngine` (`urlSessionDidFinishEvents(forBackgroundURLSession:)`).
@objc(MediaPipelineBackgroundHandler)
public final class MediaPipelineBackgroundHandler: NSObject, @unchecked Sendable {
    @objc public static let shared = MediaPipelineBackgroundHandler()

    private static let identifierMarker = ".media-pipeline.bg."

    private let lock = NSLock()
    private var completionHandlers: [String: () -> Void] = [:]

    private override init() {
        super.init()
    }

    @objc public static func sessionIdentifier(bundleId: String, pipelineId: String) -> String {
        let safeBundle = bundleId.isEmpty ? "com.mediapipeline" : bundleId
        let safePipeline = pipelineId.isEmpty ? "default" : pipelineId
        return "\(safeBundle)\(identifierMarker)\(safePipeline)"
    }

    @objc public static func isMediaPipelineSessionIdentifier(_ identifier: String) -> Bool {
        return identifier.contains(identifierMarker)
    }

    /// Call from `AppDelegate.application(_:handleEventsForBackgroundURLSession:completionHandler:)`.
    /// Returns `true` if the identifier belongs to `react-native-media-pipeline` and was handled.
    @objc @discardableResult
    public func handleEventsForBackgroundURLSession(
        identifier: String,
        completionHandler: @escaping () -> Void
    ) -> Bool {
        guard Self.isMediaPipelineSessionIdentifier(identifier) else {
            return false
        }
        lock.lock()
        completionHandlers[identifier] = completionHandler
        lock.unlock()
        return true
    }

    /// Invoked by `HttpTransferEngine` inside `urlSessionDidFinishEvents(forBackgroundURLSession:)`.
    public func finishEvents(forIdentifier identifier: String) {
        lock.lock()
        let handler = completionHandlers.removeValue(forKey: identifier)
        lock.unlock()

        guard let handler else { return }
        if Thread.isMainThread {
            handler()
        } else {
            DispatchQueue.main.async {
                handler()
            }
        }
    }

    internal func resetForTesting() {
        lock.lock()
        completionHandlers.removeAll()
        lock.unlock()
    }
}
