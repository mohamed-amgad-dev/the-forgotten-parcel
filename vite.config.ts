import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          const normalized = id.replace(/\\/g, '/');
          if (!normalized.includes('/node_modules/')) return undefined;
          if (
            normalized.includes('/node_modules/three/') ||
            normalized.includes('/node_modules/three-mesh-bvh/')
          ) {
            return 'three';
          }
          if (
            normalized.includes('/node_modules/postprocessing/') ||
            normalized.includes('/node_modules/n8ao/')
          ) {
            return 'postfx';
          }
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/zustand/')
          ) {
            return 'react';
          }
          if (
            normalized.includes('/node_modules/peerjs/') ||
            normalized.includes('/node_modules/js-binarypack/')
          ) {
            return 'peerjs';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
