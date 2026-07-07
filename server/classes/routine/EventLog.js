// ============================================================================
// EVENT LOG
// ============================================================================
// Owns all writes to the event_log table. Nothing writes to event_log directly
// — all inserts go through this service.
//
// record() is fire-and-forget: callers never await it. Writes are deferred via
// setImmediate() so they never block the hot path. Errors are logged and
// swallowed — this service must never throw.
// ============================================================================

import { log, buildUUID } from '../../../shared/Utils.js';

export class EventLog {
    constructor(app) {
        this.app = app;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Write an event to event_log. Fire-and-forget — never awaited.
     *
     * @param {object} entry
     * @param {string}  entry.event_id        - Unique event ID (generated if omitted)
     * @param {string|null}  entry.parent_event_id
     * @param {string}  entry.event_type      - 'attribute_change' | 'trigger' | 'automation' | 'command' | 'user_action'
     * @param {string}  entry.source          - 'device' | 'user' | 'automation' | 'system'
     * @param {string|null}  entry.target_cid
     * @param {*|null}       entry.old_value
     * @param {*|null}       entry.new_value
     * @param {string}       entry.initiated_by    - origin actor: 'physical' | 'ui' | 'timer' | 'trigger' | 'mode' | 'routine' | 'device'; defaults to 'device'
     * @param {string|null}  entry.session_id
     * @param {string|null}  entry.ip_address
     * @param {object|null}  entry.metadata        - stored as JSON string
     */
    record(entry) {
        const timestamp = new Date().toISOString();
        setImmediate(() => this._write(entry, timestamp));
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    async _write(entry, timestamp) {
        try {
            const {
                event_id        = buildUUID('Event'),
                parent_event_id = null,
                event_type,
                source,
                target_cid      = null,
                old_value       = null,
                new_value       = null,
                initiated_by    = 'device',
                session_id      = null,
                ip_address      = null,
                metadata        = null,
            } = entry;

            await this.app.Database.run(
                `INSERT INTO event_log
                     (event_id, parent_event_id, event_type, source,
                      target_cid, old_value, new_value, initiated_by,
                      session_id, ip_address, metadata, timestamp)
                 VALUES
                     (?, ?, ?,
                      ?, ?, ?,
                      ?, ?, ?,
                      ?, ?, ?)`,
                [
                    event_id, parent_event_id, event_type, source,
                    target_cid, old_value, new_value, initiated_by,
                    session_id, ip_address,
                    metadata !== null ? JSON.stringify(metadata) : null,
                    timestamp,
                ]
            );
        } catch (error) {
            log(this.app, 'ERROR', 'EventLog.record', error.message);
        }
    }
}
