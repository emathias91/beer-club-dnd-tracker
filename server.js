const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const store = require('./lib/store');
const board = require('./lib/board');
const siteConfig = require('./lib/site-config');
const feedback = require('./lib/feedback');
const siteAdmin = require('./lib/site-admin');

const PORT = Number(process.env.PORT) || 8080;
const ROOT = __dirname;
const MAX_BACKUPS = 30;
const MAX_MAP_BYTES = 25 * 1024 * 1024; // 25 MB

const MIME_TYPES = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf',
    '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2'
};

/** Maps live under DATA_DIR/maps (portable) with fallback to ROOT/maps. */
function mapsDir() {
    const primary = path.join(board.boardRoot(), 'maps');
    try {
        fs.mkdirSync(primary, { recursive: true });
        return primary;
    } catch (e) {
        const fallback = path.join(ROOT, 'maps');
        try { fs.mkdirSync(fallback, { recursive: true }); } catch (e2) { /* ignore */ }
        return fallback;
    }
}

function sanitizeMapFilename(name) {
    const base = path.basename(String(name || 'map.webp')).replace(/[^a-zA-Z0-9._-]+/g, '_');
    if (!base || base === '.' || base === '..') return 'map.webp';
    const ext = path.extname(base).toLowerCase();
    const allowed = ['.webp', '.png', '.jpg', '.jpeg', '.gif', '.svg'];
    if (!allowed.includes(ext)) return base + '.webp';
    return base;
}

function mapPublicUrl(filename) {
    return '/maps/' + encodeURIComponent(path.basename(filename));
}

function resolveMapFile(urlPath) {
    // /maps/foo.webp → mapsDir/foo.webp
    if (!urlPath.startsWith('/maps/')) return null;
    const raw = decodeURIComponent(urlPath.slice('/maps/'.length));
    const safe = path.basename(raw);
    if (!safe || safe === '.' || safe === '..') return null;
    const full = path.join(mapsDir(), safe);
    if (!full.startsWith(mapsDir() + path.sep) && full !== mapsDir()) return null;
    return full;
}
function dbPath() {
    return store.monolithPath();
}

/* ============================================================
   DM notes — PIN protected, separate file
   ============================================================ */

function dmPath() {
    // Per-game DM notes file (inside active game data root)
    return path.join(store.dataRoot(), 'dm_notes.json');
}

function readDm() {
    try {
        return JSON.parse(fs.readFileSync(dmPath(), 'utf8'));
    } catch (e) {
        return null;
    }
}

function writeDm(obj) {
    const target = dmPath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, target);
}

