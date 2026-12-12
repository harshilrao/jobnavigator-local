import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig(({ mode }) => {
  const { WEB_ORIGIN } = loadEnv(mode, path.resolve(__dirname, '../..'), 'WEB_ORIGIN');

  return {
    plugins: [react()],
    resolve: {
      alias: { '@': path.resolve(__dirname, './src') },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      allowedHosts: WEB_ORIGIN ? [new URL(WEB_ORIGIN).hostname] : [],
      proxy: {
        '/api': { target: 'http://127.0.0.1:3000', changeOrigin: true },
      },
    },
  };
});
