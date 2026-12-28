import path from 'node:path';
import { hybridExperiment } from './scripts/hybrid-experiment-vite.ts';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [hybridExperiment(import.meta.dirname), react(), tailwindcss()],
  resolve: {
    alias: {
      '@core': path.resolve(import.meta.dirname, 'src/core'),
      '@shared': path.resolve(import.meta.dirname, 'src/shared'),
      '@plugins': path.resolve(import.meta.dirname, 'src/plugins'),
    },
  },
  server: {
    port: Number(process.env.FILELANE_DEV_PORT || 5173),
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    restoreMocks: true,
  },
});
