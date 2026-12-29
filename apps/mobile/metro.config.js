const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders = ['api-client', 'reading'].map((name) => path.resolve(__dirname, '../..', name));
// The web host uses a different React version. Resolve native dependencies here.
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')];
module.exports = config;
