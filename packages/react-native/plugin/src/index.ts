export const DEFAULT_ANDROID_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
] as const;

export const DEFAULT_IOS_BACKGROUND_SESSION_IDENTIFIER = 'com.mediapipeline.background';

const GENERATED_BLOCK_BEGIN = '// @generated begin react-native-media-pipeline';
const GENERATED_BLOCK_END = '// @generated end react-native-media-pipeline';

export interface MediaPipelinePluginOptions {
  /**
   * Additional Android permissions to merge into AndroidManifest.xml.
   * Defaults to INTERNET and ACCESS_NETWORK_STATE.
   */
  androidPermissions?: string[];
  /**
   * Identifier reserved for iOS URLSession background transfers in Info.plist / AppDelegate.
   */
  iosBackgroundSessionIdentifier?: string;
  /**
   * When true, adds `fetch` to iOS UIBackgroundModes idempotently.
   * Defaults to false in v0.1 because native transport is foreground-only.
   */
  enableBackgroundModes?: boolean;
}

export interface AndroidUsesPermissionEntry {
  $: {
    'android:name': string;
    [key: string]: string | undefined;
  };
}

export interface AndroidManifestDocument {
  manifest: {
    'uses-permission'?: AndroidUsesPermissionEntry[];
    [key: string]: unknown;
  };
}

export interface IosInfoPlist {
  UIBackgroundModes?: string[];
  MediaPipelineSessionIdentifier?: string;
  [key: string]: unknown;
}

export type AppDelegateLanguage = 'swift' | 'objc' | 'objcpp';

export interface IosAppDelegateFile {
  path: string;
  contents: string;
  language: AppDelegateLanguage;
}

export interface ModRequest {
  platform: 'android' | 'ios';
  projectRoot: string;
  [key: string]: unknown;
}

export interface ExportedConfigWithProps<T> extends ExpoConfigLike {
  modResults: T;
  modRequest: ModRequest;
}

export type ModAction<T> = (
  config: ExportedConfigWithProps<T>,
) => ExportedConfigWithProps<T> | Promise<ExportedConfigWithProps<T>>;

