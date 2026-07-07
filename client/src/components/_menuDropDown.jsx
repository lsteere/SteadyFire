// ============================================================================
// menuDropDown.jsx — Reusable dropdown component
// ============================================================================

import { useRef, useEffect } from 'react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';

export default function MenuDropDown({ label, trigger, isOpen, onToggle, onClose, align = 'left', active = false, style, children }) {
    const wrapRef = useRef(null);
    useBodyScrollLock(isOpen);

    useEffect(() => {
        if (!isOpen) return;
        function handleDown(e) {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) onClose();
        }
        document.addEventListener('pointerdown', handleDown);
        return () => document.removeEventListener('pointerdown', handleDown);
    }, [isOpen, onClose]);

    return (
        <div className="drawer-wrap" style={style} ref={wrapRef}>
            {trigger
                ? <span onClick={onToggle}>{trigger}</span>
                : (
                    <button
                        className={`drawer-toggle${active ? ' active' : ''}`}
                        onClick={onToggle}
                    >
                        {label}
                        <span className={`drawer-arrow${isOpen ? ' open' : ''}`}>▾</span>
                    </button>
                )
            }
            <div
                className={`drawer-panel drawer-panel--${align}${isOpen ? ' open' : ''}`}
                onWheel={e => e.stopPropagation()}
                onTouchMove={e => e.stopPropagation()}
            >
                {children}
            </div>
        </div>
    );
}
