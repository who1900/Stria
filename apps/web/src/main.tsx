import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@xyflow/react/dist/style.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import './style.css';
import { TokenMarkets } from './TokenMarket';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <TokenMarkets>
      <App />
    </TokenMarkets>
  </React.StrictMode>,
);
