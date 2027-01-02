// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sectionDisclaimer.jsx
// ============================================================================
// The disclaimer's sections, in one place. Two pages show them: the one a new
// user must accept before reaching the app (pageDisclaimer.jsx), and Terms of
// Use (pageTerms.jsx), where anyone can read them again afterwards. Both read
// this list, so the text a person accepted is the text they can come back to.
//
// Keep the copy in sync with /DISCLAIMER.md at the repo root. The helper section
// is also, word for word, in the helper itself (helper/android,
// res/raw*/disclaimer.txt); its install page (pageHelperInstall.jsx) reads it here.

import TextSections from './sectionText.jsx';

const SECTIONS = [
    'disclaimer.section_warranty',
    'disclaimer.section_safety',
    'disclaimer.section_availability',
    'disclaimer.section_release',
    'disclaimer.section_helper',
    'disclaimer.section_liability',
    'disclaimer.section_responsibility',
];

export default function DisclaimerSections() {
    return <TextSections keys={SECTIONS} />;
}
