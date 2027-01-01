import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './letforge/theme/tokens.css';
import './letforge/theme/base.css';
import './index.css';
import { LetforgeProvider, ToastProvider } from './letforge';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LetforgeProvider initial={{ preset: 'minimal', mode: 'light' }}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </LetforgeProvider>
  </StrictMode>
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  });
}
