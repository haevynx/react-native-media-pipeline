import Foundation
#if canImport(UIKit)
import UIKit
#endif

@objc(MediaPipelineEventEmitter)
public protocol MediaPipelineEventEmitter: AnyObject {
    func emitTransferProgress(_ payload: NSDictionary)
    func emitTransferStateChange(_ payload: NSDictionary)
    func emitStorageRecovered(_ payload: NSDictionary)
}

@objc(MediaPipelineModule)
public final class MediaPipelineModule: NSObject {
    private let stager: FileStager
    private var store: SQLiteStore!
    private var engine: HttpTransferEngine!
    private let workQueue = DispatchQueue(label: "com.mediapipeline.ios.work", qos: .userInitiated)
    @objc public weak var eventEmitter: MediaPipelineEventEmitter?

    @objc public override init() {
        self.stager = FileStager()
        super.init()

        self.store = SQLiteStore { [weak self] event in
            var payload: [String: Any] = [
                "pipelineId": event.pipelineId,
                "reason": event.reason,
            ]
            if let backupPath = event.backupPath {
                payload["backupPath"] = backupPath
            }
            self?.eventEmitter?.emitStorageRecovered(payload as NSDictionary)
        }

        self.engine = HttpTransferEngine(
            store: self.store,
            onProgress: { [weak self] event in
                let payload: [String: Any] = [
                    "pipelineId": event.pipelineId,
                    "jobId": event.jobId,
                    "nativeTaskId": event.nativeTaskId,
                    "bytesSent": event.bytesSent,
                    "totalBytes": event.totalBytes,
                ]
                self?.eventEmitter?.emitTransferProgress(payload as NSDictionary)
            },
            onStateChange: { [weak self] event in
                var payload: [String: Any] = [
                    "pipelineId": event.pipelineId,
                    "jobId": event.jobId,
                    "nativeTaskId": event.nativeTaskId,
                    "status": event.status,
                ]
                if let httpStatus = event.httpStatus {
                    payload["httpStatus"] = httpStatus
                }
                if let responseHeadersJson = event.responseHeadersJson {
                    payload["responseHeadersJson"] = responseHeadersJson
                }
                if let responseBody = event.responseBody {
                    payload["responseBody"] = responseBody
                }
                if let errorCode = event.errorCode {
                    payload["errorCode"] = errorCode
                }
                if let errorMessage = event.errorMessage {
                    payload["errorMessage"] = errorMessage
                }
                self?.eventEmitter?.emitTransferStateChange(payload as NSDictionary)
            }
        )
    }

    deinit {
        engine?.invalidate()
        store?.close()
    }

    // MARK: - Capabilities

    @objc public func getCapabilities(
        _ resolve: @escaping (NSDictionary) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let osVersion = "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"

        let payload: [String: Any] = [
            "platform": "ios",
            "osVersion": osVersion,
            "supportsBackground": true,
            "supportsPause": false,
            "supportsMultipart": true,
            "maxRecommendedConcurrency": 3,
        ]
        resolve(payload as NSDictionary)
    }

    // MARK: - File Staging

