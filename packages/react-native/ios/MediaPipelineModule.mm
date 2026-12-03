#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>
#import <RNMediaPipelineSpec/RNMediaPipelineSpec.h>

#if __has_include("MediaPipeline-Swift.h")
#import "MediaPipeline-Swift.h"
#elif __has_include(<MediaPipeline/MediaPipeline-Swift.h>)
#import <MediaPipeline/MediaPipeline-Swift.h>
#endif

@interface MediaPipelineTurboModule : NativeMediaPipelineSpecBase <NativeMediaPipelineSpec, MediaPipelineEventEmitter>
@end

@implementation MediaPipelineTurboModule {
  MediaPipelineModule *_impl;
}

RCT_EXPORT_MODULE(MediaPipeline)

- (instancetype)init {
  if (self = [super init]) {
    _impl = [[MediaPipelineModule alloc] init];
    _impl.eventEmitter = self;
  }
  return self;
}

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

#pragma mark - MediaPipelineEventEmitter

- (void)emitTransferProgress:(NSDictionary *)payload {
  [self emitOnTransferProgress:payload];
}

- (void)emitTransferStateChange:(NSDictionary *)payload {
  [self emitOnTransferStateChange:payload];
}

- (void)emitStorageRecovered:(NSDictionary *)payload {
  [self emitOnStorageRecovered:payload];
}

#pragma mark - NativeMediaPipelineSpec

