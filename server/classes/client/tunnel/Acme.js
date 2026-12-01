// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Larry Steere
// This file only (licenses/MIT.txt); the rest of this project is AGPL-3.0-or-later.

// ============================================================================
// ACME — a certificate from Let's Encrypt, by hand (RFC 8555)
// ============================================================================
// Shared by the Pi (its house cert) and the relay (relay.steadyfire.net,
// §2.3). design/Remote_Access_Design.md §6 and D12: no package and no
// `openssl` call — `node:crypto` signs, `fetch` talks, and the two pieces of
// ASN.1 we need (a CSR to write, a certificate to read one field from) are
// done below in a few dozen lines.
//
// This class is TOLD everything: the directory URL, the account key, the
// certificate key, and how to publish a challenge answer. It reads no file
// and no config, so the Pi and the relay each keep their keys where they
// keep them, and a test can point it at staging with throwaway keys.
//
// ★★ THE ACCOUNT IS PERMANENT (D17). Each house's CAA record names its account
// URI, so a new account is a house that can no longer get a cert until the
// record is changed by hand. `ensureAccount` is idempotent on the key: the
// same key always answers with the same URI, which is also how a restored
// backup finds its account again.
//
// ★ No contact email and no profile (user decisions, 2026-11-19). Let's
// Encrypt sends no expiry mail any more, and our own Monitor warns at 14/7/2
// days; nothing personal goes to the CA. The default profile's lifetime is
// read from each cert, never assumed (lifetimes are shrinking toward 45 days).
//
// ★ `termsOfServiceAgreed: true` accepts the Let's Encrypt Subscriber
// Agreement on the admin's behalf; the Remote Access card says so (§4.6).
// ============================================================================

import crypto from 'node:crypto';
import { NAME as BRAND_NAME } from '../../../../shared/Brand.js';

export const LETS_ENCRYPT = Object.freeze({
    PRODUCTION: 'https://acme-v02.api.letsencrypt.org/directory',
    STAGING:    'https://acme-staging-v02.api.letsencrypt.org/directory',
});

const _ERROR_PREFIX  = 'urn:ietf:params:acme:error:';
const _BAD_NONCE     = `${_ERROR_PREFIX}badNonce`;
const _NONCE_RETRIES = 3;

/** A problem document from the CA (RFC 8555 §6.7), or a transport failure. */
export class AcmeError extends Error {
    constructor({ type = null, detail, status = null, retry_after = null, subproblems = [] }) {
        super(`[Acme] ${detail}`);
        this.type        = type;          // e.g. 'urn:ietf:params:acme:error:rateLimited'
        this.status      = status;        // HTTP status, when there was one
        this.retry_after = retry_after;   // Date, when the CA said when to try again
        this.subproblems = subproblems;
    }
    /** The short name ('rateLimited', 'caa', 'unauthorized', …) or null. */
    get kind() {
        return this.type?.startsWith(_ERROR_PREFIX) ? this.type.slice(_ERROR_PREFIX.length) : null;
    }
}

/** A new P-256 private key: ES256 for an account, ECDSA for a certificate. */
export function generateKey() {
    return crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
}

const _b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const _sleep  = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Retry-After (seconds or an HTTP date) → Date, or null. */
function _retryAfter(response) {
    const value = response.headers.get('retry-after');
    if (!value) return null;
    const seconds = Number(value);
    const when = Number.isFinite(seconds) ? new Date(Date.now() + seconds * 1000) : new Date(value);
    return Number.isNaN(when.getTime()) ? null : when;
}

