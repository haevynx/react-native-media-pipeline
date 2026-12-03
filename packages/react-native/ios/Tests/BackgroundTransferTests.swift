import Foundation
import XCTest
@testable import MediaPipelineCore

final class BackgroundTransferTests: XCTestCase {
    override func tearDownWithError() throws {
        MediaPipelineBackgroundHandler.shared.resetForTesting()
        try super.tearDownWithError()
    }

    func testBackgroundSessionIdentifierIsScopedByBundleIdAndPipelineId() {
        let idA = MediaPipelineBackgroundHandler.sessionIdentifier(bundleId: "com.acme.app", pipelineId: "default")
        let idB = MediaPipelineBackgroundHandler.sessionIdentifier(bundleId: "com.acme.app", pipelineId: "photos")

        XCTAssertEqual(idA, "com.acme.app.media-pipeline.bg.default")
        XCTAssertEqual(idB, "com.acme.app.media-pipeline.bg.photos")
        XCTAssertNotEqual(idA, idB)
    }

    func testBackgroundHandlerRecognizesAndInvokesCompletionHandler() {
        let identifier = "com.acme.app.media-pipeline.bg.default"
        var invoked = false

        let handled = MediaPipelineBackgroundHandler.shared.handleEventsForBackgroundURLSession(
            identifier: identifier,
            completionHandler: { invoked = true }
        )
        XCTAssertTrue(handled)
        XCTAssertFalse(invoked)

        MediaPipelineBackgroundHandler.shared.finishEvents(forIdentifier: identifier)
        XCTAssertTrue(invoked)

        // Unrelated session identifier must return false so super.application(...) can handle it
        let unrelated = MediaPipelineBackgroundHandler.shared.handleEventsForBackgroundURLSession(
            identifier: "com.other.library.session",
            completionHandler: {}
        )
        XCTAssertFalse(unrelated)
    }

    func testNativeTransferRequestAcceptsBackgroundAndDiscretionaryFlags() {
        let req = NativeTransferRequest(
            jobId: "j-bg",
            fileUri: "file:///tmp/a.jpg",
            url: "https://upload.example.com",
            method: "PUT",
            uploadType: "binary",
            fieldName: nil,
            fileName: "a.jpg",
            mimeType: "image/jpeg",
            headersJson: nil,
            fieldsJson: nil,
            captureResponse: false,
            background: true,
            iosDiscretionary: true
        )
        XCTAssertTrue(req.background)
        XCTAssertTrue(req.iosDiscretionary)
    }
}
