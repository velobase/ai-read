import type { NextConfig } from 'next';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: root,
  turbopack: { root },
  serverExternalPackages: ['pdfjs-dist'],
  outputFileTracingIncludes: { '/*': ['../../node_modules/pdfjs-dist/legacy/build/*.mjs'] },
  experimental: { proxyClientMaxBodySize: '32mb' },
  poweredByHeader: false,
  devIndicators: false,
};

export default nextConfig;
