// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER PAIRING STAGES — how far a pairing has got, for a person to see
// ============================================================================
// The library runs a pairing as numbered steps, the Matter specification's own,
// and lets a controller supply the class that runs them (commissioningFlowImpl).
// Ours is the library's, saying which step begins.
//
// Four of the five stages are steps; CONNECTING is everything before the first,
// and the caller's to show. A stage is said once, and a step that is skipped
// (no Wi-Fi to join) says nothing.
// ============================================================================

import { PAIRING_STAGE } from '../../../../shared/Shared.js';

// The specification's step numbers at which each stage begins, latest first.
const _STAGE_FROM = [
    [18, PAIRING_STAGE.FINISHING],   // found on the network, and told it is complete
    [16, PAIRING_STAGE.JOINING],     // given its network
    [11, PAIRING_STAGE.SECURING],    // given its certificates
    [0,  PAIRING_STAGE.CHECKING],    // asked what it is, and to prove it
];

const _stageOf = step_number => _STAGE_FROM.find(([from]) => step_number >= from)?.[1] ?? null;

/**
 * A class for the library to run one pairing with.
 *
 * @param {object}   Lib_    - the library's ControllerCommissioningFlow
 * @param {Function} onStage - (PAIRING_STAGE), never a reason to fail
 */
export function stagedFlow(Lib_, onStage) {
    let said = null;
    const say = (step_number) => {
        const stage = _stageOf(step_number);
        if (stage === null || stage === said) return;
        said = stage;
        try { onStage(stage); } catch { /* the pairing matters more than its picture */ }
    };
    return class StagedFlow extends Lib_.ControllerCommissioningFlow {
        constructor(...Args_) {
            super(...Args_);
            for (const Step of this.commissioningSteps) {
                const run = Step.stepLogic;
                Step.stepLogic = (...Given_) => {
                    say(Step.stepNumber);
                    return run.apply(Step, Given_);
                };
            }
        }
    };
}
