import { IconThemeProvider } from './shared/iconTheme';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QuickLookWindow } from '@core/shell';
import { App } from './App';
import './index.css';
import './plugins/ui-theme/theme-radius.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element in index.html');
}

const params = new URLSearchParams(window.location.search);
const isQuickLook = params.get('window') === 'quicklook';

createRoot(rootElement).render(
  <StrictMode><IconThemeProvider>{isQuickLook ? <QuickLookWindow /> : <App />}</IconThemeProvider></StrictMode>,
);
