// Native builds receive only these public, explicitly selected values.
const { projectId, owner, slug, androidPackage } = require('../../expo-project.json');
const environment = process.env.BYPAGE_MOBILE_ENV || 'development';
if (!['development', 'production'].includes(environment))
  throw new Error('Invalid BYPAGE_MOBILE_ENV');
const { androidName } = require('./brand.json');
// Universal Links and App Links must be signed into the build. Campaign routing stays remote.
const oneLink = process.env.BYPAGE_ONELINK_DOMAIN?.trim().toLowerCase();
if (oneLink && !/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.onelink\.me$/.test(oneLink))
  throw new Error('BYPAGE_ONELINK_DOMAIN must be the AppsFlyer OneLink hostname');
const trackingPurpose =
  'Allow LeafRead to measure which ads in other apps and websites lead to installs, story continuations and purchases.';
const officialOrigin = 'https://leafread.ai';
const bookTypes = ['application/pdf', 'application/epub+zip', 'text/plain', 'application/json'];
// Only local development builds can use a loopback backend. There is no
// customer-selectable server, and release builds always use the official service.
const apiOrigin = process.env.BYPAGE_MOBILE_API_ORIGIN || officialOrigin;
if (apiOrigin !== officialOrigin) {
  const url = new URL(apiOrigin);
  if (
    environment !== 'development' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    !['http:', 'https:'].includes(url.protocol)
  ) {
    throw new Error(
      'Mobile builds use https://leafread.ai. Only development builds allow a loopback origin.',
    );
  }
}

// Only internal builds receive the public project token. EAS sets the
// channel on hosted builds, while local preview APKs need it in the manifest.
const androidPreview = process.env.BYPAGE_ANDROID_PREVIEW === '1';
const googleServicesFile = process.env.BYPAGE_GOOGLE_SERVICES_JSON?.trim();
const previewPostHogKey = (
  androidPreview ? process.env.BYPAGE_ANDROID_POSTHOG_KEY : process.env.BYPAGE_TF_POSTHOG_KEY
)?.trim();
if (androidPreview && (environment !== 'production' || !previewPostHogKey))
  throw new Error('Android preview requires production services and BYPAGE_ANDROID_POSTHOG_KEY');
if (previewPostHogKey && !/^phc_[a-zA-Z0-9_-]+$/.test(previewPostHogKey))
  throw new Error('Expected a public PostHog project token');

