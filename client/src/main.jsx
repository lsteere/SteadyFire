import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import { I18nProvider } from './context/I18nContext.jsx';
import { applyIconSizeVars } from './utils/Icons.jsx';

// Mirror the icon-size constants (Icons.jsx) into CSS custom properties before
// first paint, so CSS-sized icons and JS `size`-prop icons share one source of
// truth and can't drift.
applyIconSizeVars();

// I18nProvider wraps everything (including the login screen, which renders
// before App's other providers) so useT() is available app-wide.
createRoot(document.getElementById('root')).render(
    <I18nProvider>
        <App />
    </I18nProvider>
);