export class Acme {
    /**
     * @param {object}           Options_
     * @param {string}           Options_.directory_url  - LETS_ENCRYPT.STAGING or .PRODUCTION
     * @param {crypto.KeyObject} Options_.account_key    - P-256 private key (generateKey)
     * @param {string|null}     [Options_.account_url]   - known URI, saves one round trip
     * @param {string}          [Options_.user_agent]    - RFC 8555 §6.1 asks every client for one
     * @param {number}          [Options_.poll_timeout_ms]
     */
    constructor({ directory_url, account_key, account_url = null, user_agent = `${BRAND_NAME}-ACME`, poll_timeout_ms = 120_000 }) {
        if (account_key?.asymmetricKeyType !== 'ec' || account_key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
            throw new Error('[Acme] the account key must be a P-256 private key');

        this._directory_url   = directory_url;
        this._account_key     = account_key;
        this._account_url     = account_url;
        this._user_agent      = user_agent;
        this._poll_timeout_ms = poll_timeout_ms;

        this._directory = null;
        this._nonce     = null;

        const { kty, crv, x, y } = crypto.createPublicKey(account_key).export({ format: 'jwk' });
        this._jwk = { crv, kty, x, y };   // RFC 7638 order, for the thumbprint
        this._thumbprint = _b64url(crypto.createHash('sha256').update(JSON.stringify(this._jwk)).digest());
    }

    /** The account's URI — what the server's CAA `accounturi` names. Null until ensureAccount. */
    get account_url() { return this._account_url; }

    /** The http-01 answer for `token` (RFC 8555 §8.1): what the challenge URL must return. */
    keyAuthorization(token) {
        return `${token}.${this._thumbprint}`;
    }

    // ------------------------------------------------------------------ account

    /**
     * Creates the account, or finds it again: the same key always returns the
     * same URI, so this is safe to call on every start.
     * @returns {Promise<string>} the account URI
     */
    async ensureAccount() {
        const directory = await this._getDirectory();
        const { response } = await this._post(directory.newAccount, { termsOfServiceAgreed: true }, { use_jwk: true });
        const url = response.headers.get('location');
        if (!url) throw new AcmeError({ detail: 'newAccount returned no account URL', status: response.status });
        this._account_url = url;
        return url;
    }

    // ------------------------------------------------------------------ order

    /**
     * One certificate for one hostname, start to finish.
     *
     * @param {object}            Order_
     * @param {string}            Order_.hostname
     * @param {crypto.KeyObject}  Order_.cert_key     - P-256 private key; never sent
     * @param {Function}          Order_.publish      - (token, key_authorization) → answer
     *                                                  GET /.well-known/acme-challenge/<token>
     * @param {Function}          Order_.withdraw     - (token) → stop answering it
     * @param {string|null}      [Order_.replaces]    - ARI id of the cert this renews
     * @returns {Promise<string>} the certificate chain, PEM, leaf first
     */
    async orderCertificate({ hostname, cert_key, publish, withdraw, replaces = null }) {
        if (!this._account_url) await this.ensureAccount();
        const directory = await this._getDirectory();

        const request = { identifiers: [{ type: 'dns', value: hostname }] };
        if (replaces && directory.renewalInfo) request.replaces = replaces;

        let { body: order, response } = await this._post(directory.newOrder, request);
        const order_url = response.headers.get('location');
        if (!order_url) throw new AcmeError({ detail: 'newOrder returned no order URL', status: response.status });

        for (const authorization_url of order.authorizations) {
            await this._authorize(authorization_url, { publish, withdraw });
        }

        order = await this._poll(order_url, o => o.status !== 'pending', 'the order to become ready');
        if (order.status !== 'ready') throw this._orderError(order, 'the order is not ready');

        await this._post(order.finalize, { csr: _b64url(buildCsr(hostname, cert_key)) });
        order = await this._poll(order_url, o => o.status !== 'processing' && o.status !== 'ready', 'the certificate');
        if (order.status !== 'valid' || !order.certificate) throw this._orderError(order, 'the order did not complete');

        const { response: download } = await this._post(order.certificate, null, { accept: 'application/pem-certificate-chain' });
        return download.text();
    }

    async _authorize(url, { publish, withdraw }) {
        const { body: authorization } = await this._post(url, null);
        if (authorization.status === 'valid') return;   // reused from a recent order

        const challenge = authorization.challenges.find(c => c.type === 'http-01');
        if (!challenge) throw new AcmeError({ detail: `no http-01 challenge for ${authorization.identifier?.value}` });

        await publish(challenge.token, this.keyAuthorization(challenge.token));
        try {
            await this._post(challenge.url, {});   // "ready": the CA fetches the answer now
            const done = await this._poll(url, a => a.status !== 'pending', 'the challenge');
            if (done.status !== 'valid') {
                const failed = done.challenges?.find(c => c.type === 'http-01')?.error;
                throw new AcmeError({
                    type:   failed?.type ?? null,
                    detail: `${done.identifier?.value}: ${failed?.detail ?? `authorization ${done.status}`}`,
                    subproblems: failed?.subproblems ?? [],
                });
            }
        } finally {
            await withdraw(challenge.token);
        }
    }

    _orderError(order, fallback) {
        return new AcmeError({ type: order.error?.type ?? null, detail: order.error?.detail ?? `${fallback} (${order.status})` });
    }

    /** POST-as-GET `url` until `isDone(body)`, honouring Retry-After; throws on timeout. */
    async _poll(url, isDone, what) {
        const give_up = Date.now() + this._poll_timeout_ms;
        let wait_ms = 1000;
        for (;;) {
            const { body, response } = await this._post(url, null);
            if (isDone(body)) return body;
            if (Date.now() > give_up) throw new AcmeError({ detail: `timed out waiting for ${what}` });
            const asked = _retryAfter(response);
            await _sleep(Math.min(asked ? Math.max(asked - Date.now(), 0) : wait_ms, 10_000));
            wait_ms = Math.min(wait_ms * 2, 10_000);
        }
    }

    // ------------------------------------------------------------------ renewal

    /**
     * When to renew `cert_pem`: a random moment inside the CA's ARI window
     * (RFC 9773 §4.2), or two-thirds of the lifetime when the CA offers no ARI
     * or does not answer. Never throws for a CA problem — the fallback is the
     * answer then — so a renewal is never skipped because a lookup failed.
     *
     * @returns {Promise<{ at: Date, source: 'ari'|'lifetime', check_again: Date|null }>}
     *   `check_again` is when to ask the CA again (its Retry-After), if it said.
     */
    async renewalTime(cert_pem) {
        const fallback = { at: lifetimeRenewalTime(cert_pem), source: 'lifetime', check_again: null };
        let directory;
        try { directory = await this._getDirectory(); } catch { return fallback; }
        if (!directory.renewalInfo) return fallback;

        try {
            const response = await this._fetch(`${directory.renewalInfo.replace(/\/$/, '')}/${certificateId(cert_pem)}`);
            if (!response.ok) return fallback;
            const window = (await response.json()).suggestedWindow;
            const start = new Date(window?.start), end = new Date(window?.end);
            if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return fallback;
            const at = new Date(start.getTime() + Math.random() * (end - start));
            return { at, source: 'ari', check_again: _retryAfter(response) };
        } catch {
            return fallback;
        }
    }

    // ------------------------------------------------------------------ transport

    async _getDirectory() {
        if (!this._directory) {
            const response = await this._fetch(this._directory_url);
            if (!response.ok) throw new AcmeError({ detail: `directory: HTTP ${response.status}`, status: response.status });
            this._directory = await response.json();
        }
        return this._directory;
    }

    async _fetch(url, init = {}) {
        try {
            return await fetch(url, { ...init, headers: { 'user-agent': this._user_agent, ...init.headers } });
        } catch (err) {
            throw new AcmeError({ detail: `${new URL(url).host}: ${err.cause?.code ?? err.message}` });
        }
    }

    async _freshNonce() {
        const directory = await this._getDirectory();
        const response = await this._fetch(directory.newNonce, { method: 'HEAD' });
        const nonce = response.headers.get('replay-nonce');
        if (!nonce) throw new AcmeError({ detail: 'newNonce returned no nonce', status: response.status });
        return nonce;
    }

    /**
     * A signed POST (RFC 8555 §6.2). `payload` null is POST-as-GET (§6.3).
     * Retries a badNonce with the fresh nonce the refusal carried (§6.5).
     * @returns {Promise<{ body: object|null, response: Response }>}
     */
    async _post(url, payload, { use_jwk = false, accept = null } = {}) {
        for (let attempt = 0; ; attempt++) {
            const nonce = this._nonce ?? await this._freshNonce();
            this._nonce = null;

            const header = { alg: 'ES256', nonce, url };
            if (use_jwk) header.jwk = this._jwk;
            else header.kid = this._account_url;

            const protected_b64 = _b64url(JSON.stringify(header));
            const payload_b64   = payload === null ? '' : _b64url(JSON.stringify(payload));
            const signature = crypto.sign('sha256', Buffer.from(`${protected_b64}.${payload_b64}`), {
                key: this._account_key, dsaEncoding: 'ieee-p1363',
            });

            const headers = { 'content-type': 'application/jose+json' };
            if (accept) headers.accept = accept;
            const response = await this._fetch(url, {
                method: 'POST', headers,
                body: JSON.stringify({ protected: protected_b64, payload: payload_b64, signature: _b64url(signature) }),
            });
            this._nonce = response.headers.get('replay-nonce');

            if (response.ok) {
                const json = (response.headers.get('content-type') ?? '').includes('json');
                return { body: json ? await response.json() : null, response };
            }

            const problem = await response.json().catch(() => ({}));
            if (problem.type === _BAD_NONCE && attempt < _NONCE_RETRIES) continue;
            throw new AcmeError({
                type: problem.type ?? null,
                detail: problem.detail ?? `HTTP ${response.status} from ${new URL(url).pathname}`,
                status: response.status,
                retry_after: _retryAfter(response),
                subproblems: problem.subproblems ?? [],
            });
        }
    }
}

// ============================================================================
// CERTIFICATES — reading the two things renewal needs
// ============================================================================

/** Two-thirds of the way from notBefore to notAfter (§6: never assume 90 days). */
export function lifetimeRenewalTime(cert_pem) {
    const cert = new crypto.X509Certificate(cert_pem);
    const from = new Date(cert.validFrom).getTime(), to = new Date(cert.validTo).getTime();
    return new Date(from + (to - from) * 2 / 3);
}

/** When the certificate stops being valid. */
export function certificateExpiry(cert_pem) {
    return new Date(new crypto.X509Certificate(cert_pem).validTo);
}

/**
 * The ARI certificate identifier (RFC 9773 §4.1): base64url of the Authority
 * Key Identifier's keyIdentifier, a dot, base64url of the serial number's DER
 * content bytes. Also what `orderCertificate({ replaces })` takes. Reads the
 * LEAF of a chain.
 */
export function certificateId(cert_pem) {
    const der = new crypto.X509Certificate(cert_pem).raw;
    const certificate = _derChildren(_derRead(der, 0));
    const tbs = _derChildren(certificate[0]);

    let i = 0;
    if (tbs[i].tag === 0xa0) i++;                    // [0] version
    const serial = tbs[i].content;                    // INTEGER, kept as its exact bytes

    const extensions_wrapper = tbs.find(node => node.tag === 0xa3);   // [3] extensions
    if (!extensions_wrapper) throw new Error('[Acme] certificate has no extensions');
    for (const extension of _derChildren(_derChildren(extensions_wrapper)[0])) {
        const [oid, ...rest] = _derChildren(extension);
        if (!oid.content.equals(_OID_AUTHORITY_KEY_ID)) continue;
        const value = rest[rest.length - 1].content;                       // OCTET STRING
        const key_id = _derChildren(_derRead(value, 0)).find(node => node.tag === 0x80);   // [0] keyIdentifier
        if (!key_id) break;
        return `${_b64url(key_id.content)}.${_b64url(serial)}`;
    }
    throw new Error('[Acme] certificate has no authority key identifier');
}

// ============================================================================
// DER — the minimum of ASN.1 a CSR and an ARI id need (X.690)
// ============================================================================

/** Reads one TLV at `offset`: { tag, content, end }. Throws past the end. */
function _derRead(bytes, offset) {
    const tag = bytes[offset];
    let length = bytes[offset + 1];
    let at = offset + 2;
    if (length & 0x80) {
        const count = length & 0x7f;
        if (count === 0 || count > 4) throw new Error('[Acme] unsupported DER length');
        length = 0;
        for (let k = 0; k < count; k++) length = length * 256 + bytes[at + k];
        at += count;
    }
    if (tag === undefined || at + length > bytes.length) throw new Error('[Acme] truncated DER');
    return { tag, content: bytes.subarray(at, at + length), end: at + length };
}

/** The TLVs inside a constructed node. */
function _derChildren(node) {
    const out = [];
    for (let at = 0; at < node.content.length;) {
        const child = _derRead(node.content, at);
        out.push(child);
        at = child.end;
    }
    return out;
}

function _derLength(n) {
    if (n < 0x80) return Buffer.from([n]);
    const bytes = [];
    for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function _der(tag, ...parts) {
    const content = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([tag]), _derLength(content.length), content]);
}

