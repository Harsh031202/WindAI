import { resolve } from 'node:path';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function copySqlWasmPlugin() {
  return {
    name: 'copy-sql-wasm',
    closeBundle() {
      const src = resolve(__dirname, 'node_modules/sql.js/dist/sql-wasm.wasm');
      const outDir = resolve(__dirname, 'out/main');
      if (existsSync(src)) {
        mkdirSync(outDir, { recursive: true });
        copyFileSync(src, resolve(outDir, 'sql-wasm.wasm'));
      }
    },
  };
}

export default defineConfig({
  main: {
    build: {
      externalizeDeps: {
        exclude: [],
      },
    },
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
      },
    },
    plugins: [copySqlWasmPlugin()],
  },
  preload: {
    build: {
      isolatedEntries: true,
      externalizeDeps: false,
    },
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
      },
    },
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve(__dirname, 'src/renderer/src'),
        '@shared': resolve(__dirname, 'src/shared'),
      },
    },
    plugins: [react(), tailwindcss()],
  },
});
