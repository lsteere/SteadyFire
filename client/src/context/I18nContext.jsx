// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// I18nContext.js
// ============================================================================
// Provides translation to any component in the tree. UI text lives in data
// (src/i18n/<lang>.json), not in code — the same "no hardcoded values" rule
// the server applies to its *_dict tables.
//
// Value shape:
//   t(key, vars)   — look up key for the active language; interpolate {tokens};
//                    auto-selects "<key>_plural" when vars.count !== 1.
//                    Falls back: active lang → English → the raw key.
//                    {brand} and {prefix} need no vars — see FREE_TOKENS.
//   tError(err)    — translate a thrown/rejected error by its .code
//                    (error.<CODE>), falling back to err.message then a
//                    generic message. This is the server→client i18n path:
//                    the server sends a stable CODE, the client renders text.
//   lang           — active language code ("en", "es", …)
//   changeLang(c)  — switch language; persists to localStorage
//   LANGUAGES      — [{ code, label }] for a picker
//
// Usage:
//   Provider — wrap the whole app in main.jsx (must sit above the login
//              screen, which renders before the other providers)
//   Consumer — call useT() inside any component

import { createContext, useContext, useState, useCallback } from 'react';
import en from '../i18n/en.json';
import es from '../i18n/es.json';
import { NAME, PREFIX } from '../../../shared/Brand.js';
import { loadString, saveString } from '../utils/localPrefs.js';

// Tokens every string may use without its call site passing anything. The
// strings that mention the product name or the install path are scattered
// (disclaimer, emails, version lines, copy-paste shell hints) and any one call
// site forgetting would render an empty word mid-sentence — or, worse, a shell
// command with a hole in the path. An explicit vars.<token> still wins, so
// these are defaults, not locks.
const FREE_TOKENS = { brand: NAME, prefix: PREFIX };

// UPPERCASE memory map — loaded once at startup, never re-fetched (mirrors the
// server's dictionary-in-memory rule).
const DICTIONARIES = { en, es };

export const LANGUAGES = [
    { code: 'en', label: 'English' },
    { code: 'es', label: 'Español' },
];

const I18nContext = createContext(null);

// Guarded read: this provider sits OUTSIDE the ErrorBoundary (so the crash
// screen can be translated), so a throw here is a blank page.
function detectInitialLang() {
    const saved = loadString('lang');
    if (saved && DICTIONARIES[saved]) return saved;
    const browser = (navigator.language || 'en').split('-')[0];
    return DICTIONARIES[browser] ? browser : 'en';
}

export function I18nProvider({ children }) {
    const [lang, setLang] = useState(detectInitialLang);

    const dict = DICTIONARIES[lang] || DICTIONARIES.en;

    const t = useCallback((key, vars = {}) => {
        // Pluralization: fall to "<key>_plural" when count is present and != 1.
        const realKey = (vars.count !== undefined && vars.count !== 1 && dict[key + '_plural'])
            ? key + '_plural'
            : key;
        const str = dict[realKey] ?? DICTIONARIES.en[realKey] ?? key;
        // Interpolation: replace {token} with vars.token, falling back to the
        // free tokens above before giving up and rendering nothing.
        return str.replace(/\{(\w+)\}/g, (_, name) => (
            vars[name] ?? FREE_TOKENS[name] ?? ''
        ));
    }, [dict]);

    const tError = useCallback((err) => {
        const code = err && err.code;
        if (code && (dict['error.' + code] || DICTIONARIES.en['error.' + code])) {
            return t('error.' + code);
        }
        return (err && err.message) || t('error.generic');
    }, [dict, t]);

    const changeLang = useCallback((code) => {
        if (!DICTIONARIES[code]) return;
        saveString('lang', code);
        setLang(code);
    }, []);

    return (
        <I18nContext.Provider value={{ t, tError, lang, changeLang, LANGUAGES }}>
            {children}
        </I18nContext.Provider>
    );
}

export function useT() {
    const ctx = useContext(I18nContext);
    if (!ctx) throw new Error('useT must be used within I18nProvider');
    return ctx;
}