    @objc public func stageSourceFile(
        _ pipelineId: String,
        jobId: String,
        sourceUri: String,
        resolve: @escaping (NSDictionary) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [stager] in
            do {
                let result = try stager.stageSourceFile(
                    pipelineId: pipelineId,
                    jobId: jobId,
                    sourceUri: sourceUri
                )
                resolve([
                    "workingUri": result.workingUri,
                    "sizeBytes": result.sizeBytes,
                ] as NSDictionary)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func deleteWorkingFile(
        _ workingUri: String,
        resolve: @escaping () -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [stager] in
            do {
                try stager.deleteWorkingFile(workingUri: workingUri)
                resolve()
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    // MARK: - SQLite Store

    @objc public func storeInitialize(
        _ pipelineId: String,
        configJson: String,
        resolve: @escaping () -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                try self.store.initialize(pipelineId: pipelineId, configJson: configJson)
                resolve()
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeInsertJobIfAbsent(
        _ pipelineId: String,
        jobJson: String,
        resolve: @escaping (String) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                let result = try self.store.insertJobIfAbsent(pipelineId: pipelineId, jobJson: jobJson)
                resolve(result)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeUpdateJobStatus(
        _ pipelineId: String,
        updateJson: String,
        resolve: @escaping (String?) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                let result = try self.store.updateJobStatus(pipelineId: pipelineId, updateJson: updateJson)
                resolve(result)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeGetJob(
        _ pipelineId: String,
        id: String,
        resolve: @escaping (String?) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                let result = try self.store.getJob(pipelineId: pipelineId, id: id)
                resolve(result)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeListJobs(
        _ pipelineId: String,
        filterJson: String,
        resolve: @escaping (String) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                let result = try self.store.listJobs(pipelineId: pipelineId, filterJson: filterJson)
                resolve(result)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeDeleteJobs(
        _ pipelineId: String,
        ids: [String],
        resolve: @escaping () -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                try self.store.deleteJobs(pipelineId: pipelineId, ids: ids)
                resolve()
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeUpsertTransfer(
        _ pipelineId: String,
        transferJson: String,
        resolve: @escaping () -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                try self.store.upsertTransfer(pipelineId: pipelineId, transferJson: transferJson)
                resolve()
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeGetLatestTransferForJob(
        _ pipelineId: String,
        jobId: String,
        resolve: @escaping (String?) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                let result = try self.store.getLatestTransferForJob(pipelineId: pipelineId, jobId: jobId)
                resolve(result)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeListTransfersForPipeline(
        _ pipelineId: String,
        resolve: @escaping (String) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                let result = try self.store.listTransfersForPipeline(pipelineId: pipelineId)
                resolve(result)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeRecordAttempt(
        _ pipelineId: String,
        attemptJson: String,
        resolve: @escaping () -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                try self.store.recordAttempt(pipelineId: pipelineId, attemptJson: attemptJson)
                resolve()
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storeListAttemptsForJob(
        _ pipelineId: String,
        jobId: String,
        resolve: @escaping (String) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                let result = try self.store.listAttemptsForJob(pipelineId: pipelineId, jobId: jobId)
                resolve(result)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func storePrune(
        _ pipelineId: String,
        retentionJson: String,
        nowMs: Double,
        resolve: @escaping (NSNumber) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                let deleted = try self.store.prune(
                    pipelineId: pipelineId,
                    retentionJson: retentionJson,
                    nowMs: Int64(nowMs)
                )
                resolve(NSNumber(value: deleted))
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    // MARK: - HTTP Transfers

    @objc public func startTransfer(
        _ pipelineId: String,
        requestDict: NSDictionary,
        resolve: @escaping (NSDictionary) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                guard let jobId = requestDict["jobId"] as? String,
                      let fileUri = requestDict["fileUri"] as? String,
                      let url = requestDict["url"] as? String,
                      let method = requestDict["method"] as? String,
                      let uploadType = requestDict["uploadType"] as? String,
                      let fileName = requestDict["fileName"] as? String,
                      let mimeType = requestDict["mimeType"] as? String
                else {
                    throw MediaPipelineNativeError.invalidSource("Missing required NativeTransferRequest fields")
                }

                let captureResponse = (requestDict["captureResponse"] as? Bool) ?? false
                let req = NativeTransferRequest(
                    jobId: jobId,
                    fileUri: fileUri,
                    url: url,
                    method: method,
                    uploadType: uploadType,
                    fieldName: requestDict["fieldName"] as? String,
                    fileName: fileName,
                    mimeType: mimeType,
                    headersJson: requestDict["headersJson"] as? String,
                    fieldsJson: requestDict["fieldsJson"] as? String,
                    captureResponse: captureResponse,
                    background: (requestDict["background"] as? Bool) ?? false,
                    iosDiscretionary: (requestDict["iosDiscretionary"] as? Bool) ?? false
                )

                let result = try self.engine.startTransfer(pipelineId: pipelineId, request: req)
                resolve(["nativeTaskId": result.nativeTaskId] as NSDictionary)
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func cancelTransfer(
        _ pipelineId: String,
        nativeTaskId: String,
        resolve: @escaping () -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            do {
                try self.engine.cancelTransfer(pipelineId: pipelineId, nativeTaskId: nativeTaskId)
                resolve()
            } catch {
                Self.reject(error, using: reject)
            }
        }
    }

    @objc public func getActiveTransfers(
        _ pipelineId: String,
        resolve: @escaping ([NSDictionary]) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self else {
                reject("UNKNOWN", "MediaPipelineModule deallocated", nil)
                return
            }
            let transfers = self.engine.getActiveTransfers(pipelineId: pipelineId).map { t -> NSDictionary in
                var dict: [String: Any] = [
                    "pipelineId": t.pipelineId,
                    "jobId": t.jobId,
                    "nativeTaskId": t.nativeTaskId,
                    "nativeStatus": t.nativeStatus,
                    "bytesSent": t.bytesSent,
                    "totalBytes": t.totalBytes,
                ]
                if let httpStatus = t.httpStatus { dict["httpStatus"] = httpStatus }
                if let responseHeadersJson = t.responseHeadersJson { dict["responseHeadersJson"] = responseHeadersJson }
                if let responseBody = t.responseBody { dict["responseBody"] = responseBody }
                if let errorCode = t.errorCode { dict["errorCode"] = errorCode }
                if let errorMessage = t.errorMessage { dict["errorMessage"] = errorMessage }
                return dict as NSDictionary
            }
            resolve(transfers)
        }
    }

    private static func reject(
        _ error: Error,
        using rejecter: (String, String, NSError?) -> Void
    ) {
        if let nativeErr = error as? MediaPipelineNativeError {
            rejecter(nativeErr.code, nativeErr.message, nil)
        } else {
            let nsErr = error as NSError
            rejecter("UNKNOWN", nsErr.localizedDescription, nsErr)
        }
    }
}
