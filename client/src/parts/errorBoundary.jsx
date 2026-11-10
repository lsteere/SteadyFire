// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// errorBoundary.jsx
// ============================================================================
// The app's only crash screen. React unmounts the whole tree when a render
// throws and nothing catches it, so before this existed a single bad component
// produced a BLACK SCREEN with a dead back button — no message, no way out, and
// nothing to report but "it went black".
//
// ⚠ On a phone that is close to undiagnosable: there is no console to open, so
// the error has to be readable ON THE SCREEN. That is the whole point of this
// file. It shows the message and the component stack, and offers to copy them,
// because the person who hits the crash is usually not sitting at a keyboard.
//
// The crash is also queued for the server's log (crashReports.js) and sent
// once the app is back — Reload below is what usually brings it back.
//
// It also restores a way out. A crashed page used to trap the user (the nav
// stack is gone along with everything else), so Reload is offered as the one
// action that always works.
//
// Only a class component can catch a render error — there is no hook for it —
// which is why this is the one class component in the client.
//
// i18n: the strings come through `t` like everywhere else, but every call
// carries an English default. This screen renders when something is already
// broken, so it must not be the second thing to fail.
// ============================================================================

import { Component } from 'react';
import { useT } from '../context/I18nContext.jsx';
import { copyText } from '../utils/clipboard.js';
import { queueCrash } from '../utils/crashReports.js';

class Boundary extends Component {
    constructor(props) {
        super(props);
        this.state = { error: null, stack: null };
    }

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error, info) {
        this.setState({ stack: info?.componentStack ?? null });
        // Still log it: on a desktop the console remains the richer view.
        console.error('[ErrorBoundary]', error, info?.componentStack);
        queueCrash('crash', error, { component_stack: info?.componentStack });
    }

    render() {
        const { error, stack } = this.state;
        if (!error) return this.props.children;

        const { t } = this.props;
        // t() falls back to English then to the key itself, so a missing key can
        // never blank this screen — but pass the literal anyway.
        const say = (key, literal) => { const s = t(key); return s === key ? literal : s; };
        const details = `${error?.message || String(error)}\n\n${stack || ''}`.trim();

        return (
            <div className="modal-overlay">
                <div className="modal">
                    <h2 className="font-xl text-danger">
                        {say('crash.title', 'Something broke on this screen')}
                    </h2>
                    <p className="font-sm dim">
                        {say('crash.body', 'The screen you were on hit an error and could not finish drawing. Reloading will get you back to a working app.')}
                    </p>

                    {/* The message is the useful half; the stack says which component.
                        Both scroll inside their own box so a long stack cannot push
                        the buttons off the screen or the page off its right edge. */}
                    <pre className="font-sm mt-md"
                         style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
                                  maxHeight: '40vh', overflow: 'auto',
                                  background: 'var(--surface2)', padding: 'var(--space-sm)',
                                  borderRadius: 'var(--radius-sm)' }}>
                        {details}
                    </pre>

                    <div className="row gap-sm mt-md">
                        <button className="btn btn-primary" onClick={() => window.location.reload()}>
                            {say('crash.reload', 'Reload')}
                        </button>
                        <button className="btn btn-secondary"
                            onClick={() => copyText(details)}>
                            {say('crash.copy', 'Copy details')}
                        </button>
                    </div>
                </div>
            </div>
        );
    }
}

// Functional shell so the class can use the app's translator without a hook.
export default function ErrorBoundary({ children }) {
    const { t } = useT();
    return <Boundary t={t}>{children}</Boundary>;
}

// ----------------------------------------------------------------------------
// FallbackBoundary — a boundary that SWALLOWS the crash and renders `fallback`
// in place of its children, instead of taking over the screen.
//
// ★ The crash screen above is right for a page and wrong for a widget. A custom
// control in controls/ renders N-per-page on a device list, and it is the most
// geometric, least-tested code in the client — a single bad attribute shape in
// one leaf must not blank the whole app. Wrapped here, that leaf degrades to its
// generic icon and the other twenty keep working.
//
// Deliberately NOT a general-purpose retry: state is not reset when props
// change, because a control that threw once on this service's data will throw
// again on the same data, and a boundary that keeps re-rendering it is an
// infinite loop. A remount (navigating away and back) is the reset.
//
// Lives here because "only a class component can catch a render error" is a fact
// worth knowing in exactly one file.
// ----------------------------------------------------------------------------
export class FallbackBoundary extends Component {
    constructor(props) {
        super(props);
        this.state = { failed: false };
    }

    static getDerivedStateFromError() {
        return { failed: true };
    }

    componentDidCatch(error, info) {
        // The user sees the fallback and nothing else, so the console is the
        // only record this happened — say WHICH widget, or it is unfindable.
        console.error(`[FallbackBoundary${this.props.label ? ' ' + this.props.label : ''}]`,
            error, info?.componentStack);
        queueCrash('widget', error, { component_stack: info?.componentStack, label: this.props.label });
    }

    render() {
        return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
    }
}
