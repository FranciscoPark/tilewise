import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { DEFAULT_THEMES } from './src/ui/themeDefaults.ts';

export default defineConfig({
  plugins: [
    react(),
    // The first-paint script in index.html picks the default theme from the same list as theme.ts.
    { name: 'tilewise-default-themes', transformIndexHtml: (html: string) => html.replace('__DEFAULT_THEMES__', JSON.stringify(DEFAULT_THEMES)) },
  ],
  test: {
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60000,
  },
} as any);
