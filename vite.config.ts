import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { DEFAULT_THEMES, THEME_SEASON } from './src/ui/themeDefaults.ts';

/** Text files the host serves compressed (server/app.ts picks .br or .gz by Accept-Encoding). */
const COMPRESS = /\.(html|js|css|svg|json)$/;

export default defineConfig({
  plugins: [
    react(),
    // The first-paint script in index.html uses the same default list and season as theme.ts.
    {
      name: 'tilewise-default-themes',
      transformIndexHtml: (html: string) => html.replace('__DEFAULT_THEMES__', JSON.stringify(DEFAULT_THEMES)).replace('__THEME_SEASON__', JSON.stringify(THEME_SEASON)),
    },
    // Brotli and gzip copies next to every text file of the build, so the host never compresses while serving.
    {
      name: 'tilewise-precompress',
      apply: 'build',
      writeBundle(options: { dir?: string }, bundle: Record<string, { type: string; code?: string; source?: string | Uint8Array }>) {
        const dir = options.dir ?? 'dist';
        for (const [file, out] of Object.entries(bundle)) {
          if (!COMPRESS.test(file)) continue;
          const data = Buffer.from(out.type === 'chunk' ? out.code! : out.source!);
          const br = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
          if (br.length < data.length) writeFileSync(join(dir, `${file}.br`), br);
          const gz = gzipSync(data, { level: 9 });
          if (gz.length < data.length) writeFileSync(join(dir, `${file}.gz`), gz);
        }
      },
    },
  ],
  test: {
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60000,
  },
} as any);
