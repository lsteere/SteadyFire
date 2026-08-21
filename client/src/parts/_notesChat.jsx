// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _notesChat.jsx
// ============================================================================
// One collapsible chat window at the top of the Notes page — the two-way
// conversation with the notes agent. Server-authoritative, append-only:
//   • CHAT_GET loads recent history on connect
//   • CHAT_POST appends a user message AND wakes the agent (server-side)
//   • CHAT_MESSAGE broadcasts (via NotesEventsContext) append live messages
// Collapse state is a local UI preference (localStorage).

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useSubscribeNotesEvents } from '../context/NotesEventsContext.js';
import { AiStatusIcon, ReplyIcon, ChevyRightIcon } from '../utils/Icons.jsx';
import { loadFlag, saveFlag } from '../utils/localPrefs.js';
import styles from './_notesChat.module.css';
import { useT } from '../context/I18nContext.jsx';

const _CHAT_COLLAPSED_KEY = 'auto_chat_collapsed';
const _PAGE = 50;   // messages per page (initial load + each scroll-back)

// "Claude Code · Opus 4.8" from an ai message's stamped identity (either field
// may be absent on older rows); empty string when there's nothing to show.
function _agentLabel(m) {
    return m ? [m.agent_label, m.agent_model].filter(Boolean).join(' · ') : '';
}

