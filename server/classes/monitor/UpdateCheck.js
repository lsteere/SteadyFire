// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// UPDATE CHECK — is a newer release of this server out?
// ============================================================================
// Mounted on App.UpdateCheck. Asks GitHub once a day for the latest release,
// holds the answer for System Maintenance and About to read (SYSTEM_INFO), and
// tells the admins once per release through the `server.update_available`
// system routine (migration 5041), which lands in Home's Notifications card.
//
// ★ A DAILY CHECK, NOT ONE WHEN A PAGE OPENS. It used to ask only when someone
// opened System Maintenance or About, so nobody learned of a release without
// going to look — Firmware's lesson: a surface that waits to be visited never
// reports.
//
// ★ ONE NOTICE PER RELEASE. Which release was announced is an event_log row
// (LOG_EVENT.RELEASE), read back so a restart does not announce it again. It
// is written after the notice is sent, so a notice that fails is retried by the
// next check. ⚠ Rows age out of event_log (90 days by default): a release still
// not installed by then is announced once more.
//
// ★ A FAILED CHECK TRIES AGAIN IN AN HOUR, not a day. One bad answer, such as
// no network yet at boot, otherwise left Server Update offering nothing for a
// whole day. The daily check runs on its own clock regardless; the retry is one
// timer, gone at the first good answer. Until then `failure` says what went
// wrong and when it asks again, and the Server Update card shows it.
//
// ★★ THE WEBSITE'S ADDRESS, NEVER api.github.com. The API answers 60 anonymous
// lookups an hour for everything on an internet connection together, then
// refuses (prd, 2026-12-19); the website counts none. Its releases/latest
// redirects to the newest release's page, whose address ends in the tag. The
// updater asks the same way (deploy/_lib.sh github_latest_release).
//
// `features.update_check` switches the whole check off — the server then never
// asks GitHub. `update_check.repo` points a fork at its own releases.
// ============================================================================

import { log }                       from '../../../shared/Utils.js';
import { LOG_EVENT, ORIGIN, featureOn } from '../../../shared/Shared.js';
import { REPO, USER_AGENT }          from '../../../shared/Brand.js';
import { isNewerVersion }            from '../../../shared/Version.js';
import { Periodic }                  from '../Periodic.js';

export class UpdateCheck {
    // Releases come out every week or two; a daily check is soon enough and
    // asks GitHub as little as is useful.
    static CHECK_MS = 24 * 60 * 60 * 1000;

    // The first check waits for the server to finish coming up, so the notice
    // it may send has a routine engine to run it.
    static FIRST_CHECK_MS = 60 * 1000;

    // A background check can wait longer than a page could, but not forever.
    static FETCH_TIMEOUT_MS = 15 * 1000;

    // After a failed check: soon enough that a waiting release is offered the
    // same day.
    static RETRY_MS = 60 * 60 * 1000;

    constructor(app) {
        this.App = app;

        this._Check = new Periodic(app, {
            name:            'Update check',
            run:             () => this.check(),
            default_seconds: UpdateCheck.CHECK_MS / 1000,
            min_seconds:     UpdateCheck.CHECK_MS / 1000,
        });
        this._firstTimer = null;
        this._retryTimer = null;
        this._armed      = false;

        // The newest release tag GitHub last gave ("v0.15.2"), or null before
        // the first answer. A failed check keeps the last good one.
        this._latest = null;

        // Why the last check got no answer, until one does: { code, status },
        // code being refused, unreachable or no_release.
        this._Failure_ = null;
        this._retryAt  = null;
    }

    /** Whether the check is switched on (Features: Check for New Versions). */
    get enabled() {
        return featureOn(this.App.config?.features, 'update_check');
    }

    /** The newest release tag known, or null when off or not yet known. */
    get latest() {
        return this.enabled ? this._latest : null;
    }

    /** Why the last check failed and when the next is: { code, status, retry_at }, or null. */
    get failure() {
        if (!this.enabled || !this._Failure_) return null;
        return { ...this._Failure_, retry_at: this._retryAt };
    }

