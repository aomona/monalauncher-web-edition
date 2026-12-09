import { defineConfig, type Plugin } from 'vite';

const COOP_COEP_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

function coiHeadersPlugin(): Plugin {
  return {
    name: 'monalauncher-coi-headers',
    configureServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Cross-Origin-Opener-Policy', COOP_COEP_HEADERS['Cross-Origin-Opener-Policy']);
        res.setHeader('Cross-Origin-Embedder-Policy', COOP_COEP_HEADERS['Cross-Origin-Embedder-Policy']);
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Cross-Origin-Opener-Policy', COOP_COEP_HEADERS['Cross-Origin-Opener-Policy']);
        res.setHeader('Cross-Origin-Embedder-Policy', COOP_COEP_HEADERS['Cross-Origin-Embedder-Policy']);
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [coiHeadersPlugin()],
  server: {
    port: 5173,
    strictPort: false,
    headers: COOP_COEP_HEADERS,
  },
  preview: {
    port: 4173,
    strictPort: false,
    headers: COOP_COEP_HEADERS,
  },
  optimizeDeps: {
    include: ['fast-png', 'jpeg-js', 'opentype.js'],
  },
  worker: {
    format: 'es',
  },
});
