// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PASSWORD — what makes a new password acceptable
// ============================================================================
// ONE definition, read by the server's check (validateNewPassword) and by every
// form that sets a password, so the form refuses a short one before the round
// trip for the same stated reason. Three copies of the number existed before;
// the one that drifts is the one a person sees.
//
// 12, not 8: with remote access the sign-in page faces the internet
// (design/Remote_Access_Design.md, D18). It applies to NEW passwords only — a
// sign-in never checks length, so an existing shorter password keeps working.

export const MIN_PASSWORD_LENGTH = 12;
