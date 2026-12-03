#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>
#import <RNMediaPipelineImageProcessorSpec/RNMediaPipelineImageProcessorSpec.h>

#if __has_include("MediaPipelineImageProcessor-Swift.h")
#import "MediaPipelineImageProcessor-Swift.h"
#else
#import <MediaPipelineImageProcessor/MediaPipelineImageProcessor-Swift.h>
#endif

@interface MediaPipelineImageProcessorModule : NSObject <NativeMediaPipelineImageProcessorSpec>
@end

@implementation MediaPipelineImageProcessorModule {
  MediaPipelineImageProcessorImpl *_impl;
}

RCT_EXPORT_MODULE(MediaPipelineImageProcessor)

- (instancetype)init {
  if (self = [super init]) {
    _impl = [[MediaPipelineImageProcessorImpl alloc] init];
  }
  return self;
}

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (void)processImage:(JS::NativeMediaPipelineImageProcessor::NativeProcessImageRequest &)request
             resolve:(RCTPromiseResolveBlock)resolve
              reject:(RCTPromiseRejectBlock)reject {
  NSMutableDictionary *dict = [NSMutableDictionary dictionary];
  dict[@"pipelineId"] = request.pipelineId();
  dict[@"jobId"] = request.jobId();
  dict[@"inputUri"] = request.inputUri();
  dict[@"outputFileName"] = request.outputFileName();
  dict[@"format"] = request.format();
  dict[@"quality"] = @(request.quality());
  dict[@"exifPolicy"] = request.exifPolicy();
  if (request.maxWidth().has_value()) {
    dict[@"maxWidth"] = @(request.maxWidth().value());
  }
  if (request.maxHeight().has_value()) {
    dict[@"maxHeight"] = @(request.maxHeight().value());
  }
  if (request.maxInputBytes().has_value()) {
    dict[@"maxInputBytes"] = @(request.maxInputBytes().value());
  }
  if (request.allowedMimeTypes().has_value()) {
    NSMutableArray<NSString *> *mimes = [NSMutableArray array];
    for (NSString *mime in request.allowedMimeTypes().value()) {
      [mimes addObject:mime];
    }
    dict[@"allowedMimeTypes"] = mimes;
  }

  [_impl processImage:dict
              resolve:^(NSDictionary *result) { resolve(result); }
               reject:^(NSString *code, NSString *message, NSError *error) { reject(code, message, error); }];
}

- (void)cancelProcessing:(NSString *)pipelineId
                   jobId:(NSString *)jobId
                 resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject {
  [_impl cancelProcessing:pipelineId
                    jobId:jobId
                  resolve:^(id result) { resolve(result); }
                   reject:^(NSString *code, NSString *message, NSError *error) { reject(code, message, error); }];
}

- (void)getImageMetadata:(NSString *)inputUri
                 resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject {
  [_impl getImageMetadata:inputUri
                  resolve:^(NSDictionary *result) { resolve(result); }
                   reject:^(NSString *code, NSString *message, NSError *error) { reject(code, message, error); }];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeMediaPipelineImageProcessorSpecJSI>(params);
}

@end
