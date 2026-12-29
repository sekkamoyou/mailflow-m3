import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { captureAndroidLogin } from './utils/androidLogin.js';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import './index.css';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import 'material-symbols/outlined.css';
import './material/tokens.css';
import './material/controls.css';
import './material/shell.css';
import './material/auth.css';
import { i18nReady } from './i18n.js';
import './plugins/index.js'; // register bundled plugins' UI slots before first paint

captureAndroidLogin();

// Compatibility mouse events after a tap must not restore hover feedback.
const trackPointer = event => {
  document.documentElement.toggleAttribute('data-touch-input', event.pointerType === 'touch');
};
document.addEventListener('pointerdown', trackPointer, { capture: true, passive: true });
document.addEventListener('pointermove', trackPointer, { capture: true, passive: true });

// ErrorBoundary sits outside the router: a throw during routing or in any screen below it
// would otherwise unmount everything and leave a blank page with no explanation (#441).
// Drawn once the starting language is in (i18n.js): at once for English, a moment for another.
i18nReady.catch(() => {}).then(() => {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <ErrorBoundary>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ErrorBoundary>
    </React.StrictMode>
  );
});
