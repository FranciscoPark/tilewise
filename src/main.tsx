import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App.tsx';
import './ui/styles.css';
import * as engine from './engine/index.ts';
import { applyTheme } from './ui/theme.ts';
import { applyA11y, setA11y } from './ui/a11y.ts';

if (import.meta.env.DEV) (window as any).__engine = engine;
// Dev-only: lets the browser test script switch the accessibility settings without the menu.
if (import.meta.env.DEV) (window as any).__a11y = { set: setA11y };
// index.html already set the theme before the first paint; this also matches the theme-color to it.
applyTheme();
applyA11y();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
