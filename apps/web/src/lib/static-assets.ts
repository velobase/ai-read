import { PUBLIC_ASSET_ORIGIN } from '../../../../api-client/public-assets.ts';

export const staticAssetPrefix = process.env.NODE_ENV === 'production' ? PUBLIC_ASSET_ORIGIN : '';

export function configurePdfAssets(pdfjs: typeof import('pdfjs-dist')) {
  const base = staticAssetPrefix ? `${staticAssetPrefix}/pdfjs/${pdfjs.version}/` : '/pdfjs/';
  // PDF.js wraps cross-origin module workers in a same-origin blob.
  pdfjs.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.mjs`;
  return {
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
  };
}
