import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App.tsx';
import './ui/styles.css';
import * as engine from './engine/index.ts';
import { applyTheme } from './ui/theme.ts';

if (import.meta.env.DEV) (window as any).__engine = engine;
// index.html already set the theme before the first paint; this also matches the theme-color to it.
applyTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
