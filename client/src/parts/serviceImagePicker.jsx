// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _serviceImagePicker.jsx
// ============================================================================
// Bottom sheet picker for service image selection. Displays available image
// pairs (hot/cold variants) with previews. Allows selecting an image or
// clearing the override.

import { useState, useEffect } from 'react';
import { getServiceImageChoices } from '../utils/Icons.jsx';
import BottomSheet from './bottomSheet.jsx';
import styles from './serviceImagePicker.module.css';

export default function ServiceImagePicker({
    open,
    currentImage,
    defaultImage = null,
    defaultLabel = 'Default',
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

    // The default's own artwork, looked up among the scanned choices rather than
    // built into a URL — a type whose image file is missing then shows no preview
    // instead of a broken one.
    const defaultChoice = defaultImage ? choices.find(c => c.name === defaultImage) : null;

    return (
        <BottomSheet open={open} onClose={onClose} title="Service Image">
            <div className={styles.container}>
                {/* Default option — clears the override. Its label names what
                    the default IS at this level (a device type's image, or a
                    name-based lookup for the type itself), and it previews the
                    artwork that would take over, so "Default" is not a blind
                    choice next to rows that all show their picture. */}
                <div
                    className={`${styles.row} ${!currentImage ? styles.selected : ''}`}
                    onClick={handleClear}
                >
                    <div className={styles.rowLabel}>{defaultLabel}</div>
                    {defaultChoice && (
                        <div className="row">
                            <img
                                src={defaultChoice.coldUrl}
                                alt={`${defaultChoice.name} (cold)`}
                                className={styles.previewImg}
                                title="Cold variant"
                            />
                            <img
                                src={defaultChoice.hotUrl}
                                alt={`${defaultChoice.name} (hot)`}
                                className={styles.previewImg}
                                title="Hot variant"
                            />
                        </div>
                    )}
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
                            <div className="row">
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
        </BottomSheet>
    );
}
