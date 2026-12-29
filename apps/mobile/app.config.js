// Native builds receive only these public, explicitly selected values.
const { projectId, owner, slug, androidPackage } = require('../../expo-project.json');
const environment = process.env.BYPAGE_MOBILE_ENV || 'development';
if (!['development', 'production'].includes(environment))
  throw new Error('Invalid BYPAGE_MOBILE_ENV');
const { androidName } = require('./brand.json');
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
const previewPostHogKey = (androidPreview
  ? process.env.BYPAGE_ANDROID_POSTHOG_KEY
  : process.env.BYPAGE_TF_POSTHOG_KEY
)?.trim();
if (androidPreview && (environment !== 'production' || !previewPostHogKey))
  throw new Error('Android preview requires production services and BYPAGE_ANDROID_POSTHOG_KEY');
if (previewPostHogKey && !/^phc_[a-zA-Z0-9_-]+$/.test(previewPostHogKey))
  throw new Error('Expected a public PostHog project token');

module.exports = {
  name: 'LeafRead',
  slug,
  owner,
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
    en: { ios: { CFBundleDisplayName: 'LeafRead' }, android: { app_name: androidName } },
    'zh-Hans': { ios: { CFBundleDisplayName: '叶子阅读' }, android: { app_name: androidName } },
    'zh-Hant': { ios: { CFBundleDisplayName: '葉子閱讀' }, android: { app_name: androidName } },
  },
  scheme: 'bypage',
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  ios: {
    scheme: 'com.googleusercontent.apps.921480483661-3jcm4s70ugvgpbsntqjn3tu7f87e0ku2',
    bundleIdentifier: 'com.velobase.bypage',
    usesAppleSignIn: true,
    entitlements: {
      'com.apple.developer.applesignin': ['Default'],
      'aps-environment': environment,
    },
    buildNumber: '1',
    supportsTablet: true,
    privacyManifests: {
      NSPrivacyTracking: false,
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
    icon: './assets/lif.png',
    versionCode: 8,
    ...(googleServicesFile ? { googleServicesFile } : {}),
    allowBackup: false,
    blockedPermissions: [
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.SYSTEM_ALERT_WINDOW',
    ],
    intentFilters: [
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
