import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { DesignPage } from './app/pages/DesignPage.js';
import { applyTheme } from './app/theme.js';
import './design-system/base.css';
import './design-system/tokens.css';
import { registerDesignSystem } from './design-system/index.js';
import './i18n/index.js';

registerDesignSystem();
applyTheme();

const router = createBrowserRouter([{ path: '/design', Component: DesignPage }]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