export interface ExpoConfigLike {
  name?: string;
  slug?: string;
  mods?: {
    android?: {
      manifest?: ModAction<AndroidManifestDocument>;
      [key: string]: unknown;
    };
    ios?: {
      infoPlist?: ModAction<IosInfoPlist>;
      appDelegate?: ModAction<IosAppDelegateFile>;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export function applyAndroidManifestPermissions(
  androidManifest: AndroidManifestDocument,
  options: MediaPipelinePluginOptions = {},
): AndroidManifestDocument {
  const existingEntries = androidManifest.manifest['uses-permission'] ?? [];
  const existingNames = new Set<string>(
    existingEntries
      .map((entry) => entry?.$?.['android:name'])
      .filter((name): name is string => typeof name === 'string' && name.length > 0),
  );

  const backgroundPermissions = options.enableBackgroundModes
    ? ['android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_DATA_SYNC']
    : [];

  const requestedPermissions = [
    ...DEFAULT_ANDROID_PERMISSIONS,
    ...backgroundPermissions,
    ...(options.androidPermissions ?? []),
  ];

  const nextEntries: AndroidUsesPermissionEntry[] = [...existingEntries];
  for (const permission of requestedPermissions) {
    if (!existingNames.has(permission)) {
      existingNames.add(permission);
      nextEntries.push({
        $: {
          'android:name': permission,
        },
      });
    }
  }

  return {
    ...androidManifest,
    manifest: {
      ...androidManifest.manifest,
      'uses-permission': nextEntries,
    },
  };
}

export function applyIosInfoPlist(
  infoPlist: IosInfoPlist,
  options: MediaPipelinePluginOptions = {},
): IosInfoPlist {
  const sessionIdentifier =
    options.iosBackgroundSessionIdentifier ?? DEFAULT_IOS_BACKGROUND_SESSION_IDENTIFIER;

  const updated: IosInfoPlist = {
    ...infoPlist,
    MediaPipelineSessionIdentifier: sessionIdentifier,
  };

  if (options.enableBackgroundModes) {
    const existingModes = Array.isArray(infoPlist.UIBackgroundModes)
      ? [...infoPlist.UIBackgroundModes]
      : [];
    if (!existingModes.includes('fetch')) {
      existingModes.push('fetch');
    }
    updated.UIBackgroundModes = existingModes;
  }

  return updated;
}

function buildSwiftAppDelegateBlock(sessionIdentifier: string): string {
  return [
    `  ${GENERATED_BLOCK_BEGIN}`,
    `  // Background URLSession handoff for react-native-media-pipeline (${sessionIdentifier})`,
    '  public override func application(',
    '    _ application: UIApplication,',
    '    handleEventsForBackgroundURLSession identifier: String,',
    '    completionHandler: @escaping () -> Void',
    '  ) {',
    '    if MediaPipelineBackgroundHandler.shared.handleEventsForBackgroundURLSession(',
    '      identifier: identifier,',
    '      completionHandler: completionHandler',
    '    ) {',
    '      return',
    '    }',
    '    super.application(',
    '      application,',
    '      handleEventsForBackgroundURLSession: identifier,',
    '      completionHandler: completionHandler',
    '    )',
    '  }',
    `  ${GENERATED_BLOCK_END}`,
  ].join('\n');
}

function buildObjcAppDelegateBlock(sessionIdentifier: string): string {
  return [
    GENERATED_BLOCK_BEGIN,
    `// Reserved background URLSession hook scaffold for react-native-media-pipeline (${sessionIdentifier})`,
    '- (void)application:(UIApplication *)application',
    '    handleEventsForBackgroundURLSession:(NSString *)identifier',
    '                      completionHandler:(void (^)(void))completionHandler {',
    '  if (completionHandler) {',
    '    completionHandler();',
    '  }',
    '}',
    GENERATED_BLOCK_END,
  ].join('\n');
}

export function applyIosAppDelegateHook(
  contents: string,
  language: AppDelegateLanguage,
  options: MediaPipelinePluginOptions = {},
): string {
  if (
    contents.includes(GENERATED_BLOCK_BEGIN) ||
    contents.includes('handleEventsForBackgroundURLSession')
  ) {
    return contents;
  }

  const sessionIdentifier =
    options.iosBackgroundSessionIdentifier ?? DEFAULT_IOS_BACKGROUND_SESSION_IDENTIFIER;

  if (language === 'swift') {
    const block = buildSwiftAppDelegateBlock(sessionIdentifier);
    const lastBraceIndex = contents.lastIndexOf('}');
    if (lastBraceIndex === -1) {
      return `${contents.trimEnd()}\n\n${block}\n`;
    }
    const before = contents.slice(0, lastBraceIndex).trimEnd();
    const after = contents.slice(lastBraceIndex);
    return `${before}\n\n${block}\n${after}`;
  }

  const block = buildObjcAppDelegateBlock(sessionIdentifier);
  const endIndex = contents.lastIndexOf('@end');
  if (endIndex === -1) {
    return `${contents.trimEnd()}\n\n${block}\n`;
  }
  const before = contents.slice(0, endIndex).trimEnd();
  const after = contents.slice(endIndex);
  return `${before}\n\n${block}\n\n${after}`;
}

function composeMod<T>(existing: ModAction<T> | undefined, next: ModAction<T>): ModAction<T> {
  if (!existing) {
    return next;
  }
  return async (modConfig) => {
    const previousResult = await existing(modConfig);
    return next(previousResult);
  };
}

export function withMediaPipeline<TConfig extends ExpoConfigLike>(
  config: TConfig,
  options: MediaPipelinePluginOptions = {},
): TConfig & ExpoConfigLike {
  const existingAndroidManifest = config.mods?.android?.manifest;
  const existingIosInfoPlist = config.mods?.ios?.infoPlist;
  const existingIosAppDelegate = config.mods?.ios?.appDelegate;

  return {
    ...config,
    mods: {
      ...config.mods,
      android: {
        ...config.mods?.android,
        manifest: composeMod(existingAndroidManifest, (modConfig) => ({
          ...modConfig,
          modResults: applyAndroidManifestPermissions(modConfig.modResults, options),
        })),
      },
      ios: {
        ...config.mods?.ios,
        infoPlist: composeMod(existingIosInfoPlist, (modConfig) => ({
          ...modConfig,
          modResults: applyIosInfoPlist(modConfig.modResults, options),
        })),
        appDelegate: composeMod(existingIosAppDelegate, (modConfig) => ({
          ...modConfig,
          modResults: {
            ...modConfig.modResults,
            contents: applyIosAppDelegateHook(
              modConfig.modResults.contents,
              modConfig.modResults.language,
              options,
            ),
          },
        })),
      },
    },
  };
}

export default withMediaPipeline;
