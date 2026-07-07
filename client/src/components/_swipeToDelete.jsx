// ============================================================================
// _swipeToDelete.jsx
// ============================================================================
// Wraps a single list row so it can be swiped left to delete, revealing a red
// trash background underneath. Reuses the shared useSwipeToDismiss hook so the
// gesture behaves identically to the Notes swipe-delete everywhere it's used.
//
// Props beyond the ones below are spread onto the moving row element, so a
// caller can pass `className`/`style` to keep the row's existing look.

import { useEffect }         from 'react';
import { useSwipeToDismiss } from '../hooks/useSwipeToDismiss.js';
import { DeleteIcon }        from '../utils/Icons.jsx';
import styles                from './_swipeToDelete.module.css';

export default function SwipeToDelete({
    onDelete,
    disabled   = false,
    background = 'var(--surface)',   // opaque colour that covers the red while swiping
    className  = '',
    style,
    children,
    ...rowProps
}) {
    const swipe = useSwipeToDismiss(onDelete);

    // If the row is disabled mid-gesture — e.g. a long-press opens the inline
    // editor while a small left offset already exists — the pointerup that would
    // snap it back never reaches us. Reset so it doesn't return slid-open with a
    // red sliver once re-enabled.
    useEffect(() => { if (disabled) swipe.reset(); }, [disabled]);

    // No gesture when disabled — render the row untouched.
    if (disabled) {
        return <div className={className} style={style} {...rowProps}>{children}</div>;
    }

    return (
        // Clip only while swiping so the row's own overflow (menus, etc.) isn't
        // trapped at rest.
        <div className={styles.wrap} style={{ overflow: swipe.swiping ? 'hidden' : 'visible' }}>
            {swipe.swiping && <div className={styles.deleteBg}><DeleteIcon /></div>}
            <div
                className={className}
                // The opaque background is applied only mid-swipe so the red strip
                // shows in the revealed area, not behind the whole row at rest.
                style={{ ...style, ...swipe.style, ...(swipe.swiping ? { background } : null) }}
                onPointerDown={swipe.onPointerDown}
                onPointerMove={swipe.onPointerMove}
                onPointerUp={swipe.onPointerUp}
                onPointerCancel={swipe.onPointerCancel}
                {...rowProps}
            >
                {children}
            </div>
        </div>
    );
}
