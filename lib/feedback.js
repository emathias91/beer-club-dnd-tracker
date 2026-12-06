/**
 * Playtest feedback inbox — global (install-wide), not per-game.
 * Sanitize aggressively on write. Stored under DATA_DIR/feedback.json.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const siteConfig = require('./site-config');

const SCHEMA = 1;

/** @type {Map<string, number[]>} */
const submitTimes = new Map();

function feedbackPath() {
    return path.join(siteConfig.boardDataRoot(), 'feedback.json');
}

function ensureDir(p) {
    fs.mkdirSync(p, { recursive: true });
}

function atomicWriteJson(filePath, obj) {
    ensureDir(path.dirname(filePath));
    const tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
}

function readStore() {
    try {
        const raw = JSON.parse(fs.readFileSync(feedbackPath(), 'utf8'));
        if (!raw || typeof raw !== 'object') throw new Error('bad');
        return {
            schemaVersion: SCHEMA,
            items: Array.isArray(raw.items) ? raw.items : [],
            updatedAt: raw.updatedAt || null
        };
    } catch (e) {
        return { schemaVersion: SCHEMA, items: [], updatedAt: null };
    }
}

function writeStore(store) {
    store.schemaVersion = SCHEMA;
    store.updatedAt = new Date().toISOString();
    atomicWriteJson(feedbackPath(), store);
}

/**
 * Strip noise / injection-ish content before persistence.
 * Intent: playtest notes stay readable; SQL/script dump attempts do not.
 */
function sanitizeFeedbackText(input, maxLength) {
    let s = String(input == null ? '' : input);

    // Normalize newlines, drop other control chars / nulls
    s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

    // Strip tags / obvious script payloads
    s = s.replace(/<\s*script[\s\S]*?>[\s\S]*?<\s*\/\s*script\s*>/gi, ' ');
    s = s.replace(/<[^>]+>/g, ' ');
    s = s.replace(/javascript\s*:/gi, '');
    s = s.replace(/on\w+\s*=/gi, '');

    // Neutralize common SQL / query command shapes (case-insensitive)
    const sqlish = [
        /\b(select|insert|update|delete|drop|alter|create|truncate|replace|merge|exec|execute|union)\b\s+(\w+|\*)/gi,
        /\b(drop|truncate)\s+table\b/gi,
        /\bunion\s+all\s+select\b/gi,
        /\binformation_schema\b/gi,
        /\bpg_catalog\b/gi,
        /\bsleep\s*\(/gi,
        /\bbenchmark\s*\(/gi,
        /;\s*(select|drop|delete|update|insert)\b/gi,
        /--\s*$/gm,
        /\/\*[\s\S]*?\*\//g
    ];
    for (const re of sqlish) s = s.replace(re, ' ');

    // Collapse whitespace; keep single newlines (max 8)
    s = s.replace(/[ \t\f\v]+/g, ' ');
    s = s.replace(/\n{3,}/g, '\n\n');
    const lines = s.split('\n').map((line) => line.trim()).filter((line, i, arr) => {
        if (line) return true;
        // allow blank line only between content, capped later
        return i > 0 && i < arr.length - 1;
    });
    s = lines.join('\n').trim();
    const nlParts = s.split('\n');
    if (nlParts.length > 8) s = nlParts.slice(0, 8).join('\n');

    const lim = Math.max(40, Number(maxLength) || 800);
    if (s.length > lim) s = s.slice(0, lim).trim();

    // Require some real content (not only punctuation / symbols)
    if (!/[A-Za-z0-9]/.test(s)) return '';

    return s;
}

function sanitizeContact(input) {
    let s = String(input == null ? '' : input);
    s = s.replace(/[\u0000-\u001F\u007F<>]/g, '');
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > 80) s = s.slice(0, 80).trim();
    return s;
}

function sanitizePageHint(input) {
    let s = String(input == null ? '' : input).slice(0, 120);
    s = s.replace(/[^\w\-./?#=&%]/g, '');
    return s.slice(0, 80);
}

function ipBucketKey(ip) {
    return crypto.createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 16);
}

function rateLimitOk(ip, maxPerHour) {
    const key = ipBucketKey(ip);
    const now = Date.now();
    const windowMs = 60 * 60 * 1000;
    const prev = (submitTimes.get(key) || []).filter((t) => now - t < windowMs);
    if (prev.length >= maxPerHour) {
        submitTimes.set(key, prev);
        return false;
    }
    prev.push(now);
    submitTimes.set(key, prev);
    return true;
}

function submitFeedback({ message, contact, page, gameId, ip, userAgent }) {
    const cfg = siteConfig.getConfig();
    const cleaned = sanitizeFeedbackText(message, cfg.feedback.maxLength);
    if (!cleaned || cleaned.length < 3) {
        return { status: 400, error: 'Feedback is empty or too short after cleanup.' };
    }
    if (!rateLimitOk(ip, cfg.feedback.maxPerHourPerIp)) {
        return { status: 429, error: 'Too many feedback submissions. Try again later.' };
    }

    const store = readStore();
    const item = {
        id: crypto.randomBytes(8).toString('hex'),
        createdAt: new Date().toISOString(),
        message: cleaned,
        contact: sanitizeContact(contact) || null,
        page: sanitizePageHint(page) || null,
        gameId: gameId ? String(gameId).replace(/[^\w.-]/g, '').slice(0, 64) : null,
        ipHash: ipBucketKey(ip),
        ua: String(userAgent || '').replace(/[^\w ./;()_-]/g, '').slice(0, 120) || null
    };
    store.items.unshift(item);
    const cap = cfg.feedback.maxStored;
    if (store.items.length > cap) store.items = store.items.slice(0, cap);
    writeStore(store);
    return { status: 200, ok: true, id: item.id };
}

function listFeedback() {
    const store = readStore();
    return {
        count: store.items.length,
        updatedAt: store.updatedAt,
        items: store.items.map((it) => ({
            id: it.id,
            createdAt: it.createdAt,
            message: it.message,
            contact: it.contact,
            page: it.page,
            gameId: it.gameId,
            ua: it.ua
            // ipHash omitted from admin UI payload for less fingerprint clutter; keep on disk
        }))
    };
}

function clearFeedback({ id } = {}) {
    const store = readStore();
    if (id) {
        const before = store.items.length;
        store.items = store.items.filter((it) => it.id !== id);
        if (store.items.length === before) {
            return { status: 404, error: 'Feedback item not found' };
        }
        writeStore(store);
        return { status: 200, ok: true, cleared: 1, remaining: store.items.length };
    }
    const n = store.items.length;
    store.items = [];
    writeStore(store);
    return { status: 200, ok: true, cleared: n, remaining: 0 };
}

/** Test helper — wipe rate-limit buckets. */
function _resetRateLimitsForTests() {
    submitTimes.clear();
}

module.exports = {
    sanitizeFeedbackText,
    sanitizeContact,
    submitFeedback,
    listFeedback,
    clearFeedback,
    readStore,
    _resetRateLimitsForTests
};