export default function NotesChat({ send, connected, user, flagCount = 0 }) {
    const { t } = useT();
    const user_id = user?.user_id;
    const [messages, setMessages] = useState([]);
    const [input,    setInput]    = useState('');
    const [error,    setError]    = useState('');
    const [hasMore,      setHasMore]      = useState(false);   // older history may exist
    const [loadingOlder, setLoadingOlder] = useState(false);
    const [collapsed, setCollapsed] = useState(() => loadFlag(_CHAT_COLLAPSED_KEY));
    const listRef   = useRef(null);
    const taRef     = useRef(null);
    const lastIdRef = useRef(null);   // last appended message — gates auto-scroll-to-bottom

    // Header identity reflects whoever last replied. Agent-stamped (server-side),
    // so it's accurate even if the model changes between runs; "AI" until a reply.
    const headerLabel = _agentLabel([...messages].reverse().find(m => m.sender === 'ai')) || 'AI';

    // Load the most recent page once connected. A full page implies older history.
    useEffect(() => {
        if (!connected || !user_id) return;
        send(COMMANDS.CHAT_GET, { limit: _PAGE }).then(r => {
            const msgs = r.messages || [];
            setMessages(msgs);
            setHasMore(msgs.length === _PAGE);
        }).catch(() => {});
    }, [connected, user_id]); // eslint-disable-line react-hooks/exhaustive-deps

    // Append live messages (own, ai, system) for this owner; dedupe by id.
    useSubscribeNotesEvents((data) => {
        const m = data?.message;
        if (!m) return;
        if (data.owner_user_id && user_id && data.owner_user_id !== user_id) return;
        setMessages(prev => prev.some(x => x.message_id === m.message_id) ? prev : [...prev, m]);
    });

    // Page older history in when the user scrolls to the top. Prepends the page
    // and restores scroll position so the view doesn't jump.
    async function loadOlder() {
        if (loadingOlder || !hasMore || !connected || messages.length === 0) return;
        setLoadingOlder(true);
        const before = messages[0].created_at;
        const el     = listRef.current;
        const prevH  = el ? el.scrollHeight : 0;
        try {
            const r     = await send(COMMANDS.CHAT_GET, { limit: _PAGE, before });
            const older = r.messages || [];
            if (older.length === 0) { setHasMore(false); return; }
            setMessages(prev => [...older, ...prev]);
            setHasMore(older.length === _PAGE);
            // Keep the previously-visible message under the cursor after prepend.
            requestAnimationFrame(() => {
                const el2 = listRef.current;
                if (el2) el2.scrollTop = el2.scrollHeight - prevH;
            });
        } catch { /* stay put */ }
        finally { setLoadingOlder(false); }
    }

    function onScroll(e) {
        if (e.target.scrollTop <= 24) loadOlder();
    }

    // Auto-scroll to newest only when a message is appended (or on first load) —
    // never when prepending older history (the last id is unchanged then).
    useEffect(() => {
        const el = listRef.current;
        if (!el || collapsed) return;
        const lastId = messages[messages.length - 1]?.message_id;
        if (lastId !== lastIdRef.current) {
            el.scrollTop = el.scrollHeight;
            lastIdRef.current = lastId;
        }
    }, [messages, collapsed]);

    // Jump to newest whenever the chat is expanded.
    useEffect(() => {
        if (collapsed) return;
        const el = listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [collapsed]);

    function autosize() {
        const el = taRef.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
    }

    function toggle() {
        setCollapsed(c => {
            const next = !c;
            saveFlag(_CHAT_COLLAPSED_KEY, next);
            return next;
        });
    }

    async function sendMessage() {
        const text = input.trim();
        if (!text || !connected) return;
        setInput('');
        setError('');
        if (taRef.current) taRef.current.style.height = 'auto';
        // The server broadcast (CHAT_MESSAGE) appends the canonical message and
        // wakes the agent — no optimistic insert needed.
        try {
            await send(COMMANDS.CHAT_POST, { text });
        } catch (err) {
            // Don't lose what was typed; restore it and surface the failure.
            setInput(text);
            setError(err?.message ? t('noteschat.send_failed', { error: err.message }) : t('noteschat.send_failed_generic'));
        }
    }

    function onKeyDown(e) {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
    }

    return (
        <div className={styles.chat}>
            <button className={styles.head} onClick={toggle} title={collapsed ? t('noteschat.expand') : t('noteschat.collapse')}>
                {/* Full-size collapse chevron on the LEFT, mirroring the note/todo cards;
                    when items are flagged, the silver count pill sits beside it. The
                    header itself is already the toggle, so these are plain children
                    (no nested button). */}
                <ChevyRightIcon style={{ transition: 'transform var(--t)', transform: collapsed ? 'none' : 'rotate(90deg)' }} />
                {flagCount > 0 && (
                    <span className="count-badge" title={t('noteschat.flagged', { count: flagCount })}>{flagCount}</span>
                )}
                {/* Neutral identity icon (not accent), matching the other card icons. */}
                <span style={{ display: 'inline-flex' }}><AiStatusIcon tone="muted" /></span>
                <span className={`${styles.headTitle} dim`}>{headerLabel}</span>
            </button>

            {!collapsed && (
                <>
                    <div className={styles.list} ref={listRef} onScroll={onScroll}>
                        {loadingOlder && <div className={styles.loadingOlder}>{t('noteschat.loading_older')}</div>}
                        {messages.length === 0 ? (
                            <div className={styles.empty}>
                                {t('noteschat.empty')}
                            </div>
                        ) : messages.map(m => {
                            const tag = m.sender === 'ai' ? _agentLabel(m) : '';
                            return (
                                <div key={m.message_id} className={`${styles.msg} ${styles['msg_' + m.sender] || ''}`}>
                                    {m.text}
                                    {tag && <span className={styles.msgAgent}>{tag}</span>}
                                </div>
                            );
                        })}
                    </div>
                    {error && <div className={styles.error}>{error}</div>}
                    <div className={styles.inputRow}>
                        <textarea
                            ref={taRef}
                            rows={1}
                            className={styles.input}
                            value={input}
                            placeholder={connected ? t('noteschat.placeholder') : t('noteschat.offline')}
                            disabled={!connected}
                            onInput={autosize}
                            onChange={e => { setInput(e.target.value); if (error) setError(''); }}
                            onKeyDown={onKeyDown}
                        />
                        <button
                            className={styles.send}
                            onClick={sendMessage}
                            disabled={!connected || !input.trim()}
                            title={t('common.send')}
                        ><ReplyIcon /></button>
                    </div>
                </>
            )}
        </div>
    );
}
