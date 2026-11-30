import { cpSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Controller and hand models the scene serves itself. The SDK would otherwise fetch them from a public
// CDN at run time; a library server should work without the internet (and its CSP forbids it).
const PROFILES = [
  'meta-quest-touch-plus',
  'meta-quest-touch-plus-v2',
  'meta-quest-touch-pro',
  'oculus-touch-v3',
  'pico-4',
  'generic-hand',
];
const CDN = 'https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0/dist/profiles';
const OUT = resolve(import.meta.dirname, '../cps/static/xr');

function localInputProfiles() {
  return {
    name: 'local-input-profiles',
    transform(code, id) {
      if (id.includes('input-profiles') && code.includes(CDN)) {
        // chunks live in <out>/chunks, the models in <out>/profiles
        return code.replace(`'${CDN}'`, `new URL('../profiles', import.meta.url).href`);
      }
      return null;
    },
    closeBundle() {
      const source = resolve(import.meta.dirname, 'node_modules/@webxr-input-profiles/assets/dist/profiles');
      mkdirSync(resolve(OUT, 'profiles'), { recursive: true });
      for (const profile of PROFILES) {
        cpSync(resolve(source, profile), resolve(OUT, 'profiles', profile), { recursive: true });
      }
    },
  };
}

// The scene is built into Calibre-Web's static folder, so the server needs no Node at run time:
// `npm run build`, then reload /library3d.
export default defineConfig({
  base: './',
  plugins: [localInputProfiles()],
  build: {
    outDir: OUT,
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    // no preload helper in the entry file: chunks must never import the entry back (see src/entry.js)
    modulePreload: false,
    chunkSizeWarningLimit: 8000,
    rollupOptions: {
      input: 'src/entry.js',
      output: {
        entryFileNames: 'library3d.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
