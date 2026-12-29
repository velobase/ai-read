const {
  AndroidConfig,
  withAndroidStyles,
  withDangerousMod,
  withStringsXml,
} = require('@expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');

// The iOS name and icon stay attached to the original Expo project.
module.exports = function withAndroidBrand(config, { name }) {
  config = withStringsXml(config, (android) => {
    android.modResults = AndroidConfig.Strings.setStringItem(
      [AndroidConfig.Resources.buildResourceItem({ name: 'app_name', value: name })],
      android.modResults,
    );
    return android;
  });
  config = withAndroidStyles(config, (android) => {
    const splash = android.modResults.resources.style.find(
      (style) => style.$.name === 'Theme.App.SplashScreen',
    );
    const background = splash?.item?.find((entry) => entry.$.name === 'android:windowBackground');
    if (background) background._ = '@drawable/lif_launch';
    return android;
  });
  return withDangerousMod(config, [
    'android',
    async (android) => {
      const res = path.join(android.modRequest.platformProjectRoot, 'app/src/main/res/drawable');
      await fs.mkdir(res, { recursive: true });
      await fs.writeFile(
        path.join(res, 'lif_launch.xml'),
        `<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@android:color/white"/>
  <item android:width="108dp" android:height="108dp" android:gravity="center" android:drawable="@mipmap/ic_launcher"/>
</layer-list>
`,
      );
      return android;
    },
  ]);
};
