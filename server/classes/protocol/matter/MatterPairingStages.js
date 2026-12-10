// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER PAIRING STAGES — how far a pairing has got, for a person to see
// ============================================================================
// The library runs a pairing as numbered steps, the Matter specification's own,
// and lets a controller supply the class that runs them (commissioningFlowImpl).
// Ours is the library's, saying which step begins, and asking the caller before
// a device reached over Bluetooth is given its network.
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

// The first step of giving a device its network; the library runs it only
// when the device is reached over Bluetooth.
const _NETWORK_STEP = 16;

/**
 * A class for the library to run one pairing with.
 *
 * ★ beforeNetwork may REFUSE: what it throws ends the pairing, and the library
 * ends the device's fail-safe with it. onStage never can.
 *
 * @param {object} Lib_ - the library's ControllerCommissioningFlow
 * @param {object} Hooks_
 * @param {?Function} Hooks_.onStage       - (PAIRING_STAGE)
 * @param {?Function} Hooks_.beforeNetwork - async (what the library has read of
 *        the device: its networkFeatures and networkStatus), once
 */
export function stagedFlow(Lib_, { onStage = null, beforeNetwork = null }) {
    let said = null;
    let asked = false;
    const say = (step_number) => {
        const stage = _stageOf(step_number);
        if (!onStage || stage === null || stage === said) return;
        said = stage;
        try { onStage(stage); } catch { /* the pairing matters more than its picture */ }
    };
    return class StagedFlow extends Lib_.ControllerCommissioningFlow {
        constructor(...Args_) {
            super(...Args_);
            const Flow = this;
            for (const Step of this.commissioningSteps) {
                const run = Step.stepLogic;
                Step.stepLogic = async (...Given_) => {
                    say(Step.stepNumber);
                    if (beforeNetwork && !asked && Step.stepNumber === _NETWORK_STEP) {
                        asked = true;
                        await beforeNetwork(Flow.collectedCommissioningData);
                    }
                    return run.apply(Step, Given_);
                };
            }
        }
    };
}