module.exports = {
  name: 'LeafRead',
  slug,
  owner,
  platforms: ['ios', 'android'],
  icon: './assets/icon.png',
  version: '1.0.5',
  runtimeVersion: { policy: 'fingerprint' },
  updates: {
    url: `https://u.expo.dev/${projectId}`,
    ...(androidPreview ? { requestHeaders: { 'expo-channel-name': 'preview' } } : {}),
    enabled: environment === 'production',
    // Start with cached code. Apply a downloaded update on a later cold start.
    checkAutomatically: 'ON_LOAD',
    fallbackToCacheTimeout: 0,
  },
  locales: {
    en: {
      ios: { CFBundleDisplayName: 'LeafRead', NSUserTrackingUsageDescription: trackingPurpose },
      android: { app_name: androidName },
    },
    'zh-Hans': {
      ios: {
        CFBundleDisplayName: '叶子阅读',
        NSUserTrackingUsageDescription:
          '允许叶子阅读衡量其他 App 和网站上的广告带来的安装、故事续写和购买。',
      },
      android: { app_name: androidName },
    },
    'zh-Hant': {
      ios: {
        CFBundleDisplayName: '葉子閱讀',
        NSUserTrackingUsageDescription:
          '允許葉子閱讀衡量其他 App 和網站上的廣告帶來的安裝、故事續寫和購買。',
      },
      android: { app_name: androidName },
    },
  },
  scheme: 'bypage',
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  ios: {
    scheme: 'com.googleusercontent.apps.921480483661-3jcm4s70ugvgpbsntqjn3tu7f87e0ku2',
    bundleIdentifier: 'com.velobase.bypage',
    usesAppleSignIn: true,
    ...(oneLink ? { associatedDomains: ['applinks:' + oneLink] } : {}),
    entitlements: {
      'com.apple.developer.applesignin': ['Default'],
      'aps-environment': environment,
    },
    buildNumber: '1',
    supportsTablet: true,
    privacyManifests: {
      NSPrivacyTracking: true,
      NSPrivacyTrackingDomains: ['appsflyersdk.com', 'appsflyer.com'],
      NSPrivacyCollectedDataTypes: [
        'DeviceID',
        'ProductInteraction',
        'PurchaseHistory',
        'AdvertisingData',
      ].map((kind) => ({
        NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataType' + kind,
        NSPrivacyCollectedDataTypeLinked: true,
        NSPrivacyCollectedDataTypeTracking: true,
        NSPrivacyCollectedDataTypePurposes: [
          'NSPrivacyCollectedDataTypePurposeDeveloperAdvertising',
          'NSPrivacyCollectedDataTypePurposeAnalytics',
        ],
      })),
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
          NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
        },
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
          // Private library files and external documents explicitly opened by the user.
          NSPrivacyAccessedAPITypeReasons: ['C617.1', '3B52.1'],
        },
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime',
          NSPrivacyAccessedAPITypeReasons: ['35F9.1'],
        },
      ],
    },
    infoPlist: {
      NSUserTrackingUsageDescription: trackingPurpose,
      CFBundleDisplayName: 'LeafRead',
      GIDClientID: '921480483661-3jcm4s70ugvgpbsntqjn3tu7f87e0ku2.apps.googleusercontent.com',
      GIDServerClientID: '921480483661-k7bj60rqb8be0t10pi4558p21tkl3101.apps.googleusercontent.com',
      ITSAppUsesNonExemptEncryption: false,
      ByPageAuthAllowLocalHTTP: environment === 'development',
      ByPageServiceOrigin: new URL(apiOrigin).origin,
      // Import into a private pending inbox; never edit the external document.
      LSSupportsOpeningDocumentsInPlace: false,
      UIFileSharingEnabled: false,
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'Books and reading packs',
          CFBundleTypeRole: 'Viewer',
          LSHandlerRank: 'Alternate',
          LSItemContentTypes: [
            'com.adobe.pdf',
            'org.idpf.epub-container',
            'public.plain-text',
            'public.json',
          ],
        },
      ],
      UTImportedTypeDeclarations: [
        {
          UTTypeIdentifier: 'org.idpf.epub-container',
          UTTypeDescription: 'EPUB book',
          UTTypeConformsTo: ['public.data'],
          UTTypeTagSpecification: {
            'public.filename-extension': ['epub'],
            'public.mime-type': ['application/epub+zip'],
          },
        },
      ],
      ...(environment === 'development'
        ? {
            NSLocalNetworkUsageDescription:
              'Connect to the development server on your local network.',
            NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
          }
        : {}),
    },
  },
  android: {
    package: androidPackage,
    scheme: androidPackage,
    icon: './assets/icon.png',
    versionCode: 8,
    ...(googleServicesFile ? { googleServicesFile } : {}),
    allowBackup: false,
    permissions: ['com.google.android.gms.permission.AD_ID'],
    blockedPermissions: [
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.SYSTEM_ALERT_WINDOW',
    ],
    intentFilters: [
      ...(oneLink
        ? [
            {
              action: 'VIEW',
              autoVerify: true,
              category: ['DEFAULT', 'BROWSABLE'],
              data: [{ scheme: 'https', host: oneLink }],
            },
          ]
        : []),
      {
        action: 'VIEW',
        category: ['DEFAULT'],
        data: bookTypes.map((mimeType) => ({ scheme: 'content', mimeType })),
      },
      ...['SEND', 'SEND_MULTIPLE'].map((action) => ({
        action,
        category: ['DEFAULT'],
        data: bookTypes.map((mimeType) => ({ mimeType })),
      })),
    ],
  },
  plugins: [
    './plugins/with-appsflyer',
    ['react-native-appsflyer', { shouldUseStrictMode: false, shouldUsePurchaseConnector: false }],
    './plugins/with-google-signin',
    ['./plugins/with-android-brand', { name: androidName }],
    [
      'expo-notifications',
      {
        mode: environment,
        icon: './assets/notification.png',
        color: '#6148F8',
        defaultChannel: 'account',
      },
    ],
    'expo-document-picker',
    'expo-sqlite',
    'expo-localization',
    'expo-font',
    'expo-sharing',
    'expo-status-bar',
  ],
  extra: {
    apiOrigin: new URL(apiOrigin).origin,
    environment,
    eas: { projectId },
    ...(previewPostHogKey ? { previewPostHogKey } : {}),
  },
};
