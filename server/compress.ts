/** Text files the build writes .br and .gz copies of (vite.config.ts) and the host serves compressed (server/app.ts). */
export const COMPRESSIBLE = ['.html', '.js', '.css', '.svg', '.json'] as const;

export const isCompressible = (file: string) => COMPRESSIBLE.some((ext) => file.endsWith(ext));