/** OID text → its DER content bytes (X.690 §8.19). */
function _oidBytes(text) {
    const arcs = text.split('.').map(Number);
    const out = [40 * arcs[0] + arcs[1]];
    for (const arc of arcs.slice(2)) {
        const chunk = [arc & 0x7f];
        for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift(0x80 | (v & 0x7f));
        out.push(...chunk);
    }
    return Buffer.from(out);
}

const _OID_AUTHORITY_KEY_ID = _oidBytes('2.5.29.35');

const _SEQUENCE = 0x30, _SET = 0x31, _INTEGER = 0x02, _BIT_STRING = 0x03, _OCTET_STRING = 0x04;
const _OID = 0x06, _UTF8 = 0x0c, _ATTRIBUTES = 0xa0, _DNS_NAME = 0x82;

const _oid = (text) => _der(_OID, _oidBytes(text));

/**
 * A PKCS#10 request (RFC 2986) for one DNS name, signed with `cert_key`:
 * subject CN = the name (when it fits CN's 64 characters), and the name again
 * as the one subjectAltName, which is what the CA actually issues against.
 * @returns {Buffer} DER
 */
export function buildCsr(hostname, cert_key) {
    const subject = hostname.length <= 64
        ? _der(_SEQUENCE, _der(_SET, _der(_SEQUENCE, _oid('2.5.4.3'), _der(_UTF8, Buffer.from(hostname)))))
        : _der(_SEQUENCE);

    const spki = crypto.createPublicKey(cert_key).export({ type: 'spki', format: 'der' });

    const san = _der(_SEQUENCE, _der(_DNS_NAME, Buffer.from(hostname, 'ascii')));
    const extension_request = _der(_SEQUENCE,
        _oid('1.2.840.113549.1.9.14'),                       // extensionRequest
        _der(_SET, _der(_SEQUENCE,                           // Extensions
            _der(_SEQUENCE, _oid('2.5.29.17'), _der(_OCTET_STRING, san)))));   // subjectAltName

    const info = _der(_SEQUENCE,
        _der(_INTEGER, Buffer.from([0])),                    // version 1
        subject,
        spki,
        _der(_ATTRIBUTES, extension_request));

    const signature = crypto.sign('sha256', info, { key: cert_key, dsaEncoding: 'der' });
    return _der(_SEQUENCE,
        info,
        _der(_SEQUENCE, _oid('1.2.840.10045.4.3.2')),        // ecdsa-with-SHA256
        _der(_BIT_STRING, Buffer.from([0]), signature));
}
