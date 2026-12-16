import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { DEFAULT_THEMES, THEME_SEASON } from './src/ui/themeDefaults.ts';

export default defineConfig({
  plugins: [
    react(),
    // The first-paint script in index.html uses the same default list and season as theme.ts.
    {
      name: 'tilewise-default-themes',
      transformIndexHtml: (html: string) => html.replace('__DEFAULT_THEMES__', JSON.stringify(DEFAULT_THEMES)).replace('__THEME_SEASON__', JSON.stringify(THEME_SEASON)),
    },
  ],
  test: {
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60000,
  },
} as any);
