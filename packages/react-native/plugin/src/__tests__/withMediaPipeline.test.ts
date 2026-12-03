import { describe, expect, test } from 'vitest';
import withMediaPipeline, {
  type AndroidManifestDocument,
  applyAndroidManifestPermissions,
  applyIosAppDelegateHook,
  applyIosInfoPlist,
  DEFAULT_ANDROID_PERMISSIONS,
  type ExpoConfigLike,
  type IosInfoPlist,
} from '../index';

describe('withMediaPipeline Expo Config Plugin', () => {
  test('configures Android manifest permissions idempotently without duplicates', async () => {
    const manifest: AndroidManifestDocument = {
      manifest: {
        'uses-permission': [
          {
            $: {
              'android:name': 'android.permission.INTERNET',
            },
          },
        ],
      },
    };

    const config: ExpoConfigLike = {
      name: 'ExampleExpo',
      slug: 'example-expo',
    };

    // Apply plugin twice to simulate repeated prebuild / plugin composition
    const once = withMediaPipeline(config, {
      androidPermissions: ['android.permission.POST_NOTIFICATIONS'],
    });
    const twice = withMediaPipeline(once, {
      androidPermissions: ['android.permission.POST_NOTIFICATIONS'],
    });

    const androidMod = twice.mods?.android?.manifest;
    expect(androidMod).toBeTypeOf('function');

    const result = await androidMod?.({
      ...twice,
      modResults: manifest,
      modRequest: { platform: 'android', projectRoot: '/tmp/example-expo' },
    });

    const permissions = result?.modResults.manifest['uses-permission'] ?? [];
    const names = permissions.map((entry) => entry.$['android:name']);

    for (const required of DEFAULT_ANDROID_PERMISSIONS) {
      expect(names).toContain(required);
    }
    expect(names).toContain('android.permission.POST_NOTIFICATIONS');
    expect(new Set(names).size).toBe(names.length);

    // Direct helper idempotency check
    const directOnce = applyAndroidManifestPermissions(manifest);
    const directTwice = applyAndroidManifestPermissions(directOnce);
    const directNames = (directTwice.manifest['uses-permission'] ?? []).map(
      (entry) => entry.$['android:name'],
    );
    expect(new Set(directNames).size).toBe(directNames.length);
  });

  test('configures iOS Info.plist / AppDelegate hook scaffold idempotently', async () => {
    const infoPlist: IosInfoPlist = {
      CFBundleDisplayName: 'ExampleExpo',
      UIBackgroundModes: ['remote-notification'],
    };

    const swiftAppDelegate = [
      'import Expo',
      'import UIKit',
      '',
      '@UIApplicationMain',
      'public class AppDelegate: ExpoAppDelegate {',
      '  public override func application(',
      '    _ application: UIApplication,',
      '    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil',
      '  ) -> Bool {',
      '    return super.application(application, didFinishLaunchingWithOptions: launchOptions)',
      '  }',
      '}',
      '',
    ].join('\n');

    const config: ExpoConfigLike = {
      name: 'ExampleExpo',
      slug: 'example-expo',
    };

    const once = withMediaPipeline(config, {
      iosBackgroundSessionIdentifier: 'com.example.mediapipeline.bg',
      enableBackgroundModes: true,
    });
    const twice = withMediaPipeline(once, {
      iosBackgroundSessionIdentifier: 'com.example.mediapipeline.bg',
      enableBackgroundModes: true,
    });

    const plistMod = twice.mods?.ios?.infoPlist;
    const appDelegateMod = twice.mods?.ios?.appDelegate;
    expect(plistMod).toBeTypeOf('function');
    expect(appDelegateMod).toBeTypeOf('function');

    const plistResult = await plistMod?.({
      ...twice,
      modResults: infoPlist,
      modRequest: { platform: 'ios', projectRoot: '/tmp/example-expo' },
    });

    expect(plistResult?.modResults.MediaPipelineSessionIdentifier).toBe(
      'com.example.mediapipeline.bg',
    );
    expect(plistResult?.modResults.UIBackgroundModes).toEqual(['remote-notification', 'fetch']);

    // Direct Info.plist idempotency check
    const directPlist = applyIosInfoPlist(plistResult?.modResults ?? {}, {
      iosBackgroundSessionIdentifier: 'com.example.mediapipeline.bg',
      enableBackgroundModes: true,
    });
    expect(directPlist.UIBackgroundModes).toEqual(['remote-notification', 'fetch']);

    const appDelegateResult = await appDelegateMod?.({
      ...twice,
      modResults: {
        path: '/tmp/example-expo/ios/ExampleExpo/AppDelegate.swift',
        contents: swiftAppDelegate,
        language: 'swift',
      },
      modRequest: { platform: 'ios', projectRoot: '/tmp/example-expo' },
    });

    const updatedSwift = appDelegateResult?.modResults.contents ?? '';
    expect(updatedSwift).toContain('handleEventsForBackgroundURLSession');
    expect(updatedSwift).toContain('super.application(');
    expect(updatedSwift).toContain('// @generated begin react-native-media-pipeline');
    expect(updatedSwift).toContain('// @generated end react-native-media-pipeline');

    // Ensure running the hook again does not duplicate the generated block
    const secondPass = applyIosAppDelegateHook(updatedSwift, 'swift', {
      iosBackgroundSessionIdentifier: 'com.example.mediapipeline.bg',
    });
    expect(secondPass).toBe(updatedSwift);
    const beginCount = (
      secondPass.match(/\/\/ @generated begin react-native-media-pipeline/g) ?? []
    ).length;
    expect(beginCount).toBe(1);
  });

  test('skips AppDelegate injection when handleEventsForBackgroundURLSession already exists', () => {
    const existingSwift = [
      'import Expo',
      'import UIKit',
      '',
      'public class AppDelegate: ExpoAppDelegate {',
      '  public override func application(',
      '    _ application: UIApplication,',
      '    handleEventsForBackgroundURLSession identifier: String,',
      '    completionHandler: @escaping () -> Void',
      '  ) {',
      '    super.application(application, handleEventsForBackgroundURLSession: identifier, completionHandler: completionHandler)',
      '  }',
      '}',
      '',
    ].join('\n');

    const existingObjc = [
      '@implementation AppDelegate',
      '- (void)application:(UIApplication *)application',
      '    handleEventsForBackgroundURLSession:(NSString *)identifier',
      '                      completionHandler:(void (^)(void))completionHandler {',
      '  completionHandler();',
      '}',
      '@end',
      '',
    ].join('\n');

    expect(applyIosAppDelegateHook(existingSwift, 'swift')).toBe(existingSwift);
    expect(applyIosAppDelegateHook(existingObjc, 'objcpp')).toBe(existingObjc);
  });
});
