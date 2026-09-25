// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TokenScopeContext.js
// ============================================================================
// Which message tokens resolve where the field being edited will be used.
//
// The {if_…} tokens resolve only on a routine step between an If and its End,
// so the routine editor provides `inIfBlock` around a step's form and every
// MessageInput under it — the Tell Someone message, a Play step's spoken
// message — reads it. A context rather than a prop because those fields sit
// several components down (AskableArg → ArgInput → MessageInput), and a flag
// threaded through each is one more thing each has to remember to pass on.
//
// Default: outside any block, which is every MessageInput not in the editor.
// ============================================================================

import { createContext } from 'react';

export const TokenScopeContext = createContext({ inIfBlock: false });
