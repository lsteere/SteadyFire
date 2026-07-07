// ============================================================================
// toast.jsx
// ============================================================================

import styles from './_toast.module.css';

export default function Toast({ message, visible }) {
    return (
        <div className={`${styles.toast} ${visible ? ` ${styles.show}` : ''}`}>
            {message}
        </div>
    );
}
