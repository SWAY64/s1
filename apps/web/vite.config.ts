import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Auto-Fill reads screenshots on the device, with no outside service. Its
// reader (Tesseract) and English data are served from S1 itself at /ocr/,
// never from a CDN, so nothing is fetched from or sent anywhere else.
const req = createRequire(import.meta.url);
const pkg = (name: string) => dirname(req.resolve(`${name}/package.json`));
const OCR: Record<string, () => string> = {
  'worker.min.js': () => join(pkg('tesseract.js'), 'dist/worker.min.js'),
  'tesseract-core-relaxedsimd-lstm.wasm.js': () => join(pkg('tesseract.js-core'), 'tesseract-core-relaxedsimd-lstm.wasm.js'),
  'tesseract-core-simd-lstm.wasm.js': () => join(pkg('tesseract.js-core'), 'tesseract-core-simd-lstm.wasm.js'),
  'tesseract-core-lstm.wasm.js': () => join(pkg('tesseract.js-core'), 'tesseract-core-lstm.wasm.js'),
  'eng.traineddata.gz': () => join(pkg('@tesseract.js-data/eng'), '4.0.0_best_int/eng.traineddata.gz'),
};
function ocrFiles(): Plugin {
  return {
    name: 's1-ocr-files',
    configureServer(server) {
      server.middlewares.use((rq, rs, next) => {
        const name = rq.url?.match(/^\/ocr\/([\w.-]+)$/)?.[1];
        if (!name || !OCR[name]) return next();
        rs.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
        rs.end(readFileSync(OCR[name]()));
      });
    },
    generateBundle() {
      for (const [name, at] of Object.entries(OCR)) this.emitFile({ type: 'asset', fileName: `ocr/${name}`, source: readFileSync(at()) });
    },
  };
}

// The web app talks to the API through /api on the same origin (no CORS needed).
export default defineConfig({
  plugins: [react(), ocrFiles()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:4000', changeOrigin: false } },
  },
});
