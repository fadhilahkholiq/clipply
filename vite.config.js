import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

/**
 * Expose `h264-mp4-encoder.web.js` (UMD/IIFE browser bundle) as a clean ES module
 * so `mp4-export.worker.js` can lazy-import it without eval or Node built-ins.
 */
function h264Mp4EncoderEsmPlugin() {
  return {
    name: 'h264-mp4-encoder-esm',
    transform(code, id) {
      if (id.replace(/\\/g, '/').endsWith('h264-mp4-encoder/embuild/dist/h264-mp4-encoder.web.js')) {
        return {
          code: `${code}\nexport const createH264MP4Encoder = HME.createH264MP4Encoder;\nexport default HME;\n`,
          map: null,
        };
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), h264Mp4EncoderEsmPlugin()],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['gifski-wasm', 'h264-mp4-encoder'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
});
