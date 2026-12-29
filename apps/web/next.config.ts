import { withWorkflow } from 'workflow/next';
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
  serverExternalPackages: ['pdfjs-dist', 'ai', '@ai-sdk/otel', '@workflow/world-postgres'],
  outputFileTracingIncludes: {
    '/*': [
      '../../node_modules/pdfjs-dist/legacy/build/*.mjs',
      '../../node_modules/@workflow/world-postgres/src/drizzle/migrations/**/*',
    ],
  },
  experimental: { proxyClientMaxBodySize: '32mb' },
  poweredByHeader: false,
  devIndicators: false,
};

process.env.WORKFLOW_TARGET_WORLD = '@workflow/world-postgres';
export default withWorkflow(nextConfig);
