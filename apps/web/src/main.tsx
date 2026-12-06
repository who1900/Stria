import { App as Investigation } from './App';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { startActivity } from './activity';
import '@xyflow/react/dist/style.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import './style.css';

const admin = /^\/admin\/?$/.test(location.pathname);
if (!admin) startActivity();
const App = admin
  ? React.lazy(() => import('./Admin').then((m) => ({ default: m.Admin })))
  : Investigation;
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={null}>
      <App />
    </React.Suspense>
  </React.StrictMode>,
);