function hashPin(pin, salt) {
    return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

function pinValid(pin) {
    const dm = readDm();
    if (!dm || !dm.pinHash) return false;
    const attempt = Buffer.from(hashPin(pin, dm.salt), 'hex');
    const stored = Buffer.from(dm.pinHash, 'hex');
    if (attempt.length !== stored.length) return false;
    return crypto.timingSafeEqual(attempt, stored);
}

/**
 * DM Notes backups are kept separate from the general campaign-data backups
 * (store.createBackupSnapshot) and encrypted with a key derived from the DM
 * PIN — dm_notes.json holds the notes text in plaintext on disk (the PIN only
 * gates API access, not the raw file), and a plain backup copy would leak that
 * to anyone with filesystem access without needing the PIN at all.
 */
function dmNotesBackupsDir() {
    return path.join(store.dataRoot(), 'backups', 'dm-notes');
}

// Random suffix guards against two backups landing in the same millisecond
// and silently overwriting each other (see the equivalent note in lib/store.js).
function dmNotesBackupFileName(stamp) {
    return `dmnotes-backup-${stamp}-${crypto.randomBytes(3).toString('hex')}.json`;
}

/** Encrypts with the CURRENT dm.salt, stored alongside the ciphertext (salts
 *  aren't secret) so this backup stays decryptable even after a later
 *  change-pin rotates the live salt. */
function createDmNotesBackupSnapshot(pin) {
    const dm = readDm();
    if (!dm || !dm.pinHash) return null;
    const dir = dmNotesBackupsDir();
    fs.mkdirSync(dir, { recursive: true });

    const key = crypto.scryptSync(String(pin), dm.salt, 32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = zlib.gzipSync(Buffer.from(JSON.stringify({
        notes: dm.notes || '',
        updated: dm.updated || null
    }), 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = dmNotesBackupFileName(stamp);
    const record = {
        createdAt: nowIsoSafe(),
        salt: dm.salt,
        iv: iv.toString('base64'),
        authTag: authTag.toString('base64'),
        ciphertext: ciphertext.toString('base64')
    };
    fs.writeFileSync(path.join(dir, fileName), JSON.stringify(record), 'utf8');

    try {
        const all = fs.readdirSync(dir)
            .filter(f => f.startsWith('dmnotes-backup-') && f.endsWith('.json'))
            .sort();
        while (all.length > MAX_BACKUPS) {
            fs.unlinkSync(path.join(dir, all.shift()));
        }
    } catch (e) { /* best effort */ }

    return { fileName, createdAt: record.createdAt };
}

function listDmNotesBackups() {
    const dir = dmNotesBackupsDir();
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .filter(f => f.startsWith('dmnotes-backup-') && f.endsWith('.json'))
        .map(fileName => {
            const filePath = path.join(dir, fileName);
            let createdAt = null;
            try { createdAt = JSON.parse(fs.readFileSync(filePath, 'utf8')).createdAt; } catch (e) { /* ignore */ }
            return { fileName, createdAt, size: fs.statSync(filePath).size };
        })
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** A failed AES-GCM auth tag check IS the "wrong PIN" signal — no separate
 *  pinValid() needed, since the backup's own stored salt (not the live one)
 *  is what the key is derived from. */
function restoreDmNotesBackup(fileName, pin) {
    const safe = path.basename(String(fileName || ''));
    if (!safe || !safe.startsWith('dmnotes-backup-') || !safe.endsWith('.json')) {
        return { status: 404, error: 'Backup not found' };
    }
    const filePath = path.join(dmNotesBackupsDir(), safe);
    if (!fs.existsSync(filePath)) return { status: 404, error: 'Backup not found' };

    let record;
    try { record = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch (e) {
        return { status: 500, error: 'Backup file is corrupted' };
    }

    try {
        const key = crypto.scryptSync(String(pin), record.salt, 32);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(record.authTag, 'base64'));
        const plaintext = Buffer.concat([
            decipher.update(Buffer.from(record.ciphertext, 'base64')),
            decipher.final()
        ]);
        const { notes, updated } = JSON.parse(zlib.gunzipSync(plaintext).toString('utf8'));

        const dm = readDm() || {};
        dm.notes = notes || '';
        dm.updated = nowIsoSafe();
        writeDm(dm);
        return { status: 200, restoredFrom: safe, restoredAt: dm.updated, originalUpdated: updated };
    } catch (e) {
        return { status: 401, error: 'Incorrect PIN.' };
    }
}

const failures = new Map();
function throttled(ip) {
    const f = failures.get(ip);
    if (!f) return 0;
    if (f.count < 5) return 0;
    const waitMs = 30000 - (Date.now() - f.last);
    return waitMs > 0 ? Math.ceil(waitMs / 1000) : 0;
}
function noteFailure(ip) {
    const f = failures.get(ip) || { count: 0, last: 0 };
    f.count++;
    f.last = Date.now();
    failures.set(ip, f);
}
function clearFailures(ip) {
    failures.delete(ip);
}

// Writes the legacy monolith mirror (see the note on store.monolithPath()) — no
// longer takes its own rolling backup here; that's now store.createBackupSnapshot(),
// hooked into every split-layout write via writeDoc().
function saveStateSafely(body, callback) {
    const target = dbPath();
    try {
        const tmp = target + '.tmp';
        fs.writeFileSync(tmp, body, 'utf8');
        fs.renameSync(tmp, target);
        callback(null);
    } catch (err) {
        callback(err);
    }
}

/** Shared write path for a full-state replace (POST /api/state and its DM-gated admin variant). */
function persistFullState(body, res, savedBy) {
    let parsed;
    try {
        parsed = JSON.parse(body);
    } catch (e) {
        return json(res, 400, { error: 'Invalid JSON payload' });
    }
    if (!parsed || !Array.isArray(parsed.campaigns)) {
        return json(res, 400, { error: 'Refusing to save: campaigns must be an array' });
    }
    try {
        // Always write split layout + keep monolith backup mirror
        if (parsed.campaigns.length === 0) {
            // blank table: write empty manifest
            store.writeSplitFromState({
                campaigns: [],
                activeCampaignId: '',
                combatants: parsed.combatants || [],
                activeCombatantIndex: parsed.activeCombatantIndex || 0,
                combatRound: parsed.combatRound || 1,
                rollHistory: parsed.rollHistory || []
            }, savedBy);
        } else {
            store.writeSplitFromState(parsed, savedBy);
        }
        saveStateSafely(body, (err) => {
            if (err) console.warn('monolith mirror save failed:', err.message);
            json(res, 200, { success: true, schemaVersion: store.SCHEMA_VERSION });
        });
    } catch (e) {
        console.error(e);
        return json(res, 500, { error: 'Failed to save campaign state' });
    }
}

function json(res, code, obj) {
    const b = JSON.stringify(obj);
    res.writeHead(code, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
    });
    res.end(b);
}

function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        let body = '';
        let tooBig = false;
        req.on('data', chunk => {
            body += chunk.toString();
            if (body.length > limit) {
                tooBig = true;
                req.destroy();
            }
        });
        req.on('end', () => {
            if (tooBig) return reject(Object.assign(new Error('too_large'), { status: 413 }));
            resolve(body);
        });
        req.on('error', reject);
    });
}

function sessionToken(req, parsed) {
    return req.headers['x-session-token']
        || (parsed && parsed.sessionToken)
        || '';
}

/** Observability (P3 #18): resolve { label, role } for stamping lastSavedBy on writes. */
function resolveSavedBy(req, parsed) {
    const sess = store.getSession(sessionToken(req, parsed));
    return { label: (sess && sess.label) || 'Unknown', role: (sess && sess.role) || null };
}

function gameAccessToken(req, parsed) {
    return req.headers['x-game-token']
        || (parsed && parsed.gameAccessToken)
        || '';
}

function match(urlPath, pattern) {
    // pattern like /api/characters/:campaignId/:charId
    const pp = pattern.split('/').filter(Boolean);
    const up = urlPath.split('/').filter(Boolean);
    if (pp.length !== up.length) return null;
    const params = {};
    for (let i = 0; i < pp.length; i++) {
        if (pp[i].startsWith(':')) params[pp[i].slice(1)] = decodeURIComponent(up[i]);
        else if (pp[i] !== up[i]) return null;
    }
    return params;
}

// Startup: board registry + per-game migrate
try {
    board.ensureReady();
    const b = board.readBoard();
    console.log('[boot] Game board ready —', (b.games || []).map(g => g.id).join(', '));
    for (const g of b.games || []) {
        store.runWithDataRoot(board.gameRoot(g.id), () => {
            const m = store.migrateIfNeeded();
            if (m.migrated) console.log('[boot] Split-file migration complete for', g.id);
        });
    }
} catch (e) {
    console.error('[boot] board/migrate failed:', e);
}

try {
    const sc = siteConfig.getConfig();
    console.log(
        '[boot] site-ops config:',
        sc._source || '(defaults only)',
        '| path=/'+ sc.adminPath,
        '| phraseConfigured=' + siteConfig.adminConfigured()
    );
    if (!siteConfig.adminConfigured()) {
        console.warn('[boot] site-ops unlock will fail until adminPhrase is set in config/site.json, DATA_DIR/site-config.json, or SITE_ADMIN_PHRASE');
    }
} catch (e) {
    console.error('[boot] site-config load failed:', e);
}

const server = http.createServer(async (req, res) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    const urlPath = req.url.split('?')[0];

    try {
        /* ---------- Game Board (no table token) ---------- */
        if (urlPath === '/api/board' && req.method === 'GET') {
            return json(res, 200, board.listGamesPublic());
        }
        if (urlPath === '/api/board/unlock' && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = board.unlockGame(p.gameId, p.pin, ip);
            return json(res, result.status, result);
        }
        if (urlPath === '/api/board/setup-pin' && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = board.setupGamePin(p.gameId, p.pin, ip);
            return json(res, result.status, result);
        }
        if (urlPath === '/api/board/create-game' && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = board.createGame({
                name: p.name,
                pin: p.pin,
                pinConfirm: p.pinConfirm,
                dmPin: p.dmPin,
                dmPinConfirm: p.dmPinConfirm,
                system: p.system,
                systemLabel: p.systemLabel,
                template: p.template
            }, ip);
            return json(res, result.status, result);
        }
        if (urlPath === '/api/board/import-game' && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            let body;
            try {
                body = await readBody(req, 25 * 1024 * 1024);
            } catch (e) {
                return json(res, e.status || 500, { error: e.message });
            }
            let p;
            try { p = JSON.parse(body || '{}'); } catch (e) {
                return json(res, 400, { error: 'Invalid JSON' });
            }
            const result = board.importGame(p, ip);
            if (result.status !== 200) {
                return json(res, result.status, result);
            }
            // Write imported campaign payload under the new game root
            try {
                await store.runWithDataRoot(board.gameRoot(result.gameId), async () => {
                    store.migrateIfNeeded();
                    store.writeSplitFromState(result.importedState);
                });
            } catch (e) {
                console.error('import-game state write failed', e);
                board.deleteGame(result.gameId);
                return json(res, 500, { error: 'Imported pins but failed to write campaign data: ' + e.message });
            }
            return json(res, 200, {
                status: 200,
                gameAccessToken: result.gameAccessToken,
                gameId: result.gameId,
                gameName: result.gameName,
                system: result.system,
                systemLabel: result.systemLabel,
                expiresAt: result.expiresAt,
                pinsRestored: result.pinsRestored
            });
        }
        if (urlPath === '/api/board/leave' && req.method === 'POST') {
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            board.revokeAccessToken(gameAccessToken(req, p));
            return json(res, 200, { ok: true });
        }

        /* Health (no auth) — for Docker/Azure probes */
        if (urlPath === '/api/health' && req.method === 'GET') {
            return json(res, 200, {
                ok: true,
                port: PORT,
                dataDir: board.boardRoot(),
                mapsDir: mapsDir(),
                node: process.version
            });
        }

        /* ---------- Playtest feedback (public, rate-limited) ---------- */
        if (urlPath === '/api/feedback' && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            let raw;
            try {
                raw = await readBody(req, 8 * 1024);
            } catch (e) {
                return json(res, e.status || 500, { error: e.message || 'Body too large' });
            }
            let p;
            try { p = JSON.parse(raw || '{}'); } catch (e) {
                return json(res, 400, { error: 'Invalid JSON' });
            }
            const result = feedback.submitFeedback({
                message: p.message,
                contact: p.contact,
                page: p.page,
                gameId: p.gameId,
                ip,
                userAgent: req.headers['user-agent']
            });
            return json(res, result.status, result);
        }

        /* ---------- Hidden site admin (no in-app link) ---------- */
        if (urlPath === '/api/site-admin/unlock' && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            const raw = await readBody(req, 4 * 1024);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) {
                return json(res, 400, { error: 'Invalid JSON' });
            }
            const unlocked = siteAdmin.unlock(p.phrase, ip);
            return json(res, unlocked.status, unlocked);
        }
        if (urlPath.startsWith('/api/site-admin')) {
            const token = req.headers['x-site-admin-token'] || '';
            if (!siteAdmin.resolveToken(token)) {
                return json(res, 401, { error: 'Site admin session required', code: 'site_admin_auth' });
            }
            if (urlPath === '/api/site-admin/logout' && req.method === 'POST') {
                siteAdmin.revokeToken(token);
                return json(res, 200, { ok: true });
            }
            if (urlPath === '/api/site-admin/feedback' && req.method === 'GET') {
                return json(res, 200, feedback.listFeedback());
            }
            if (urlPath === '/api/site-admin/feedback/clear' && req.method === 'POST') {
                const raw = await readBody(req, 4 * 1024);
                let p; try { p = JSON.parse(raw || '{}'); } catch (e) {
                    return json(res, 400, { error: 'Invalid JSON' });
                }
                const result = feedback.clearFeedback({ id: p.id || null });
                return json(res, result.status, result);
            }
            if (urlPath === '/api/site-admin/games' && req.method === 'GET') {
                return json(res, 200, siteAdmin.listGamesAdmin());
            }
            {
                const params = match(urlPath, '/api/site-admin/games/:gameId');
                if (params && req.method === 'GET') {
                    const result = siteAdmin.gameSummary(params.gameId);
                    return json(res, result.status, result);
                }
            }
            return json(res, 404, { error: 'Unknown site-admin route' });
        }

        /* Hidden admin HTML — path from config (default /site-ops); not linked in UI */
        if (req.method === 'GET' && siteConfig.isAdminHtmlPath(urlPath)) {
            return serveSiteAdminHtml(res);
        }

        /* Map file existence check (table token) */
        if (urlPath === '/api/maps/check' && req.method === 'GET') {
            const access = board.resolveAccessToken(gameAccessToken(req, null));
            if (!access) {
                return json(res, 401, { error: 'Game table locked', code: 'game_auth' });
            }
            const q = (req.url.split('?')[1] || '');
            const params = new URLSearchParams(q);
            const name = params.get('path') || params.get('name') || '';
            const rel = String(name).replace(/^\/maps\//, '');
            const full = path.join(mapsDir(), path.basename(rel));
            const rootFallback = path.join(ROOT, path.basename(rel));
            const exists = (fs.existsSync(full) && fs.statSync(full).isFile())
                || (fs.existsSync(rootFallback) && fs.statSync(rootFallback).isFile());
            return json(res, 200, {
                exists,
                path: exists ? mapPublicUrl(path.basename(rel)) : null,
                mapsDir: mapsDir()
            });
        }

        /* Upload map into DATA_DIR/maps — table token + DM seat (sessions live under game root). */
        if (urlPath === '/api/maps/upload' && req.method === 'POST') {
            const access = board.resolveAccessToken(gameAccessToken(req, null));
            if (!access) {
                return json(res, 401, { error: 'Game table locked', code: 'game_auth' });
            }
            return await store.runWithDataRoot(board.gameRoot(access.gameId), async () => {
                const seatTok = sessionToken(req, null);
                const sess = store.getSession(seatTok);
                if (!sess || sess.role !== 'dm') {
                    return json(res, 403, {
                        error: 'Only the DM can upload a campaign map.',
                        reason: 'dm_required'
                    });
                }
                let body;
                try {
                    body = await readBody(req, MAX_MAP_BYTES * 1.4);
                } catch (e) {
                    return json(res, e.status || 413, { error: e.message || 'Upload too large' });
                }
                let parsed;
                try {
                    parsed = JSON.parse(body || '{}');
                } catch (e) {
                    return json(res, 400, { error: 'Expected JSON { filename, dataBase64 }' });
                }
                const filename = sanitizeMapFilename(parsed.filename || parsed.name || 'campaign-map.webp');
                const b64 = String(parsed.dataBase64 || parsed.data || '').replace(/^data:[^;]+;base64,/, '');
                if (!b64) return json(res, 400, { error: 'Missing dataBase64' });
                let buf;
                try {
                    buf = Buffer.from(b64, 'base64');
                } catch (e) {
                    return json(res, 400, { error: 'Invalid base64' });
                }
                if (!buf.length) return json(res, 400, { error: 'Empty file' });
                if (buf.length > MAX_MAP_BYTES) {
                    return json(res, 413, { error: 'Map too large (max 25 MB)' });
                }
                // Maps directory is shared at board root (not per-game session file tree).
                const dest = path.join(mapsDir(), filename);
                try {
                    fs.writeFileSync(dest, buf);
                } catch (e) {
                    console.error('map upload write failed', e);
                    return json(res, 500, { error: 'Failed to save map file' });
                }
                return json(res, 200, {
                    ok: true,
                    filename,
                    url: mapPublicUrl(filename),
                    bytes: buf.length
                });
            });
        }

        /* ---------- Table APIs require game unlock token ---------- */
        const isTableApi = urlPath.startsWith('/api/')
            && !urlPath.startsWith('/api/board')
            && urlPath !== '/api/feedback'
            && !urlPath.startsWith('/api/site-admin')
            && urlPath !== '/api/health';
        if (isTableApi) {
            const access = board.resolveAccessToken(gameAccessToken(req, null));
            if (!access) {
                return json(res, 401, {
                    error: 'Game table locked. Unlock from the Beer Club Game Board first.',
                    code: 'game_auth'
                });
            }
            const gameDataRoot = board.gameRoot(access.gameId);
            return await store.runWithDataRoot(gameDataRoot, async () => {
                await handleTableApi(req, res, urlPath, access);
            });
        }

        /* ---------- Static files ---------- */
        await serveStatic(req, res, urlPath);
    } catch (e) {
        console.error('Request error:', e);
        if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
    }
});

