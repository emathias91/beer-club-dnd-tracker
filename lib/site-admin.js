/**
 * Global site-admin sessions (hidden console). In-memory tokens — fine for POC;
 * tenant cloud can replace with signed cookies / IdP later.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const siteConfig = require('./site-config');
const board = require('./board');
const store = require('./store');

const TTL_MS = 4 * 60 * 60 * 1000; // 4h
/** @type {Map<string, { exp: number }>} */
const sessions = new Map();
/** @type {Map<string, { count: number, last: number }>} */
const unlockFails = new Map();

const MAX_FAIL = 8;
const LOCK_MS = 60 * 1000;

function newToken() {
    return crypto.randomBytes(24).toString('hex');
}

function pruneSessions() {
    const now = Date.now();
    for (const [k, v] of sessions) {
        if (!v || v.exp < now) sessions.delete(k);
    }
}

function unlock(phrase, ip) {
    if (!siteConfig.adminConfigured()) {
        return { status: 503, error: 'Site admin is not configured. Set adminPhrase in site config.' };
    }
    const key = String(ip || 'unknown');
    const fail = unlockFails.get(key) || { count: 0, last: 0 };
    if (fail.count >= MAX_FAIL && Date.now() - fail.last < LOCK_MS) {
        return { status: 429, error: 'Too many attempts. Wait a minute.' };
    }
    if (!siteConfig.verifyAdminPhrase(phrase)) {
        fail.count += 1;
        fail.last = Date.now();
        unlockFails.set(key, fail);
        return { status: 401, error: 'Incorrect admin phrase.' };
    }
    unlockFails.delete(key);
    pruneSessions();
    const token = newToken();
    const exp = Date.now() + TTL_MS;
    sessions.set(token, { exp });
    return {
        status: 200,
        ok: true,
        adminToken: token,
        expiresAt: new Date(exp).toISOString()
    };
}

function resolveToken(token) {
    pruneSessions();
    const t = String(token || '');
    if (!t) return null;
    const row = sessions.get(t);
    if (!row || row.exp < Date.now()) {
        if (row) sessions.delete(t);
        return null;
    }
    return row;
}

function revokeToken(token) {
    sessions.delete(String(token || ''));
}

function listGamesAdmin() {
    const pub = board.listGamesPublic();
    const games = (pub.games || []).map((g) => {
        const root = board.gameRoot(g.id);
        let characterCount = 0;
        let campaigns = [];
        try {
            store.runWithDataRoot(root, () => {
                store.migrateIfNeeded();
            });
            let manifest = null;
            try {
                manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
            } catch (e) { /* empty game */ }
            const camps = (manifest && manifest.campaigns) || [];
            campaigns = camps.map((c) => {
                const cid = typeof c === 'string' ? c : (c.id || c);
                const cdir = path.join(root, 'campaign', String(cid), 'characters');
                let chars = 0;
                try {
                    chars = fs.readdirSync(cdir).filter((f) => f.endsWith('.json')).length;
                } catch (e) { /* empty */ }
                characterCount += chars;
                return {
                    id: String(cid),
                    name: (c && c.name) || String(cid),
                    characterCount: chars
                };
            });
        } catch (e) {
            campaigns = [];
        }
        return {
            id: g.id,
            name: g.name,
            systemLabel: g.systemLabel,
            pinConfigured: g.pinConfigured,
            campaignCount: g.campaignCount,
            characterCount,
            campaigns,
            lastExportedAt: g.lastExportedAt || null
        };
    });
    return { title: pub.title, games };
}

function gameSummary(gameId) {
    const meta = board.getGameMeta(gameId);
    if (!meta) return { status: 404, error: 'Game not found' };
    const root = board.gameRoot(gameId);
    let summary = {
        id: meta.id,
        name: meta.name,
        system: meta.system,
        systemLabel: meta.systemLabel,
        campaigns: []
    };
    try {
        store.runWithDataRoot(root, () => {
            store.migrateIfNeeded();
        });
        let manifest;
        try {
            manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
        } catch (e) {
            manifest = { campaigns: [] };
        }
        summary.campaigns = (manifest.campaigns || []).map((c) => {
            const cid = c.id;
            const chars = [];
            const cdir = path.join(root, 'campaign', String(cid), 'characters');
            try {
                for (const f of fs.readdirSync(cdir)) {
                    if (!f.endsWith('.json')) continue;
                    try {
                        const doc = JSON.parse(fs.readFileSync(path.join(cdir, f), 'utf8'));
                        const body = doc.data || doc;
                        chars.push({
                            id: path.basename(f, '.json'),
                            name: body.name || path.basename(f, '.json'),
                            level: body.level != null ? body.level : null,
                            hp: body.hp || null
                        });
                    } catch (e2) { /* skip */ }
                }
            } catch (e) { /* no chars */ }
            return {
                id: cid,
                name: c.name || cid,
                characters: chars
            };
        });
    } catch (e) {
        return { status: 500, error: 'Failed to read game: ' + e.message };
    }
    return { status: 200, game: summary };
}

module.exports = {
    unlock,
    resolveToken,
    revokeToken,
    listGamesAdmin,
    gameSummary
};
