const { AndroidConfig, withAndroidManifest, withAppDelegate } = require('expo/config-plugins');

module.exports = function withAppsFlyer(config) {
  withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults).$;
    // AppsFlyer declares allowBackup=true. Keep the app's existing no-backup policy.
    const replace = new Set((app['tools:replace'] || '').split(/,\s*/).filter(Boolean));
    replace.add('android:allowBackup');
    app['tools:replace'] = [...replace].join(',');
    app['android:allowBackup'] = 'false';
    return mod;
  });
  return withAppDelegate(config, (mod) => {
    // Forward only signed OneLink activities. Google callbacks, user documents and
    // other launch options must never enter the attribution SDK.
    const host = config.extra.oneLink;
    const delegate = mod.modResults;
    delegate.contents = delegate.contents
      .replace(/^ *AppsFlyerAttribution\.shared\.(handleOpen|handleLaunchOptions)\(.*\)\s*$/gm, '')
      .replace(/^ *AppsFlyerAttribution\.shared\.continueUserActivity\(.*\)\s*$/gm, (line) =>
        host
          ? '    if userActivity.webpageURL?.host?.lowercased() == "' +
            host +
            '" {\n  ' +
            line +
            '\n    }'
          : '',
      );
    return mod;
  });
};
