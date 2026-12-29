import type { MetadataRoute } from 'next';
import { staticAssetPrefix } from '@/lib/static-assets';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'ByPage · 逐页',
    short_name: 'ByPage',
    start_url: '/',
    display: 'standalone',
    background_color: '#f5f5f7',
    theme_color: '#f5f5f7',
    icons: [{ src: `${staticAssetPrefix}/favicon.svg`, sizes: 'any', type: 'image/svg+xml' }],
  };
}
