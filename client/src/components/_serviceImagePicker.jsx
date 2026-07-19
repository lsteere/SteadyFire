// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _serviceImagePicker.jsx
// ============================================================================
// Bottom sheet picker for service image selection. Displays available image
// pairs (hot/cold variants) with previews. Allows selecting an image or
// clearing the override.

import { useRef, useState, useEffect } from 'react';
import { getServiceImageChoices } from '../utils/Icons.jsx';
import Sheet from './_sheet.jsx';
import styles from './_serviceImagePicker.module.css';

export default function ServiceImagePicker({
    open,
    currentImage,
    onSelect,
    onClose,
}) {
    const [choices, setChoices] = useState([]);

    useEffect(() => {
        setChoices(getServiceImageChoices());
    }, []);

    function handleSelect(imageName) {
        onSelect(imageName);
        onClose();
    }

    function handleClear() {
        onSelect(null);
        onClose();
    }

    return (
        <Sheet open={open} onClose={onClose} title="Service Image">
            <div className={styles.container}>
                {/* Default option */}
                <div
                    className={`${styles.row} ${!currentImage ? styles.selected : ''}`}
                    onClick={handleClear}
                >
                    <div className={styles.rowLabel}>Default (by type)</div>
                    {!currentImage && <span className={styles.check}>✓</span>}
                </div>

                {/* Available images */}
                {choices.map((img) => {
                    const isSelected = img.name === currentImage;
                    return (
                        <div
                            key={img.name}
                            className={`${styles.row} ${isSelected ? styles.selected : ''}`}
                            onClick={() => handleSelect(img.name)}
                        >
                            <div className={styles.rowLabel}>{img.name}</div>
                            <div className={styles.preview}>
                                <img
                                    src={img.coldUrl}
                                    alt={`${img.name} (cold)`}
                                    className={styles.previewImg}
                                    title="Cold variant"
                                />
                                <img
                                    src={img.hotUrl}
                                    alt={`${img.name} (hot)`}
                                    className={styles.previewImg}
                                    title="Hot variant"
                                />
                            </div>
                            {isSelected && <span className={styles.check}>✓</span>}
                        </div>
                    );
                })}
            </div>
        </Sheet>
    );
}
