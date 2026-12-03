import { describe, expect, test } from 'vitest';
import appConfig from '../../app.json';
import withMediaPipeline from '../../../../packages/react-native/plugin/src/index';

describe('example-expo app.json config plugin integration', () => {
  test('declares react-native-media-pipeline plugin and applies mods cleanly', async () => {
    expect(appConfig.expo.newArchEnabled).toBe(true);

    const pluginTuple = appConfig.expo.plugins.find(
      (entry) => Array.isArray(entry) && entry[0] === 'react-native-media-pipeline',
    );
    expect(pluginTuple).toBeDefined();

    const options =
      Array.isArray(pluginTuple) && typeof pluginTuple[1] === 'object' && pluginTuple[1] !== null
        ? pluginTuple[1]
        : {};

    const configured = withMediaPipeline(appConfig.expo, options);
    const androidResult = await configured.mods?.android?.manifest?.({
      ...configured,
      modResults: { manifest: {} },
      modRequest: { platform: 'android', projectRoot: '/tmp/example-expo' },
    });

    const permissionNames = (androidResult?.modResults.manifest['uses-permission'] ?? []).map(
      (p) => p.$['android:name'],
    );
    expect(permissionNames).toContain('android.permission.INTERNET');
    expect(permissionNames).toContain('android.permission.ACCESS_NETWORK_STATE');

    const plistResult = await configured.mods?.ios?.infoPlist?.({
      ...configured,
      modResults: {},
      modRequest: { platform: 'ios', projectRoot: '/tmp/example-expo' },
    });
    expect(plistResult?.modResults.MediaPipelineSessionIdentifier).toBe(
      'com.mediapipeline.example.expo.bg',
    );
  });
});
