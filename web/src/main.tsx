import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { ApiError } from './app/api.js';
import './app/app.css';
import { router } from './app/router.js';
import { applyTheme } from './app/theme.js';
import './design-system/base.css';
import './design-system/tokens.css';
import { registerDesignSystem } from './design-system/index.js';
import './i18n/index.js';

registerDesignSystem();
applyTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Don't hammer the API on auth errors; retry network blips briefly.
      retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
      refetchOnWindowFocus: false,
    },
  },
});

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
