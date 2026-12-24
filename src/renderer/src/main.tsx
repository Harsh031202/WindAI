import './frameRate';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initTauriBridge } from '../tauriBridge';
import App from './App';
import { SettingsApp } from './settings/SettingsApp';
import './index.css';

async function bootstrap() {
  await initTauriBridge();
  const rootEl = document.getElementById('root');
  if (!rootEl) return;
  const isSettingsView =
    new URLSearchParams(window.location.search).get('view') === 'settings';
  createRoot(rootEl).render(
    <StrictMode>{isSettingsView ? <SettingsApp /> : <App />}</StrictMode>,
  );
}

void bootstrap();
