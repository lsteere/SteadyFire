// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// YOLINK CERTIFICATE — what YoLink's encrypted MQTT port asks for
// ============================================================================
// Port 8883 refuses a connection without a client certificate. YoLink issues
// one to a UAC in answer to a CSR (Home.requestUacCertificate, over HTTPS).
//
// ★★ THE KEY IS DERIVED FROM THE ACCOUNT SECRET, never generated and stored.
// YoLink requires every CSR after a UAC's first to use the same private key,
// and the app allows one UAC per home — so two servers on one account, or one
// server restored without its key file, would be refused for good. Derived,
// every server holding the credentials arrives at the same key, and there is
// nothing to copy or back up. It adds no new secret: the UAC secret already
// grants everything the key does.
//
// ⚠ _deriveKey is therefore PERMANENT. Any change to it is a different key, and
// YoLink refuses every account that has already been issued a certificate.
//
// The certificate itself is held in memory only: a restart asks for another,
// and certificates on one key do not disturb each other (proven 2026-12-02).
// ============================================================================

import crypto from 'node:crypto';
import { YoLinkCloud } from './YoLinkCloud.js';
import { buildCsr }    from '../../client/tunnel/Acme.js';
import { log }         from '../../../../shared/Utils.js';

// The order of the P-256 group (FIPS 186-5): a private key is 1 … order - 1.
const _P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export class YoLinkCertificate {
    // YoLink allows up to 180 days. Short, because every restart asks for a new
    // one and the old ones stay valid until they expire. Renewal is checked at
    // each token refresh (about every two hours).
    static VALID_SECONDS   = 7 * 24 * 60 * 60;
    static RENEW_BEFORE_MS = 2 * 24 * 60 * 60_000;
    // After a refusal, how long until YoLink is asked again. The adapter's
    // reconnect loop runs every few seconds, and a refusal does not clear in one.
    static REFUSED_HOLD_MS = 5 * 60_000;
    static SUBJECT         = 'yolink-client';

    constructor(app, Cloud, { uac_id, uac_secret }) {
        this.app        = app;
        this._Cloud     = Cloud;
        this._uacId     = String(uac_id     ?? '').trim();
        this._uacSecret = String(uac_secret ?? '').trim();

        this._key_pem    = null;
        this._csr_pem    = null;
        this._cert_pem   = null;
        this._expires_at = 0;
        this._Refusal    = null;   // { message, until, transient } — see REFUSED_HOLD_MS
    }

    /** YoLink refused the request, and not for being busy or over its limits. */
    get refused() {
        return !!this._Refusal && !this._Refusal.transient;
    }

    /** Throws the last refusal's reason while it is too soon to ask again. */
    throwIfHeld() {
        if (this._Refusal && Date.now() < this._Refusal.until) throw new Error(this._Refusal.message);
    }

    /**
     * The TLS options for an MQTT session: the certificate, renewed first when
     * it is close to expiring, and its key.
     */
    async tlsOptions() {
        const left = this._expires_at - Date.now();
        if (left <= YoLinkCertificate.RENEW_BEFORE_MS) {
            try {
                await this._request();
            } catch (err) {
                if (left <= 0) throw err;
                log(this.app, 'WARN', 'YoLinkCertificate',
                    `Not renewed, using the current one: ${err.message}`);
            }
        }
        return { cert: this._cert_pem, key: this._key_pem };
    }

    async _request() {
        this.throwIfHeld();
        if (!this._key_pem) {
            const key = this._deriveKey();
            this._key_pem = key.export({ type: 'pkcs8', format: 'pem' });
            this._csr_pem = _pem('CERTIFICATE REQUEST', buildCsr(YoLinkCertificate.SUBJECT, key));
        }

        let data;
        try {
            data = await this._Cloud.api('Home.requestUacCertificate', {
                params: { expire: YoLinkCertificate.VALID_SECONDS, csr: this._csr_pem },
            });
            if (!data?.cert?.pem) throw new Error('YoLink answered without a certificate');
        } catch (err) {
            if (err.refused) {
                this._Refusal = {
                    message:   err.message,
                    until:     Date.now() + YoLinkCertificate.REFUSED_HOLD_MS,
                    transient: YoLinkCloud._isTransient(err),
                };
            }
            throw err;
        }

        this._Refusal    = null;
        this._cert_pem   = data.cert.pem;
        this._expires_at = Date.now()
            + (Number(data.expires_in) || YoLinkCertificate.VALID_SECONDS) * 1000;
        log(this.app, 'INFO', 'YoLinkCertificate',
            `Certificate issued, valid until ${new Date(this._expires_at).toISOString()}`);
    }

    /** ⚠ PERMANENT — see the head of this file. */
    _deriveKey() {
        const seed = Buffer.from(crypto.hkdfSync('sha256', this._uacSecret, this._uacId,
            'yolink mqtt client key v1', 48));
        const scalar = (BigInt(`0x${seed.toString('hex')}`) % (_P256_ORDER - 1n)) + 1n;
        const d = Buffer.from(scalar.toString(16).padStart(64, '0'), 'hex');

        const Ecdh = crypto.createECDH('prime256v1');
        Ecdh.setPrivateKey(d);
        const point = Ecdh.getPublicKey();   // 0x04, then x and y, 32 bytes each
        return crypto.createPrivateKey({
            format: 'jwk',
            key: {
                kty: 'EC', crv: 'P-256',
                d: d.toString('base64url'),
                x: point.subarray(1, 33).toString('base64url'),
                y: point.subarray(33).toString('base64url'),
            },
        });
    }
}

function _pem(label, der) {
    return `-----BEGIN ${label}-----\n`
        + der.toString('base64').match(/.{1,64}/g).join('\n')
        + `\n-----END ${label}-----\n`;
}
