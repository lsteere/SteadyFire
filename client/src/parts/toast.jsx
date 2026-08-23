// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// toast.jsx
// ============================================================================
// The app's one transient bar. `sticky` holds it open indefinitely for work
// whose end is not on a clock — a routine run is acked on COMPLETION, so a
// routine carrying a delay action holds its "Running…" for as long as it runs.
// A sticky toast is therefore the only one that can outlive its own reason,
// which is why it is also the only one that takes a tap to dismiss.
// ============================================================================

import { useT } from '../context/I18nContext.jsx';
import styles from './toast.module.css';

export default function Toast({ message, visible, sticky = false, onDismiss }) {
    const { t } = useT();

    return (
        <div
            className={`${styles.toast}${visible ? ` ${styles.show}` : ''}${sticky ? ` ${styles.sticky}` : ''}`}
            onClick={sticky ? onDismiss : undefined}
        >
            {message}
            {sticky && <span className={styles.dismiss}>{t('toast.dismiss')}</span>}
        </div>
    );
}
