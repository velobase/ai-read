import type { NextConfig } from 'next';
import path from 'node:path';
import { staticAssetPrefix } from './src/lib/static-assets.ts';

const root = path.resolve(__dirname, '../..');

const nextConfig: NextConfig = {
  assetPrefix: staticAssetPrefix,
  crossOrigin: staticAssetPrefix ? 'anonymous' : undefined,
  output: 'standalone',
  outputFileTracingRoot: root,
  turbopack: { root },
  serverExternalPackages: [
    'pdfjs-dist',
    '@earendil-works/pi-durable',
    '@earendil-works/pi-ai',
    '@earendil-works/chord',
    'chord-postgres',
  ],
  outputFileTracingIncludes: { '/*': ['../../node_modules/pdfjs-dist/legacy/build/*.mjs'] },
  experimental: { proxyClientMaxBodySize: '32mb' },
  poweredByHeader: false,
  devIndicators: false,
};

export default nextConfig;