- (void)getCapabilities:(RCTPromiseResolveBlock)resolve
                 reject:(RCTPromiseRejectBlock)reject {
  [_impl getCapabilities:^(NSDictionary *result) {
    resolve(result);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)stageSourceFile:(NSString *)pipelineId
                  jobId:(NSString *)jobId
              sourceUri:(NSString *)sourceUri
                resolve:(RCTPromiseResolveBlock)resolve
                 reject:(RCTPromiseRejectBlock)reject {
  [_impl stageSourceFile:pipelineId
                   jobId:jobId
               sourceUri:sourceUri
                 resolve:^(NSDictionary *result) {
    resolve(result);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)deleteWorkingFile:(NSString *)workingUri
                  resolve:(RCTPromiseResolveBlock)resolve
                   reject:(RCTPromiseRejectBlock)reject {
  [_impl deleteWorkingFile:workingUri
                   resolve:^{
    resolve(nil);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeInitialize:(NSString *)pipelineId
             configJson:(NSString *)configJson
                resolve:(RCTPromiseResolveBlock)resolve
                 reject:(RCTPromiseRejectBlock)reject {
  [_impl storeInitialize:pipelineId
              configJson:configJson
                 resolve:^{
    resolve(nil);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeInsertJobIfAbsent:(NSString *)pipelineId
                       jobJson:(NSString *)jobJson
                       resolve:(RCTPromiseResolveBlock)resolve
                        reject:(RCTPromiseRejectBlock)reject {
  [_impl storeInsertJobIfAbsent:pipelineId
                        jobJson:jobJson
                        resolve:^(NSString *result) {
    resolve(result);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeUpdateJobStatus:(NSString *)pipelineId
                  updateJson:(NSString *)updateJson
                     resolve:(RCTPromiseResolveBlock)resolve
                      reject:(RCTPromiseRejectBlock)reject {
  [_impl storeUpdateJobStatus:pipelineId
                   updateJson:updateJson
                      resolve:^(NSString * _Nullable result) {
    resolve(result ?: [NSNull null]);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeGetJob:(NSString *)pipelineId
                 id:(NSString *)id
            resolve:(RCTPromiseResolveBlock)resolve
             reject:(RCTPromiseRejectBlock)reject {
  [_impl storeGetJob:pipelineId
                  id:id
             resolve:^(NSString * _Nullable result) {
    resolve(result ?: [NSNull null]);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeListJobs:(NSString *)pipelineId
           filterJson:(NSString *)filterJson
              resolve:(RCTPromiseResolveBlock)resolve
               reject:(RCTPromiseRejectBlock)reject {
  [_impl storeListJobs:pipelineId
            filterJson:filterJson
               resolve:^(NSString *result) {
    resolve(result);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeDeleteJobs:(NSString *)pipelineId
                    ids:(NSArray *)ids
                resolve:(RCTPromiseResolveBlock)resolve
                 reject:(RCTPromiseRejectBlock)reject {
  NSMutableArray<NSString *> *stringIds = [NSMutableArray arrayWithCapacity:ids.count];
  for (id item in ids) {
    if ([item isKindOfClass:[NSString class]]) {
      [stringIds addObject:(NSString *)item];
    }
  }
  [_impl storeDeleteJobs:pipelineId
                     ids:stringIds
                 resolve:^{
    resolve(nil);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeUpsertTransfer:(NSString *)pipelineId
               transferJson:(NSString *)transferJson
                    resolve:(RCTPromiseResolveBlock)resolve
                     reject:(RCTPromiseRejectBlock)reject {
  [_impl storeUpsertTransfer:pipelineId
                transferJson:transferJson
                     resolve:^{
    resolve(nil);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeGetLatestTransferForJob:(NSString *)pipelineId
                               jobId:(NSString *)jobId
                             resolve:(RCTPromiseResolveBlock)resolve
                              reject:(RCTPromiseRejectBlock)reject {
  [_impl storeGetLatestTransferForJob:pipelineId
                                jobId:jobId
                              resolve:^(NSString * _Nullable result) {
    resolve(result ?: [NSNull null]);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeListTransfersForPipeline:(NSString *)pipelineId
                              resolve:(RCTPromiseResolveBlock)resolve
                               reject:(RCTPromiseRejectBlock)reject {
  [_impl storeListTransfersForPipeline:pipelineId
                               resolve:^(NSString *result) {
    resolve(result);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeRecordAttempt:(NSString *)pipelineId
               attemptJson:(NSString *)attemptJson
                   resolve:(RCTPromiseResolveBlock)resolve
                    reject:(RCTPromiseRejectBlock)reject {
  [_impl storeRecordAttempt:pipelineId
                attemptJson:attemptJson
                    resolve:^{
    resolve(nil);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storeListAttemptsForJob:(NSString *)pipelineId
                          jobId:(NSString *)jobId
                        resolve:(RCTPromiseResolveBlock)resolve
                         reject:(RCTPromiseRejectBlock)reject {
  [_impl storeListAttemptsForJob:pipelineId
                           jobId:jobId
                         resolve:^(NSString *result) {
    resolve(result);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)storePrune:(NSString *)pipelineId
     retentionJson:(NSString *)retentionJson
             nowMs:(double)nowMs
           resolve:(RCTPromiseResolveBlock)resolve
            reject:(RCTPromiseRejectBlock)reject {
  [_impl storePrune:pipelineId
      retentionJson:retentionJson
              nowMs:nowMs
            resolve:^(NSNumber *deleted) {
    resolve(deleted);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)startTransfer:(NSString *)pipelineId
              request:(JS::NativeMediaPipeline::NativeTransferRequest &)request
              resolve:(RCTPromiseResolveBlock)resolve
               reject:(RCTPromiseRejectBlock)reject {
  NSMutableDictionary *dict = [NSMutableDictionary dictionary];
  dict[@"jobId"] = request.jobId();
  dict[@"fileUri"] = request.fileUri();
  dict[@"url"] = request.url();
  dict[@"method"] = request.method();
  dict[@"uploadType"] = request.uploadType();
  dict[@"fileName"] = request.fileName();
  dict[@"mimeType"] = request.mimeType();
  dict[@"captureResponse"] = @(request.captureResponse());
  if (request.fieldName() != nil) {
    dict[@"fieldName"] = request.fieldName();
  }
  if (request.headersJson() != nil) {
    dict[@"headersJson"] = request.headersJson();
  }
  if (request.fieldsJson() != nil) {
    dict[@"fieldsJson"] = request.fieldsJson();
  }
  if (request.background().has_value()) {
    dict[@"background"] = @(request.background().value());
  }
  if (request.iosDiscretionary().has_value()) {
    dict[@"iosDiscretionary"] = @(request.iosDiscretionary().value());
  }

  [_impl startTransfer:pipelineId
           requestDict:dict
               resolve:^(NSDictionary *result) {
    resolve(result);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)cancelTransfer:(NSString *)pipelineId
          nativeTaskId:(NSString *)nativeTaskId
               resolve:(RCTPromiseResolveBlock)resolve
                reject:(RCTPromiseRejectBlock)reject {
  [_impl cancelTransfer:pipelineId
           nativeTaskId:nativeTaskId
                resolve:^{
    resolve(nil);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (void)getActiveTransfers:(NSString *)pipelineId
                   resolve:(RCTPromiseResolveBlock)resolve
                    reject:(RCTPromiseRejectBlock)reject {
  [_impl getActiveTransfers:pipelineId
                    resolve:^(NSArray<NSDictionary *> *transfers) {
    resolve(transfers);
  } reject:^(NSString *code, NSString *message, NSError *error) {
    reject(code, message, error);
  }];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeMediaPipelineSpecJSI>(params);
}

@end