async function handleTableApi(req, res, urlPath, access) {
        // Observability (P3 #18): the top-level request log (below) fires before the
        // game/seat is known; this one names the game and resolved seat identity —
        // header-only (no body parsed yet), which covers the vast majority of real
        // traffic since the client always sends X-Session-Token when a seat is claimed.
        {
            const sess = store.getSession(sessionToken(req, null));
            const who = sess ? `${sess.role}${sess.label ? ':' + sess.label : ''}` : 'no-seat';
            console.log(`[${new Date().toISOString()}] [${access.gameId}] ${req.method} ${urlPath} seat=${who}`);
        }

        /* ---------- Entry / seats ---------- */
        if (urlPath === '/api/entry' && req.method === 'GET') {
            const entry = store.buildEntry();
            entry.gameId = access.gameId;
            entry.gameName = (board.getGameMeta(access.gameId) || {}).name || access.gameId;
            return json(res, 200, entry);
        }

        if (urlPath === '/api/seats/claim' && req.method === 'POST') {
            const raw = await readBody(req, 1e6);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = store.claimSeat({
                campaignId: p.campaignId,
                characterId: p.characterId,
                label: p.label,
                steal: !!p.steal,
                passphrase: p.passphrase
            });
            return json(res, result.status, result);
        }

        if (urlPath === '/api/seats/dm' && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            const raw = await readBody(req, 1e6);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const wait = throttled(ip);
            if (wait > 0) return json(res, 429, { error: `Too many attempts. Try again in ${wait}s.` });
            const dm = readDm();
            const configured = !!(dm && dm.pinHash);
            if (!configured) {
                // Bootstrap DM seat so only a DM can set the notes PIN (dm-notes APIs require DM seat).
                // New games already write DM PIN at create-game; this path is for legacy / wiped notes.
                const result = store.claimDmSeat({ label: p.label || 'DM' });
                return json(res, 200, Object.assign({}, result, {
                    needsDmPinSetup: true,
                    message: 'DM seat granted. Set the DM Notes PIN before unlocking private notes.'
                }));
            }
            if (!p.pin || String(p.pin).length < 4) {
                return json(res, 400, { error: 'Enter the DM PIN.' });
            }
            if (!pinValid(p.pin)) {
                noteFailure(ip);
                return json(res, 401, { error: 'Incorrect DM PIN.' });
            }
            clearFailures(ip);
            const result = store.claimDmSeat({ label: p.label || 'DM' });
            return json(res, 200, result);
        }

        if (urlPath === '/api/seats/heartbeat' && req.method === 'POST') {
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const token = sessionToken(req, p);
            const result = store.heartbeat(token);
            return json(res, result.status, result);
        }

        if (urlPath === '/api/seats/release' && req.method === 'POST') {
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const token = sessionToken(req, p);
            store.releaseSession(token);
            return json(res, 200, { ok: true });
        }

        /* ---------- Exports ---------- */
        // Full DM package (PIN material + DM notes) — DM seat required
        if (urlPath === '/api/export-package' && req.method === 'GET') {
            const seatTok = sessionToken(req, {});
            const sess = store.getSession(seatTok);
            if (!sess || sess.role !== 'dm') {
                return json(res, 403, {
                    error: 'Full game export (with PIN material and DM notes) requires a DM seat. Use Export Player Copy instead.'
                });
            }
            store.migrateIfNeeded();
            const snap = store.buildSnapshot(null, { sessionToken: seatTok });
            if (!snap) return json(res, 404, { error: 'No state initialized' });
            const meta = board.getGameMeta(access.gameId) || {};
            const tableAccess = board.readAccessRecord(access.gameId);
            const dm = board.readDmRecord(access.gameId);
            const exportedAt = board.markGameExported(access.gameId);
            const pkg = {
                schemaHint: 'beer-club-dnd-game-v2',
                exportKind: 'dm_full',
                exportedAt,
                gameName: meta.name || access.gameId,
                system: meta.system || 'dnd5e',
                systemLabel: meta.systemLabel || 'D&D',
                template: meta.template || 'dnd5e',
                tableAccess: tableAccess && tableAccess.pinHash ? {
                    pinHash: tableAccess.pinHash,
                    salt: tableAccess.salt,
                    createdAt: tableAccess.createdAt || null
                } : null,
                dmAccess: dm && dm.pinHash ? {
                    pinHash: dm.pinHash,
                    salt: dm.salt,
                    notes: dm.notes || '',
                    updated: dm.updated || null,
                    createdAt: dm.createdAt || null
                } : null,
                campaigns: snap.campaigns,
                activeCampaignId: snap.activeCampaignId,
                combatants: snap.combatants,
                activeCombatantIndex: snap.activeCombatantIndex,
                combatRound: snap.combatRound,
                rollHistory: snap.rollHistory
            };
            return json(res, 200, pkg);
        }

        // Player-only export — own character sheet + shared map/game data (no other PCs)
        if (urlPath === '/api/export-player' && req.method === 'GET') {
            store.migrateIfNeeded();
            const seatTok = sessionToken(req, {});
            const pkg = store.buildPlayerExportPayload({ sessionToken: seatTok });
            if (!pkg) return json(res, 404, { error: 'No state initialized' });
            if (pkg.error) {
                return json(res, pkg.status || 403, { error: pkg.message || 'Player export failed' });
            }
            const meta = board.getGameMeta(access.gameId) || {};
            pkg.gameName = meta.name || access.gameId;
            pkg.system = meta.system || 'dnd5e';
            pkg.systemLabel = meta.systemLabel || 'D&D';
            return json(res, 200, pkg);
        }

        if (urlPath === '/api/export-status' && req.method === 'GET') {
            const st = board.getExportStatus(access.gameId);
            return json(res, st.status, st);
        }

        if (urlPath === '/api/game/delete' && req.method === 'POST') {
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const seatTok = sessionToken(req, p);
            const sess = store.getSession(seatTok);
            if (!sess || sess.role !== 'dm') {
                return json(res, 403, { error: 'Delete Game requires a DM seat.' });
            }
            const result = board.deleteGame(access.gameId);
            if (result.status === 200) {
                board.revokeAccessToken(gameAccessToken(req, p));
            }
            return json(res, result.status, result);
        }

        /* ---------- Snapshot ---------- */
        if (urlPath === '/api/snapshot' && req.method === 'GET') {
            store.migrateIfNeeded();
            const snap = store.buildSnapshot(null, { sessionToken: sessionToken(req, {}) });
            if (!snap) return json(res, 404, { error: 'No state initialized' });
            return json(res, 200, snap);
        }

        /* ---------- Character APIs ---------- */
        let params;

        params = match(urlPath, '/api/characters/:campaignId/:charId/offers/:offerId/accept');
        if (params && req.method === 'POST') {
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = store.acceptOffer(params.campaignId, params.charId, params.offerId, sessionToken(req, p));
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/characters/:campaignId/:charId/offers/:offerId/deny');
        if (params && req.method === 'POST') {
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = store.denyOffer(params.campaignId, params.charId, params.offerId, sessionToken(req, p));
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/characters/:campaignId/:charId/ack-dm-force');
        if (params && req.method === 'POST') {
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = store.ackDmForce(params.campaignId, params.charId, sessionToken(req, p));
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/characters/:campaignId/:charId/dm-lock');
        if (params && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const sess = store.getSession(sessionToken(req, p));
            const dmOk = (sess && sess.role === 'dm') || pinValid(p.pin);
            if (!dmOk) {
                if (p.pin) noteFailure(ip);
                return json(res, 401, { error: 'DM authorization required' });
            }
            const result = store.setDmEditLock(params.campaignId, params.charId, true, p.note);
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/characters/:campaignId/:charId/dm-unlock');
        if (params && req.method === 'POST') {
            const ip = req.socket.remoteAddress || 'unknown';
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const sess = store.getSession(sessionToken(req, p));
            const dmOk = (sess && sess.role === 'dm') || pinValid(p.pin);
            if (!dmOk) {
                if (p.pin) noteFailure(ip);
                return json(res, 401, { error: 'DM authorization required' });
            }
            const result = store.setDmEditLock(params.campaignId, params.charId, false);
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/characters/:campaignId/:charId/transfer-equipment');
        if (params && req.method === 'POST') {
            const raw = await readBody(req, 1 * 1024 * 1024);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = store.transferEquipment(params.campaignId, {
                fromCharId: params.charId,
                toCharId: p.toCharId,
                itemKey: p.itemKey,
                quantity: p.quantity,
                fromBaseRevision: p.fromBaseRevision,
                toBaseRevision: p.toBaseRevision,
                sessionToken: sessionToken(req, p)
            });
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/characters/:campaignId/:charId');
        if (params && req.method === 'PUT') {
            const raw = await readBody(req, 25 * 1024 * 1024);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = store.putCharacter(params.campaignId, params.charId, {
                baseRevision: p.baseRevision,
                data: p.data,
                sessionToken: sessionToken(req, p)
            });
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/combat/:campaignId');
        if (params && req.method === 'PUT') {
            const raw = await readBody(req, 25 * 1024 * 1024);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = store.putCombat(params.campaignId, p.baseRevision, p.data, sessionToken(req, p));
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/map/:campaignId');
        if (params && req.method === 'PUT') {
            const raw = await readBody(req, 10 * 1024 * 1024);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const result = store.putMap(params.campaignId, p.baseRevision, p.data, sessionToken(req, p));
            return json(res, result.status, result);
        }

        params = match(urlPath, '/api/meta/:campaignId');
        if (params && req.method === 'PUT') {
            const raw = await readBody(req, 10 * 1024 * 1024);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            // Changing mapImage is DM-only (shared table asset), same as upload.
            if (p.data && Object.prototype.hasOwnProperty.call(p.data, 'mapImage')) {
                const sess = store.getSession(sessionToken(req, p));
                let currentImage = '';
                try {
                    const doc = store.readDoc(store.metaPath(params.campaignId));
                    currentImage = (doc && doc.data && doc.data.mapImage) || '';
                } catch (e) { /* ignore */ }
                const nextImage = p.data.mapImage == null ? '' : String(p.data.mapImage);
                if (nextImage !== String(currentImage || '')) {
                    if (!sess || sess.role !== 'dm') {
                        return json(res, 403, {
                            error: 'Only the DM can change the campaign map image.',
                            reason: 'dm_required'
                        });
                    }
                }
            }
            const result = store.putMeta(params.campaignId, p.baseRevision, p.data, sessionToken(req, p));
            return json(res, result.status, result);
        }

        /* ---------- Full state (import/export/compat) ---------- */
        if (urlPath === '/api/state') {
            if (req.method === 'GET') {
                store.migrateIfNeeded();
                const snap = store.buildSnapshot(null, { sessionToken: sessionToken(req, {}) });
                if (!snap) {
                    return fs.readFile(dbPath(), 'utf8', (err, data) => {
                        if (err) {
                            const code = err.code === 'ENOENT' ? 404 : 500;
                            return json(res, code, { error: code === 404 ? 'No state initialized' : err.code });
                        }
                        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                        res.end(data);
                    });
                }
                // strip internal-only heavy fields for old clients optional — keep extras
                return json(res, 200, {
                    campaigns: snap.campaigns,
                    activeCampaignId: snap.activeCampaignId,
                    combatants: snap.combatants,
                    activeCombatantIndex: snap.activeCombatantIndex,
                    combatRound: snap.combatRound,
                    rollHistory: snap.rollHistory
                });
            }
            if (req.method === 'POST') {
                let body;
                try {
                    body = await readBody(req, 25 * 1024 * 1024);
                } catch (e) {
                    return json(res, e.status || 500, { error: e.message });
                }
                return persistFullState(body, res, resolveSavedBy(req, null));
            }
            return json(res, 405, { error: 'Method Not Allowed' });
        }

        // Admin-only full-state replace: same write path as POST /api/state, but
        // requires a DM seat. Used by Import, Delete Campaign, and Clone Campaign —
        // the plain /api/state POST above stays open because ordinary gameplay
        // saves (character/map/combat edits) fall back to it too when a piece-save
        // isn't available yet, and any seat must be able to make those.
        if (urlPath === '/api/state/admin-replace' && req.method === 'POST') {
            let body;
            try {
                body = await readBody(req, 25 * 1024 * 1024);
            } catch (e) {
                return json(res, e.status || 500, { error: e.message });
            }
            const sess = store.getSession(sessionToken(req, null));
            if (!sess || sess.role !== 'dm') {
                return json(res, 403, {
                    error: 'DM seat required for this action.',
                    reason: 'dm_required'
                });
            }
            return persistFullState(body, res, { label: sess.label || 'DM', role: sess.role });
        }

        /* ---------- Rolling backups (split-layout snapshots; DM seat only) ---------- */
        if (urlPath === '/api/backups' && req.method === 'GET') {
            const sess = store.getSession(sessionToken(req, null));
            if (!sess || sess.role !== 'dm') {
                return json(res, 403, { error: 'DM seat required.', reason: 'dm_required' });
            }
            return json(res, 200, { backups: store.listBackups() });
        }

        if (urlPath === '/api/backups/create' && req.method === 'POST') {
            const sess = store.getSession(sessionToken(req, null));
            if (!sess || sess.role !== 'dm') {
                return json(res, 403, { error: 'DM seat required.', reason: 'dm_required' });
            }
            const result = store.createBackupSnapshot({ force: true, reason: 'manual' });
            if (!result) return json(res, 500, { error: 'Backup failed — no campaign data to snapshot yet.' });
            return json(res, 200, result);
        }

        if (urlPath === '/api/backups/restore' && req.method === 'POST') {
            const raw = await readBody(req, 1e5);
            let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
            const sess = store.getSession(sessionToken(req, p));
            if (!sess || sess.role !== 'dm') {
                return json(res, 403, { error: 'DM seat required.', reason: 'dm_required' });
            }
            const result = store.restoreBackup(p.filename);
            return json(res, result.status, result);
        }

        /* ---------- DM notes (PIN + DM seat; never player seats) ---------- */
        if (urlPath.startsWith('/api/dm-notes')) {
            const ip = req.socket.remoteAddress || 'unknown';
            const send = (code, obj) => json(res, code, obj);

            // Ethan #2: PIN alone is not enough — must hold the DM seat.
            function requireDmSeatSession(parsed) {
                const seatTok = sessionToken(req, parsed || {});
                const sess = store.getSession(seatTok);
                if (!sess || sess.role !== 'dm') {
                    return {
                        ok: false,
                        response: () => send(403, {
                            error: 'DM Notes require a DM seat. Enter as DM first.',
                            needsDmSeat: true
                        })
                    };
                }
                return { ok: true, sess };
            }

            if (urlPath === '/api/dm-notes/status' && req.method === 'GET') {
                const gate = requireDmSeatSession({});
                if (!gate.ok) return gate.response();
                const dm = readDm();
                return send(200, { configured: !!(dm && dm.pinHash) });
            }

            // Listing metadata only (timestamp + size) — no PIN needed, matches
            // /api/dm-notes/status's seat-only gate; content stays encrypted.
            if (urlPath === '/api/dm-notes/backups' && req.method === 'GET') {
                const gate = requireDmSeatSession({});
                if (!gate.ok) return gate.response();
                return send(200, { backups: listDmNotesBackups() });
            }

            if (urlPath === '/api/dm-notes/backups/restore' && req.method === 'POST') {
                const raw = await readBody(req, 1e5);
                let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return send(400, { error: 'Invalid JSON' }); }
                const gate = requireDmSeatSession(p);
                if (!gate.ok) return gate.response();
                const wait = throttled(ip);
                if (wait > 0) return send(429, { error: `Too many attempts. Try again in ${wait}s.` });
                const result = restoreDmNotesBackup(p.filename, p.pin);
                if (result.status === 401) noteFailure(ip); else clearFailures(ip);
                return send(result.status, result);
            }

            if (req.method === 'POST') {
                const raw = await readBody(req, 2e6);
                let p; try { p = JSON.parse(raw || '{}'); } catch (e) { return send(400, { error: 'Invalid JSON' }); }
                const gate = requireDmSeatSession(p);
                if (!gate.ok) return gate.response();
                const wait = throttled(ip);
                if (wait > 0) return send(429, { error: `Too many attempts. Try again in ${wait}s.` });

                if (urlPath === '/api/dm-notes/setup') {
                    const pin = String(p.pin || '');
                    if (pin.length < 4) return send(400, { error: 'PIN must be at least 4 characters.' });
                    if (readDm() && readDm().pinHash) return send(409, { error: 'Already configured' });
                    const salt = crypto.randomBytes(16).toString('hex');
                    writeDm({ pinHash: hashPin(pin, salt), salt, notes: p.notes || '', updated: nowIsoSafe() });
                    try { createDmNotesBackupSnapshot(pin); } catch (e) { /* best effort */ }
                    return send(200, { ok: true });
                }
                if (urlPath === '/api/dm-notes/unlock') {
                    if (!pinValid(p.pin)) {
                        noteFailure(ip);
                        return send(401, { error: 'Incorrect PIN.' });
                    }
                    clearFailures(ip);
                    const dm = readDm();
                    return send(200, { notes: (dm && dm.notes) || '', updated: dm && dm.updated });
                }
                if (urlPath === '/api/dm-notes/save') {
                    if (!pinValid(p.pin)) {
                        noteFailure(ip);
                        return send(401, { error: 'Incorrect PIN.' });
                    }
                    clearFailures(ip);
                    const dm = readDm() || {};
                    dm.notes = p.notes || '';
                    dm.updated = nowIsoSafe();
                    writeDm(dm);
                    try { createDmNotesBackupSnapshot(p.pin); } catch (e) { /* best effort */ }
                    return send(200, { ok: true, updated: dm.updated });
                }
                if (urlPath === '/api/dm-notes/change-pin') {
                    const next = String(p.newPin || '');
                    if (next.length < 4) return send(400, { error: 'PIN must be at least 4 characters.' });
                    if (!pinValid(p.pin)) {
                        noteFailure(ip);
                        return send(401, { error: 'Incorrect PIN.' });
                    }
                    clearFailures(ip);
                    const dm = readDm() || {};
                    const salt = crypto.randomBytes(16).toString('hex');
                    dm.salt = salt;
                    dm.pinHash = hashPin(next, salt);
                    writeDm(dm);
                    return send(200, { ok: true });
                }
                return send(404, { error: 'Unknown DM notes action' });
            }
            return send(405, { error: 'Method Not Allowed' });
        }

        return json(res, 404, { error: 'Not found' });
}

function nowIsoSafe() {
    return new Date().toISOString();
}

function serveSiteAdminHtml(res) {
    const filePath = path.join(ROOT, 'site-admin.html');
    fs.readFile(filePath, (error, content) => {
        if (error) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('Site admin page missing');
            return;
        }
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store'
        });
        res.end(content);
    });
}

/** Public browser assets only — never serve the whole repo tree. */
const PUBLIC_ROOT_FILES = new Set([
    'index.html',
    'app.js',
    'data.js',
    'seat-entry.js',
    'style.css'
]);
// site-admin.html is served only via configured adminPath — not as a public root file.
const MAP_IMAGE_EXTS = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif', '.svg']);

function isPublicStaticPath(relPosix) {
    const cleaned = String(relPosix || '').replace(/^\/+/, '');
    if (!cleaned || cleaned === 'index.html') return true;
    if (PUBLIC_ROOT_FILES.has(cleaned)) return true;
    if (cleaned === 'js' || cleaned.startsWith('js/')) {
        const rest = cleaned === 'js' ? '' : cleaned.slice(3);
        if (!rest || rest.includes('..') || rest.includes('/')) return false;
        return rest.endsWith('.js');
    }
    return false;
}

async function serveStatic(req, res, urlPath) {
        let decoded;
        try {
            decoded = decodeURIComponent(urlPath);
        } catch (e) {
            res.writeHead(400, { 'Content-Type': 'text/html' });
            res.end('<h1>400 Bad Request</h1><p>Malformed URL.</p>', 'utf-8');
            return;
        }

        const normalized = path.posix.normalize('/' + String(decoded).replace(/^\/+/, ''));

        // Portable maps: /maps/<file> from DATA_DIR/maps (then ROOT/maps) — images only
        if (normalized === '/maps' || normalized.startsWith('/maps/')) {
            const mapFile = resolveMapFile(normalized === '/maps' ? '/maps/' : normalized);
            if (!mapFile) {
                res.writeHead(400, { 'Content-Type': 'text/plain' });
                res.end('Bad map path');
                return;
            }
            const ext = path.extname(mapFile).toLowerCase();
            if (!MAP_IMAGE_EXTS.has(ext)) {
                res.writeHead(403, { 'Content-Type': 'text/plain' });
                res.end('Only image map files are allowed.');
                return;
            }
            const tryPaths = [
                mapFile,
                path.join(ROOT, 'maps', path.basename(mapFile))
            ];
            const legacyRoot = path.join(ROOT, path.basename(mapFile));
            if (MAP_IMAGE_EXTS.has(path.extname(legacyRoot).toLowerCase())) {
                tryPaths.push(legacyRoot);
            }
            for (const p of tryPaths) {
                try {
                    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
                        const contentType = MIME_TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream';
                        const content = fs.readFileSync(p);
                        res.writeHead(200, {
                            'Content-Type': contentType,
                            'Cache-Control': 'public, max-age=3600'
                        });
                        res.end(content);
                        return;
                    }
                } catch (e) { /* try next */ }
            }
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('Map not found. Place files in the maps volume or upload from the app.');
            return;
        }

        let rel = normalized === '/' ? 'index.html' : normalized.replace(/^\//, '');
        if (rel.endsWith('/')) rel += 'index.html';

        if (!isPublicStaticPath(rel)) {
            res.writeHead(403, { 'Content-Type': 'text/html' });
            res.end('<h1>403 Forbidden</h1><p>Not a public asset.</p>', 'utf-8');
            return;
        }

        const filePath = path.resolve(ROOT, rel);
        if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
            res.writeHead(403, { 'Content-Type': 'text/html' });
            res.end('<h1>403 Forbidden</h1>', 'utf-8');
            return;
        }

        const extname = String(path.extname(filePath)).toLowerCase();
        const contentType = MIME_TYPES[extname] || 'application/octet-stream';

        fs.readFile(filePath, (error, content) => {
            if (error) {
                if (error.code === 'ENOENT') {
                    res.writeHead(404, { 'Content-Type': 'text/html' });
                    res.end('<h1>404 Not Found</h1>', 'utf-8');
                } else {
                    res.writeHead(500);
                    res.end(`Server error: ${error.code}\n`);
                }
            } else {
                res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
                res.end(content, 'utf-8');
            }
        });
}

server.listen(PORT, '0.0.0.0', () => {
    console.log('==================================================');
    console.log('Beer Club Game Board');
    console.log(`Listening on 0.0.0.0:${PORT}`);
    console.log(`Board data: ${board.boardRoot()}`);
    console.log(`Maps dir:   ${mapsDir()}`);
    console.log(`Node:       ${process.version}`);
    try {
        const b = board.listGamesPublic();
        console.log(`Games: ${b.games.map(g => g.id).join(', ') || '(none)'}`);
    } catch (e) { /* ignore */ }
    console.log(`Keeping up to ${MAX_BACKUPS} rolling backups per game (campaign data + DM notes, each capped separately).`);
    console.log('==================================================');
});

