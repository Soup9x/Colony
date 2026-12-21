import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import './app/app.css';
import { translateDesignSystem } from './app/designSystemStrings.js';
import { makeQueryClient } from './app/queryClient.js';
import { router } from './app/router.js';
import { applyTheme } from './app/theme.js';
import './design-system/base.css';
import './design-system/tokens.css';
import './fonts.js';
import { registerDesignSystem } from './design-system/index.js';
import i18n from './i18n/index.js';

registerDesignSystem();
translateDesignSystem(i18n);
applyTheme();

const queryClient = makeQueryClient();

// Installable PWA. Browsers only allow service workers on HTTPS or localhost, so on a
// plain-HTTP LAN address this is skipped and Colony works as a normal web page.
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {});
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
