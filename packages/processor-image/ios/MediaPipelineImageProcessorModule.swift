import Foundation

@objc(MediaPipelineImageProcessorImpl)
public final class MediaPipelineImageProcessorImpl: NSObject {
    private let engine = ImageProcessorEngine()
    private let workQueue = DispatchQueue(
        label: "com.mediapipeline.image.work",
        qos: .userInitiated,
        attributes: .concurrent
    )

    @objc public func processImage(
        _ requestDict: NSDictionary,
        resolve: @escaping (NSDictionary) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [engine] in
            do {
                guard let pipelineId = requestDict["pipelineId"] as? String,
                      let jobId = requestDict["jobId"] as? String,
                      let inputUri = requestDict["inputUri"] as? String,
                      let outputFileName = requestDict["outputFileName"] as? String
                else {
                    reject("INVALID_SOURCE", "Missing required image processing parameters", nil)
                    return
                }

                let request = NativeProcessImageRequest(
                    pipelineId: pipelineId,
                    jobId: jobId,
                    inputUri: inputUri,
                    outputFileName: outputFileName,
                    format: (requestDict["format"] as? String) ?? "jpeg",
                    quality: (requestDict["quality"] as? NSNumber)?.doubleValue ?? 0.82,
                    exifPolicy: (requestDict["exifPolicy"] as? String) ?? "strip",
                    maxWidth: (requestDict["maxWidth"] as? NSNumber)?.intValue,
                    maxHeight: (requestDict["maxHeight"] as? NSNumber)?.intValue,
                    maxInputBytes: (requestDict["maxInputBytes"] as? NSNumber)?.int64Value,
                    allowedMimeTypes: requestDict["allowedMimeTypes"] as? [String]
                )

                let result = try engine.processImage(request)
                resolve([
                    "workingUri": result.workingUri,
                    "mimeType": result.mimeType,
                    "fileName": result.fileName,
                    "sizeBytes": result.sizeBytes,
                    "width": result.width,
                    "height": result.height,
                    "metadataModified": result.metadataModified,
                ] as NSDictionary)
            } catch let err as ImageProcessorNativeError {
                reject(err.code, err.message, nil)
            } catch {
                reject("PROCESSING_FAILED", error.localizedDescription, error as NSError)
            }
        }
    }

    @objc public func cancelProcessing(
        _ pipelineId: String,
        jobId: String,
        resolve: @escaping (Any?) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        engine.cancelProcessing(pipelineId: pipelineId, jobId: jobId)
        resolve(nil)
    }

    @objc public func getImageMetadata(
        _ inputUri: String,
        resolve: @escaping (NSDictionary) -> Void,
        reject: @escaping (String, String, NSError?) -> Void
    ) {
        workQueue.async { [engine] in
            do {
                let meta = try engine.getImageMetadata(inputUri: inputUri)
                var payload: [String: Any] = [
                    "mimeType": meta.mimeType,
                    "width": meta.width,
                    "height": meta.height,
                    "sizeBytes": meta.sizeBytes,
                    "hasExif": meta.hasExif,
                ]
                if let orientation = meta.orientation {
                    payload["orientation"] = orientation
                }
                resolve(payload as NSDictionary)
            } catch let err as ImageProcessorNativeError {
                reject(err.code, err.message, nil)
            } catch {
                reject("PROCESSING_FAILED", error.localizedDescription, error as NSError)
            }
        }
    }
}
