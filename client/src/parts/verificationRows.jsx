// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// verificationRows.jsx — the State verification switch, one row per service
// ============================================================================
// Confirm a command actually changed the device's state, not just that it was
// accepted. Opt-in per service (locks, above all) — which services may is
// canVerifyState. Drawn by a device page's Service Settings and by a kit's
// settings for its members (design/Kit_Types_Design.md §11), so the switch is
// one thing in both. With more than one row, each names its service.
//
// Props:
//   services  — the services to offer (already filtered by canVerifyState)
//   onChange  — (svc, on) → saves it
//   label     — names a row when there are several (a kit passes
//               kitMemberLabel: inside the kit, a member's own name)
// ============================================================================

import { serviceLabel } from '../utils/labels.js';
import { useT } from '../context/I18nContext.jsx';

export default function VerificationRows({ services, onChange, label = serviceLabel }) {
    const { t } = useT();
    return (services || []).map((svc, i) => (
        <div key={`verify-${svc.endpoint_cid}`}>
            {i > 0 && <div className="drawer-divider" />}
            <label className="drawer-item drawer-item--spread">
                <span className="dim">{services.length > 1
                    ? `${t('detail.state_verification')} · ${label(svc)}`
                    : t('detail.state_verification')}</span>
                <span className="toggle-switch">
                    <input
                        type="checkbox"
                        checked={svc.state_verification === true}
                        onChange={e => onChange(svc, e.target.checked)}
                    />
                    <span className="toggle-slider" />
                </span>
            </label>
        </div>
    ));
}
