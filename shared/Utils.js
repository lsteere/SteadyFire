// ============================================================================
// UTILITIES
// ============================================================================
// Stateless helper functions used across the codebase.
// Import directly: import { uuidv7 } from '../shared/Utils.js';
//                  import { buildId, parseId } from '../shared/cid.js';
// ============================================================================

/**
 * Build a composite CID using a type prefix and a UUIDv7.
 * Reserved for future use — kept here for upcoming features.
 * 
 * @param {string} type - Type prefix (e.g. 'automation', 'trigger')
 * @returns {string} Composite CID: "type.uuidv7"
 */
export function buildCid(type) {
    return `${type}.${uuidv7()}`;
}

export function buildUUID(type) {
    return `${type}.${uuidv7()}`;
}

// ============================================================================
// LOGGER
// ============================================================================
// Universal standalone log function. Works in any context — class methods,
// plain functions, domain objects, utility modules. No app context required
// to import; app is passed at call time so logging degrades gracefully when
// the database isn't available yet.
//
// Usage:
//   import { log } from '../Logger.js';
//   log(this.app, 'INFO', 'ClassName', 'message');
//   log(this.app, 'ERROR', 'ClassName', 'message', error);
//   log(app,      'INFO', 'SomeFunc',  'message', { key: 'value' });
//
// Options (6th arg, after data):
//   suppress_alert — ERROR only: skip the generic system.error notification.
//                    Set this where a dedicated alert already covers the event
//                    (e.g. node.offline) so the user isn't told twice.
//
// Levels:
//   FLOW  — high-frequency trace; console-suppressed, db-suppressed
//   DEBUG — detailed diagnostics; suppressed entirely unless debug mode is on
//   INFO  — normal operational events
//   WARN  — unexpected but recoverable
//   ERROR — failures requiring attention
//   LOG   — db-only (no console output)
//
// Debug mode: DEBUG-level logs are shown and stored only when debug mode is
// enabled (see setDebug). The server entrypoint turns it on via the `--debug`
// command-line flag (or DEBUG env var). When off, DEBUG calls are a no-op.
// ============================================================================

// Module-level debug switch. Off by default; flipped on at startup when the
// server is launched with --debug. Lives here so the standalone log() function
// can gate DEBUG output without needing app context.
let _debugEnabled = false;

/** Enable or disable DEBUG-level logging (console + database). */
export function setDebug(enabled) {
    _debugEnabled = !!enabled;
}

/** Whether DEBUG-level logging is currently enabled. */
export function isDebug() {
    return _debugEnabled;
}

export function log(app, level, category, message, data = null, options = {}) {
    // DEBUG output is gated behind debug mode — neither shown nor stored when off.
    if (level === 'DEBUG' && !_debugEnabled) return;

    const timestamp = new Date().toISOString();

    const dataStr = data
        ? (data instanceof Error
            ? data.message
            : (typeof data === 'object' ? JSON.stringify(data, null, 2) : String(data)))
        : '';

    // LOG level writes to database only — keep the console clean
    if (level !== 'LOG') {
        console.log(`[${timestamp}] [${level}] [${category}] ${message}${dataStr ? ': ' + dataStr : ''}`);
    }

    // Write to database once the schema is guaranteed (Server.js sets
    // schema_ready after migrations run — on a fresh install system_log
    // doesn't exist before that). Earlier lines still reach the console.
    if (level !== 'FLOW' && app?.Database?.schema_ready) {
        app.Database.run(
            'INSERT INTO system_log (timestamp, level, function, message, data) VALUES (?, ?, ?, ?, ?)',
            [
                timestamp,
                level,
                category,
                message,
                data ? JSON.stringify(data instanceof Error ? data.message : data) : null
            ]
        ).catch((err) => {
            console.error('LOG WRITE FAILED:', err.message);
        });
    }

    // Fire the system error alert for ERROR-level entries.
    // Guard against Notification category to prevent infinite loops if the
    // notification dispatch itself logs an error.
    if (level === 'ERROR' && !options.suppress_alert && app?.Notification && category !== 'Notification') {
        const full_message = dataStr ? `${message}: ${dataStr}` : message;
        // Swap any raw node cid in the message for a human label (primary service
        // name + location). Falls back to the raw text when Device isn't available
        // yet (early boot / client side). Fire-and-forget so logging stays sync.
        Promise.resolve(app.Device?.friendlyMessage?.(full_message) ?? full_message)
            .then((msg) => app.Notification.triggerSystem('system.error', {
                category,
                message: msg,
            }))
            .catch(() => {});
    }
}

// ============================================================================
// UUIDv7 GENERATOR
// ============================================================================
// UUIDv7 is a time-ordered UUID that provides:
//   - Monotonically increasing values (good for database indexes)
//   - Millisecond precision timestamp
//   - Global uniqueness
//   - Sortable by creation time
//
// Format: xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx
//   - First 48 bits: Unix timestamp in milliseconds
//   - Version 7 (position 13)
//   - Variant RFC 4122 (position 17)
//   - Remaining bits: random

/**
 * Generate a UUIDv7 string.
 * @returns {string} UUIDv7 in standard format (xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx)
 */
export function uuidv7() {
    const now = Date.now();

    // Web Crypto (globalThis.crypto) is available in both Node 18+ and browsers,
    // so this stays isomorphic — the client bundles it without a Node 'crypto'
    // dependency, and both sides mint IDs in the same format.
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));

    // Set the timestamp (first 6 bytes = 48 bits, milliseconds since Unix epoch)
    bytes[0] = (now / 0x10000000000) & 0xff;
    bytes[1] = (now / 0x100000000)   & 0xff;
    bytes[2] = (now / 0x1000000)     & 0xff;
    bytes[3] = (now / 0x10000)       & 0xff;
    bytes[4] = (now / 0x100)         & 0xff;
    bytes[5] = now                   & 0xff;
    
    // Version 7 (0111 in binary): clear top 4 bits of byte 6, set to 0111
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    
    // Variant RFC 4122 (10xx in binary): clear top 2 bits of byte 8, set to 10
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20, 32)
    ].join('-');
}

/**
 * Extract the timestamp embedded in a UUIDv7.
 * @param {string} uuid - UUIDv7 string
 * @returns {Date}
 */
export function extractTimestamp(uuid) {
    const hex = uuid.replace(/-/g, '').slice(0, 12);
    return new Date(parseInt(hex, 16));
}

/**
 * Validate if a string is a valid UUID (any version).
 * @param {string} uuid
 * @returns {boolean}
 */
export function isValidUuid(uuid) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    return uuidRegex.test(uuid);
}

/**
 * Validate if a string is specifically a UUIDv7.
 * @param {string} uuid
 * @returns {boolean}
 */
export function isValidUuidv7(uuid) {
    if (!isValidUuid(uuid)) return false;
    if (uuid.charAt(14) !== '7') return false;
    if (!['8', '9', 'a', 'b'].includes(uuid.charAt(19).toLowerCase())) return false;
    return true;
}

/**
 * Capitalize the first character of a string.
 * Used to convert protocol names (e.g. 'matter') to PascalCase property names
 * (e.g. 'Matter') for dynamic adapter lookup on the app object.
 * @param {string} str
 * @returns {string}
 */
// export function capitalizeFirst(str) {
//     return str.charAt(0).toUpperCase() + str.slice(1);
// }

// Default export for convenience
export default uuidv7;