    /** Whether the latest release outranks the one running. */
    get update_available() {
        return isNewerVersion(this.App.version, this.latest);
    }

    start() {
        this.stop();
        if (!this.enabled) {
            log(this.App, 'INFO', 'UpdateCheck', 'Checking for new versions is switched off');
            return;
        }
        this._firstTimer = setTimeout(() => {
            this._firstTimer = null;
            this._Check.start({ immediate: true });
        }, UpdateCheck.FIRST_CHECK_MS);
        this._firstTimer.unref?.();
        this._armed = true;
    }

    stop() {
        this._Check.stop();
        if (this._firstTimer) { clearTimeout(this._firstTimer); this._firstTimer = null; }
        this._cancelRetry();
        this._armed = false;
    }

    /**
     * Any Features switch was saved. Acts only when THIS one changed, so
     * saving another switch does not send another request to GitHub.
     */
    reload() {
        if (this.enabled !== this._armed) this.start();
    }

    /** Ask GitHub now, and announce a newer release not yet announced. */
    async check() {
        if (!this.enabled) return;
        const tag = await this._fetchLatest();
        if (!tag) { this._retryLater(); return; }
        this._cancelRetry();
        this._Failure_ = null;
        if (tag !== this._latest) {
            log(this.App, 'INFO', 'UpdateCheck', `Latest release is ${tag} (running ${this.App.version})`);
        }
        this._latest = tag;
        if (this.update_available) await this._announceOnce(tag);
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _retryLater() {
        if (this._retryTimer || !this._armed) return;
        log(this.App, 'INFO', 'UpdateCheck', 'Will ask GitHub again in an hour');
        this._retryTimer = setTimeout(() => {
            this._retryTimer = null;
            this._retryAt    = null;
            this.check().catch(err => log(this.App, 'WARN', 'UpdateCheck', 'Retry failed', err));
        }, UpdateCheck.RETRY_MS);
        this._retryTimer.unref?.();
        this._retryAt = new Date(Date.now() + UpdateCheck.RETRY_MS).toISOString();
    }

    _cancelRetry() {
        if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
        this._retryAt = null;
    }

    // The newest release's tag, or null with _Failure_ saying why not.
    async _fetchLatest() {
        const repo = this.App.config?.update_check?.repo ?? REPO;
        try {
            const res = await fetch(`https://github.com/${repo}/releases/latest`, {
                method:  'HEAD',
                headers: { 'User-Agent': USER_AGENT },
                signal:  AbortSignal.timeout(UpdateCheck.FETCH_TIMEOUT_MS),
            });
            if (!res.ok) {
                log(this.App, 'WARN', 'UpdateCheck', `GitHub answered ${res.status} for ${repo}`);
                this._Failure_ = { code: 'refused', status: res.status };
                return null;
            }
            // Where the redirect ended. A repo with no release ends at its list.
            const tag = new URL(res.url).pathname.split('/releases/tag/')[1];
            if (!tag) {
                log(this.App, 'WARN', 'UpdateCheck', `GitHub named no release for ${repo}`);
                this._Failure_ = { code: 'no_release', status: res.status };
                return null;
            }
            return decodeURIComponent(tag);
        } catch (err) {
            log(this.App, 'WARN', 'UpdateCheck', `Could not ask GitHub for the latest release of ${repo}`, err);
            this._Failure_ = { code: 'unreachable', status: null };
            return null;
        }
    }

    async _announceOnce(tag) {
        const Told = await this.App.Database.get(
            'SELECT 1 AS told FROM event_log WHERE event_type = ? AND new_value = ? LIMIT 1',
            [LOG_EVENT.RELEASE, tag]);
        if (Told) return;

        const version = String(tag).replace(/^v/, '');
        await this.App.Notification?.fireSystem('server.update_available', {
            version,
            running: this.App.version,
        });
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.RELEASE,
            source:       'system',
            target_cid:   null,
            new_value:    tag,
            initiated_by: ORIGIN.TIMER,
            metadata:     { running: this.App.version },
        });
        log(this.App, 'INFO', 'UpdateCheck', `Version ${version} is available (running ${this.App.version})`);
    }
}
