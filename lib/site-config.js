/**
 * Site-wide host config (global admin path/phrase, feedback limits).
 * Load order: SITE_CONFIG_PATH → DATA_DIR/site-config.json → ROOT/config/site.json → defaults.
 * Env overrides: SITE_ADMIN_PATH, SITE_ADMIN_PHRASE.
 *
 * POC shape — later tenant model can swap this for per-tenant secrets without
 * changing the feedback/admin API surface much.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');

const DEFAULTS = {
    adminPath: 'site-ops',
    adminPhrase: '',
    feedback: {
        maxLength: 800,
        maxPerHourPerIp: 10,
        maxStored: 500
    }
};

let cached = null;

function boardDataRoot() {
    return process.env.DATA_DIR
        ? path.resolve(process.env.DATA_DIR)
        : path.resolve(ROOT);
}

function readJsonFile(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (e) {
        return null;
    }
}

function normalizeAdminPath(raw) {
    let s = String(raw || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
    s = s.replace(/[^a-zA-Z0-9._~-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!s || s.toLowerCase() === 'api' || s.includes('..')) return DEFAULTS.adminPath;
    // Keep short-ish and non-obvious defaults; hosts should change this.
    if (s.length > 64) s = s.slice(0, 64);
    return s;
}

function mergeConfig(base, overlay) {
    if (!overlay || typeof overlay !== 'object') return base;
    const out = { ...base, ...overlay };
    out.feedback = {
        ...base.feedback,
        ...(overlay.feedback && typeof overlay.feedback === 'object' ? overlay.feedback : {})
    };
    out.adminPath = normalizeAdminPath(out.adminPath);
    out.adminPhrase = String(out.adminPhrase == null ? '' : out.adminPhrase);
    out.feedback.maxLength = Math.max(40, Math.min(4000, Number(out.feedback.maxLength) || DEFAULTS.feedback.maxLength));
    out.feedback.maxPerHourPerIp = Math.max(1, Math.min(100, Number(out.feedback.maxPerHourPerIp) || DEFAULTS.feedback.maxPerHourPerIp));
    out.feedback.maxStored = Math.max(10, Math.min(5000, Number(out.feedback.maxStored) || DEFAULTS.feedback.maxStored));
    return out;
}

function loadRaw() {
    let cfg = { ...DEFAULTS, feedback: { ...DEFAULTS.feedback } };

    const candidates = [];
    if (process.env.SITE_CONFIG_PATH) {
        candidates.push(path.resolve(process.env.SITE_CONFIG_PATH));
    }
    candidates.push(path.join(boardDataRoot(), 'site-config.json'));
    candidates.push(path.join(ROOT, 'config', 'site.json'));

    for (const file of candidates) {
        const parsed = readJsonFile(file);
        if (parsed) {
            cfg = mergeConfig(cfg, parsed);
            cfg._source = file;
            break;
        }
    }

    if (process.env.SITE_ADMIN_PATH) {
        cfg.adminPath = normalizeAdminPath(process.env.SITE_ADMIN_PATH);
    }
    if (process.env.SITE_ADMIN_PHRASE != null && String(process.env.SITE_ADMIN_PHRASE).length > 0) {
        cfg.adminPhrase = String(process.env.SITE_ADMIN_PHRASE);
    }

    return cfg;
}

function getConfig() {
    if (!cached) cached = loadRaw();
    return cached;
}

/** Force reload (tests / after editing config without restart — call after write). */
function reloadConfig() {
    cached = null;
    return getConfig();
}

function adminConfigured() {
    return String(getConfig().adminPhrase || '').length >= 4;
}

function timingSafeEqualString(a, b) {
    const ba = Buffer.from(String(a), 'utf8');
    const bb = Buffer.from(String(b), 'utf8');
    if (ba.length !== bb.length) {
        const dummy = Buffer.alloc(32);
        try { crypto.timingSafeEqual(dummy, dummy); } catch (e) { /* ignore */ }
        return false;
    }
    return crypto.timingSafeEqual(ba, bb);
}

function verifyAdminPhrase(attempt) {
    const cfg = getConfig();
    if (!adminConfigured()) return false;
    return timingSafeEqualString(String(attempt || ''), cfg.adminPhrase);
}

function isAdminHtmlPath(urlPath) {
    const cfg = getConfig();
    const want = '/' + cfg.adminPath;
    const got = String(urlPath || '').split('?')[0].replace(/\/+$/, '') || '/';
    return got === want;
}

module.exports = {
    DEFAULTS,
    getConfig,
    reloadConfig,
    adminConfigured,
    verifyAdminPhrase,
    isAdminHtmlPath,
    boardDataRoot
};
