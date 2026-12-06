/**
 * Versioned multi-file campaign store (middle path).
 * Characters / map / meta per campaign; combat global to active table for v1.
 * Data root is per-game (AsyncLocalStorage) under DATA_DIR/games/<id>/ when board is used.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { AsyncLocalStorage } = require('async_hooks');

const SCHEMA_VERSION = 2;
const CLAIM_TTL_MS = 15 * 60 * 1000;
const MAX_OFFERS = 5;
const MAX_BACKUPS = 30;
const AUTO_BACKUP_MIN_INTERVAL_MS = 15 * 60 * 1000;

const gameContext = new AsyncLocalStorage();

function defaultDataRoot() {
    return process.env.DATA_DIR
        ? path.resolve(process.env.DATA_DIR)
        : path.resolve(__dirname, '..');
}

function dataRoot() {
    const ctx = gameContext.getStore();
    if (ctx && ctx.dataRoot) return ctx.dataRoot;
    return defaultDataRoot();
}

/** Run fn with store paths rooted at gameDataRoot (per HTTP request). */
function runWithDataRoot(gameDataRoot, fn) {
    return gameContext.run({ dataRoot: path.resolve(gameDataRoot) }, fn);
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

function readJson(filePath, fallback = null) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (e) {
        if (e.code === 'ENOENT') return fallback;
        throw e;
    }
}

function newId() {
    return crypto.randomBytes(16).toString('hex');
}

function nowIso() {
    return new Date().toISOString();
}

/** Observability (P3 #18): "who saved last" travels with the document itself,
 *  not just in server logs that rotate away. */
function stampLastSavedBy(doc, label, role) {
    doc.lastSavedBy = { label: label || 'Unknown', role: role || null, at: nowIso() };
}

/* ---------- paths ---------- */

function manifestPath() {
    return path.join(dataRoot(), 'manifest.json');
}

function sessionsPath() {
    return path.join(dataRoot(), 'sessions.json');
}

function campaignDir(campaignId) {
    return path.join(dataRoot(), 'campaign', safeId(campaignId));
}

function metaPath(campaignId) {
    return path.join(campaignDir(campaignId), 'meta.json');
}

function mapPath(campaignId) {
    return path.join(campaignDir(campaignId), 'map.json');
}

function combatPath(campaignId) {
    return path.join(campaignDir(campaignId), 'combat.json');
}

function characterPath(campaignId, charId) {
    return path.join(campaignDir(campaignId), 'characters', safeId(charId) + '.json');
}

/**
 * Legacy full-state mirror, written on every full-state POST (server.js
 * saveStateSafely()). It is NOT the live source of truth — that's the split
 * per-document layout below (manifest.json + campaign/<id>/{meta,map,combat}.json
 * + campaign/<id>/characters/<charId>.json, all via writeDoc()). The monolith
 * is kept only for backward-compatible GET /api/state and as the one-time
 * migrateIfNeeded() source. Rolling backups (below) snapshot the split layout
 * directly, not this file.
 */
function monolithPath() {
    return path.join(dataRoot(), 'campaign_state.json');
}

function backupsDir() {
    return path.join(dataRoot(), 'backups');
}

function safeId(id) {
    return String(id).replace(/[^a-zA-Z0-9._-]/g, '_');
}

/* ---------- doc helpers ---------- */

function emptyDoc(data, extra = {}) {
    return {
        revision: 1,
        updatedAt: nowIso(),
        ...extra,
        data: data == null ? {} : data
    };
}

function readDoc(filePath) {
    return readJson(filePath, null);
}

function writeDoc(filePath, doc) {
    atomicWriteJson(filePath, doc);
    // Every meta/map/combat/character write funnels through here (piece-saves via
    // putPiece(), full-state writes via writeSplitFromState()) — single hook point
    // for rolling backups, throttled internally.
    try { createBackupSnapshot({ force: false, reason: 'auto' }); } catch (e) { /* best effort */ }
}

function bumpWrite(filePath, mutator) {
    const doc = readDoc(filePath);
    if (!doc) return { error: 'not_found', status: 404 };
    const result = mutator(doc);
    if (result && result.error) return result;
    doc.revision = (doc.revision || 0) + 1;
    doc.updatedAt = nowIso();
    writeDoc(filePath, doc);
    return { ok: true, doc };
}

/* ---------- sessions ---------- */

function readSessions() {
    const s = readJson(sessionsPath(), { sessions: {} });
    if (!s.sessions) s.sessions = {};
    return s;
}

function writeSessions(s) {
    atomicWriteJson(sessionsPath(), s);
}

function getSession(token) {
    if (!token) return null;
    const all = readSessions();
    const sess = all.sessions[token];
    if (!sess) return null;
    // Revoked (e.g. seat stolen): not valid for API writes; heartbeat still sees raw row.
    if (sess.revoked) return null;
    return { token, ...sess };
}

function getSessionRaw(token) {
    if (!token) return null;
    const all = readSessions();
    const sess = all.sessions[token];
    if (!sess) return null;
    return { token, ...sess };
}

function touchSession(token) {
    const all = readSessions();
    if (!all.sessions[token]) return null;
    all.sessions[token].lastSeen = nowIso();
    writeSessions(all);
    return { token, ...all.sessions[token] };
}

function createSession(payload) {
    const all = readSessions();
    const token = newId();
    all.sessions[token] = {
        role: payload.role,
        characterId: payload.characterId || null,
        campaignId: payload.campaignId || null,
        label: payload.label || '',
        createdAt: nowIso(),
        lastSeen: nowIso()
    };
    writeSessions(all);
    return { token, ...all.sessions[token] };
}

/** Drop a session token without touching character claims (used after seat_taken notify). */
function revokeSessionOnly(token) {
    if (!token) return false;
    const all = readSessions();
    if (!all.sessions[token]) return false;
    delete all.sessions[token];
    writeSessions(all);
    return true;
}

/** Mark session dead for writes immediately; heartbeat delivers seat_taken then deletes. */
function markSessionSeatTaken(token) {
    if (!token) return false;
    const all = readSessions();
    if (!all.sessions[token]) return false;
    all.sessions[token].revoked = 'seat_taken';
    all.sessions[token].revokedAt = nowIso();
    writeSessions(all);
    return true;
}

function releaseSession(token) {
    const all = readSessions();
    const sess = all.sessions[token];
    if (!sess) return false;
    if (sess.role === 'player' && sess.characterId && sess.campaignId) {
        clearClaimIfHolder(sess.campaignId, sess.characterId, token);
    }
    delete all.sessions[token];
    writeSessions(all);
    return true;
}

function pruneSessions() {
    const all = readSessions();
    const cutoff = Date.now() - CLAIM_TTL_MS;
    let changed = false;
    for (const [token, sess] of Object.entries(all.sessions)) {
        const last = Date.parse(sess.lastSeen || sess.createdAt || 0);
        if (last < cutoff) {
            if (sess.role === 'player' && sess.characterId && sess.campaignId) {
                clearClaimIfHolder(sess.campaignId, sess.characterId, token);
            }
            delete all.sessions[token];
            changed = true;
        }
    }
    if (changed) writeSessions(all);
}

/* ---------- claims ---------- */

function clearClaimIfHolder(campaignId, charId, sessionId) {
    const p = characterPath(campaignId, charId);
    const doc = readDoc(p);
    if (!doc || !doc.claim) return;
    if (doc.claim.sessionId === sessionId) {
        doc.claim = null;
        doc.updatedAt = nowIso();
        writeDoc(p, doc);
    }
}

function expireStaleClaims(campaignId) {
    const dir = path.join(campaignDir(campaignId), 'characters');
    if (!fs.existsSync(dir)) return;
    const cutoff = Date.now() - CLAIM_TTL_MS;
    for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        const p = path.join(dir, f);
        const doc = readDoc(p);
        if (!doc || !doc.claim || !doc.claim.lastSeen) continue;
        if (Date.parse(doc.claim.lastSeen) < cutoff) {
            doc.claim = null;
            doc.updatedAt = nowIso();
            writeDoc(p, doc);
        }
    }
}

/* ---------- manifest / layout ---------- */

function hasSplitLayout() {
    return fs.existsSync(manifestPath());
}

function readManifest() {
    return readJson(manifestPath(), null);
}

function listCharacterIds(campaignId) {
    const dir = path.join(campaignDir(campaignId), 'characters');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .filter(f => f.endsWith('.json'))
        .map(f => f.replace(/\.json$/, ''));
}

/* ---------- diff summary ---------- */

function summarizeDiff(before, after) {
    const lines = [];
    if (!before || !after) {
        lines.push('Full sheet update');
        return lines;
    }
    try {
        if (before.hp || after.hp) {
            const b = before.hp || {};
            const a = after.hp || {};
            if (b.current !== a.current) lines.push(`HP ${b.current} → ${a.current}`);
            if (b.max !== a.max) lines.push(`HP max ${b.max} → ${a.max}`);
            if (b.temp !== a.temp) lines.push(`Temp HP ${b.temp} → ${a.temp}`);
        }
        if (before.ac !== after.ac) lines.push(`AC ${before.ac} → ${after.ac}`);
        if (before.equipment !== after.equipment) lines.push('Equipment updated');
        if (before.notes !== after.notes) lines.push('Notes updated');
        if (JSON.stringify(before.spellSlots) !== JSON.stringify(after.spellSlots)) {
            lines.push('Spell slots updated');
        }
        if (JSON.stringify(before.resources) !== JSON.stringify(after.resources)) {
            lines.push('Resources updated');
        }
        if (JSON.stringify(before.conditions) !== JSON.stringify(after.conditions)) {
            lines.push('Conditions updated');
        }
        if (before.level !== after.level) lines.push(`Level ${before.level} → ${after.level}`);
        if (lines.length === 0) {
            if (JSON.stringify(before) !== JSON.stringify(after)) {
                lines.push('Character sheet updated');
            } else {
                lines.push('No visible field changes');
            }
        }
    } catch (e) {
        lines.push('Character sheet updated');
    }
    return lines.slice(0, 12);
}

/* ---------- write campaign from monolith-shaped state ---------- */

function backupMonolithIfPresent() {
    const target = monolithPath();
    if (!fs.existsSync(target)) return;
    const dir = dataRoot();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = path.join(dir, `campaign_state.pre-split-backup-${stamp}.json`);
    try {
        fs.copyFileSync(target, backup);
    } catch (e) {
        console.warn('pre-split backup failed:', e.message);
    }
}

function writeSplitFromState(state, savedBy) {
    ensureDir(dataRoot());
    const campaigns = state.campaigns || [];
    const label = (savedBy && savedBy.label) || 'Unknown';
    const role = (savedBy && savedBy.role) || null;

    // Rolling backups now snapshot the split layout itself (see createBackupSnapshot,
    // hooked into writeDoc()) — this no longer copies the legacy monolith file.

    // Blank D&D table allowed: empty campaigns[]
    if (!campaigns.length) {
        atomicWriteJson(manifestPath(), {
            schemaVersion: SCHEMA_VERSION,
            activeCampaignId: null,
            campaigns: [],
            updatedAt: nowIso()
        });
        return readManifest();
    }

    const manifest = {
        schemaVersion: SCHEMA_VERSION,
        activeCampaignId: state.activeCampaignId || campaigns[0].id,
        campaigns: campaigns.map(c => ({ id: c.id, name: c.name })),
        updatedAt: nowIso()
    };

    for (const camp of campaigns) {
        const cid = camp.id;
        ensureDir(path.join(campaignDir(cid), 'characters'));

        const metaDoc = emptyDoc({
            id: camp.id,
            name: camp.name,
            mapImage: camp.mapImage || '',
            sessionLogs: camp.sessionLogs || []
        });
        // preserve revision if exists
        const prevMeta = readDoc(metaPath(cid));
        if (prevMeta) {
            metaDoc.revision = (prevMeta.revision || 0) + 1;
        }
        stampLastSavedBy(metaDoc, label, role);
        writeDoc(metaPath(cid), metaDoc);

        const mapDoc = emptyDoc({
            mapMarkers: camp.mapMarkers || [],
            partyPosition: camp.partyPosition || { x: 350, y: 480 }
        });
        const prevMap = readDoc(mapPath(cid));
        if (prevMap) mapDoc.revision = (prevMap.revision || 0) + 1;
        stampLastSavedBy(mapDoc, label, role);
        writeDoc(mapPath(cid), mapDoc);

        const combatDoc = emptyDoc({
            combatants: state.combatants || [],
            activeCombatantIndex: state.activeCombatantIndex || 0,
            combatRound: state.combatRound || 1,
            rollHistory: state.rollHistory || []
        });
        // store combat once under active campaign for multi-campaign simplicity:
        // each campaign gets a copy of current combat blob when full state is written
        const prevCombat = readDoc(combatPath(cid));
        if (prevCombat) combatDoc.revision = (prevCombat.revision || 0) + 1;
        stampLastSavedBy(combatDoc, label, role);
        writeDoc(combatPath(cid), combatDoc);

        const chars = camp.characters || {};
        for (const [charId, data] of Object.entries(chars)) {
            const prev = readDoc(characterPath(cid, charId));
            // Player snapshots omit playerNotes/playerPassphrase. Preserve them
            // when the incoming payload simply lacks those keys (not when the
            // DM/import explicitly sends new values, including empty strings).
            const mergedData = prev && prev.data
                ? mergePrivateIfOmitted(prev.data, data)
                : data;
            const doc = {
                revision: prev ? (prev.revision || 0) + 1 : 1,
                updatedAt: nowIso(),
                claim: prev ? prev.claim : null,
                dmEditLock: prev ? prev.dmEditLock : null,
                pendingOffers: prev ? (prev.pendingOffers || []) : [],
                lastDmForce: prev ? prev.lastDmForce : null,
                data: mergedData
            };
            stampLastSavedBy(doc, label, role);
            writeDoc(characterPath(cid, charId), doc);
        }
    }

    atomicWriteJson(manifestPath(), manifest);
    return manifest;
}

/* ---------- rolling backups (split-layout snapshot, gzip) ---------- */

// Random suffix guards against two backups (e.g. a manual one immediately
// followed by a pre-restore safety snapshot) landing in the same millisecond
// and silently overwriting each other.
function backupFileName(stamp) {
    return `backup-${stamp}-${crypto.randomBytes(3).toString('hex')}.json.gz`;
}

/**
 * Snapshot the current split-layout files (manifest + every campaign's
 * meta/map/combat/character docs) straight off disk into one gzipped JSON
 * bundle. Deliberately excludes sessions.json (stale seat claims shouldn't be
 * restored) and dm_notes.json (backed up separately, PIN-encrypted — see
 * createDmNotesBackupSnapshot in server.js).
 *
 * Throttled to at most once per AUTO_BACKUP_MIN_INTERVAL_MS unless
 * opts.force is set (manual "Back Up Now", and the safety snapshot taken
 * right before a restore).
 */
function createBackupSnapshot(opts = {}) {
    const force = !!opts.force;
    const reason = opts.reason || (force ? 'manual' : 'auto');
    const manifest = readManifest();
    if (!manifest) return null;

    const dir = backupsDir();
    ensureDir(dir);

    if (!force) {
        const existing = fs.readdirSync(dir)
            .filter(f => f.startsWith('backup-') && f.endsWith('.json.gz'))
            .sort();
        if (existing.length) {
            const latest = fs.statSync(path.join(dir, existing[existing.length - 1]));
            if (Date.now() - latest.mtimeMs < AUTO_BACKUP_MIN_INTERVAL_MS) return null;
        }
    }

    const campaigns = {};
    for (const c of manifest.campaigns || []) {
        const cid = c.id;
        const characters = {};
        for (const charId of listCharacterIds(cid)) {
            characters[charId] = readDoc(characterPath(cid, charId));
        }
        campaigns[cid] = {
            meta: readDoc(metaPath(cid)),
            map: readDoc(mapPath(cid)),
            combat: readDoc(combatPath(cid)),
            characters
        };
    }

    const bundle = { createdAt: nowIso(), reason, manifest, campaigns };
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = backupFileName(stamp);
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(bundle), 'utf8'));
    fs.writeFileSync(path.join(dir, fileName), gz);

    const all = fs.readdirSync(dir)
        .filter(f => f.startsWith('backup-') && f.endsWith('.json.gz'))
        .sort();
    while (all.length > MAX_BACKUPS) {
        try { fs.unlinkSync(path.join(dir, all.shift())); } catch (e) { /* best effort */ }
    }

    return { fileName, createdAt: bundle.createdAt };
}

function readBackupBundle(fileName) {
    const safe = path.basename(String(fileName || ''));
    if (!safe || !safe.startsWith('backup-') || !safe.endsWith('.json.gz')) return null;
    const filePath = path.join(backupsDir(), safe);
    if (!fs.existsSync(filePath)) return null;
    try {
        const gz = fs.readFileSync(filePath);
        return { fileName: safe, filePath, bundle: JSON.parse(zlib.gunzipSync(gz).toString('utf8')) };
    } catch (e) {
        return null;
    }
}

function listBackups() {
    const dir = backupsDir();
    if (!fs.existsSync(dir)) return [];
    const files = fs.readdirSync(dir).filter(f => f.startsWith('backup-') && f.endsWith('.json.gz'));
    const out = [];
    for (const fileName of files) {
        const read = readBackupBundle(fileName);
        if (!read) continue;
        const { size } = fs.statSync(read.filePath);
        const campaigns = read.bundle.campaigns || {};
        const campaignCount = Object.keys(campaigns).length;
        const characterCount = Object.values(campaigns)
            .reduce((sum, c) => sum + Object.keys(c.characters || {}).length, 0);
        out.push({
            fileName,
            createdAt: read.bundle.createdAt,
            reason: read.bundle.reason,
            size,
            campaignCount,
            characterCount
        });
    }
    out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return out;
}

/** Restore one backup. Always takes a forced safety snapshot of current state first. */
function restoreBackup(fileName) {
    const read = readBackupBundle(fileName);
    if (!read) return { status: 404, error: 'Backup not found' };

    createBackupSnapshot({ force: true, reason: 'pre-restore' });

    const { bundle } = read;
    atomicWriteJson(manifestPath(), bundle.manifest);

    for (const [cid, camp] of Object.entries(bundle.campaigns || {})) {
        ensureDir(path.join(campaignDir(cid), 'characters'));
        bumpBeyondCurrentAndWrite(metaPath(cid), camp.meta);
        bumpBeyondCurrentAndWrite(mapPath(cid), camp.map);
        bumpBeyondCurrentAndWrite(combatPath(cid), camp.combat);
        for (const [charId, doc] of Object.entries(camp.characters || {})) {
            bumpBeyondCurrentAndWrite(characterPath(cid, charId), doc);
        }
    }

    return { status: 200, restoredFrom: fileName, restoredAt: nowIso() };
}

/** Write a restored doc with its revision bumped strictly above whatever's currently live,
 *  so every connected client hits the app's existing conflict/reload path on next poll. */
function bumpBeyondCurrentAndWrite(filePath, doc) {
    if (!doc) return;
    const current = readDoc(filePath);
    const currentRev = (current && current.revision) || 0;
    const restoredRev = doc.revision || 0;
    const next = { ...doc, revision: Math.max(currentRev, restoredRev) + 1, updatedAt: nowIso() };
    writeDoc(filePath, next);
}

function migrateIfNeeded() {
    ensureDir(dataRoot());
    if (hasSplitLayout()) return { migrated: false, reason: 'already_split' };

    const mono = readJson(monolithPath(), null);
    if (!mono || !Array.isArray(mono.campaigns) || !mono.campaigns.length) {
        return { migrated: false, reason: 'no_monolith' };
    }

    backupMonolithIfPresent();
    writeSplitFromState(mono);
    console.log('[store] Migrated campaign_state.json → split layout (schema v' + SCHEMA_VERSION + ')');
    return { migrated: true };
}

/* ---------- snapshot ---------- */

function filterCharacterPrivacy(data, canSeePrivate) {
    if (!data || typeof data !== 'object') return data;
    if (canSeePrivate) return data;
    const out = Object.assign({}, data);
    delete out.playerNotes;
    delete out.playerPassphrase;
    return out;
}

/** Preserve private fields when a non-owner saves (their client never had them). */
function mergePreservePrivateFields(oldData, newData, canEditPrivate) {
    const next = Object.assign({}, newData || {});
    if (canEditPrivate) return next;
    const prev = oldData || {};
    if (Object.prototype.hasOwnProperty.call(prev, 'playerNotes')) {
        next.playerNotes = prev.playerNotes;
    } else {
        delete next.playerNotes;
    }
    if (Object.prototype.hasOwnProperty.call(prev, 'playerPassphrase')) {
        next.playerPassphrase = prev.playerPassphrase;
    } else {
        delete next.playerPassphrase;
    }
    return next;
}

/** For full-state writes: keep private fields only when the payload omitted the keys. */
function mergePrivateIfOmitted(oldData, newData) {
    const next = Object.assign({}, newData || {});
    const prev = oldData || {};
    if (!Object.prototype.hasOwnProperty.call(next, 'playerNotes')
        && Object.prototype.hasOwnProperty.call(prev, 'playerNotes')) {
        next.playerNotes = prev.playerNotes;
    }
    if (!Object.prototype.hasOwnProperty.call(next, 'playerPassphrase')
        && Object.prototype.hasOwnProperty.call(prev, 'playerPassphrase')) {
        next.playerPassphrase = prev.playerPassphrase;
    }
    return next;
}

/** Public claim view — never expose the live session token to other browsers. */
function publicClaim(claim, viewerToken) {
    if (!claim) return null;
    return {
        label: claim.label || 'Player',
        claimedAt: claim.claimedAt || null,
        lastSeen: claim.lastSeen || null,
        isMine: !!(viewerToken && claim.sessionId && claim.sessionId === viewerToken)
    };
}

function buildSnapshot(campaignIdFilter, opts) {
    if (!hasSplitLayout()) return null;

    pruneSessions();
    const manifest = readManifest();
    if (!manifest) return null;

    const sessTok = opts && opts.sessionToken;
    const sess = sessTok ? getSession(sessTok) : null;
    const isDm = !!(sess && sess.role === 'dm');
    const viewerCharId = (sess && sess.role === 'player' && sess.characterId) ? sess.characterId : null;

    const activeId = campaignIdFilter || manifest.activeCampaignId || (manifest.campaigns[0] && manifest.campaigns[0].id) || null;
    if (activeId) expireStaleClaims(activeId);

    const campaigns = [];
    const revisions = {};
    const locks = {};
    const claims = {};
    const offers = {};
    const dmForces = {};

    if (!(manifest.campaigns || []).length) {
        return {
            schemaVersion: SCHEMA_VERSION,
            campaigns: [],
            activeCampaignId: '',
            combatants: [],
            activeCombatantIndex: 0,
            combatRound: 1,
            rollHistory: [],
            revisions: {},
            locks: {},
            dmEditLocks: {},
            claims: {},
            offers: {},
            dmForces: {}
        };
    }
    for (const entry of manifest.campaigns || []) {
        const cid = entry.id;
        const meta = readDoc(metaPath(cid));
        const map = readDoc(mapPath(cid));
        const combat = readDoc(combatPath(cid));
        if (!meta) continue;

        const characters = {};
        for (const charId of listCharacterIds(cid)) {
            const cdoc = readDoc(characterPath(cid, charId));
            if (!cdoc) continue;
            const canSeePrivate = isDm || (viewerCharId && viewerCharId === charId);
            characters[charId] = filterCharacterPrivacy(cdoc.data, canSeePrivate);
            revisions['character:' + cid + ':' + charId] = cdoc.revision || 1;
            if (cid === activeId) {
                if (cdoc.dmEditLock) locks[charId] = cdoc.dmEditLock;
                if (cdoc.claim) claims[charId] = publicClaim(cdoc.claim, sessTok);
                if (cdoc.pendingOffers && cdoc.pendingOffers.length) {
                    offers[charId] = cdoc.pendingOffers.map(o => ({
                        id: o.id,
                        fromLabel: o.fromLabel,
                        createdAt: o.createdAt,
                        summary: o.summary,
                        baseRevision: o.baseRevision
                    }));
                }
                if (cdoc.lastDmForce && !cdoc.lastDmForce.seenByHolder) {
                    dmForces[charId] = cdoc.lastDmForce;
                }
            }
        }

        revisions['meta:' + cid] = meta.revision || 1;
        revisions['map:' + cid] = (map && map.revision) || 1;
        revisions['combat:' + cid] = (combat && combat.revision) || 1;

        campaigns.push({
            id: meta.data.id || cid,
            name: meta.data.name || entry.name || cid,
            mapImage: meta.data.mapImage || '',
            characters,
            sessionLogs: meta.data.sessionLogs || [],
            mapMarkers: (map && map.data && map.data.mapMarkers) || [],
            partyPosition: (map && map.data && map.data.partyPosition) || { x: 350, y: 480 }
        });
    }

    const activeCombat = readDoc(combatPath(activeId));
    const combatData = (activeCombat && activeCombat.data) || {};

    return {
        schemaVersion: SCHEMA_VERSION,
        campaigns,
        activeCampaignId: activeId,
        combatants: combatData.combatants || [],
        activeCombatantIndex: combatData.activeCombatantIndex || 0,
        combatRound: combatData.combatRound || 1,
        rollHistory: combatData.rollHistory || [],
        revisions,
        locks,
        dmEditLocks: locks,
        claims,
        offers,
        dmForces
    };
}

/**
 * Player-only export: this player's character sheet + shared game/map data.
 * No other characters, no DM notes, no live PIN hashes.
 */
function buildPlayerExportPayload(opts) {
    pruneSessions();
    migrateIfNeeded();
    if (!hasSplitLayout()) return null;

    const sessTok = opts && opts.sessionToken;
    const sess = sessTok ? getSession(sessTok) : null;
    if (!sess || sess.role !== 'player' || !sess.characterId) {
        return {
            error: true,
            status: 403,
            message: 'Player export requires a character seat.'
        };
    }
    const ownerCharId = sess.characterId;

    const manifest = readManifest();
    if (!manifest) return null;

    const campaigns = [];
    let ownerDisplayName = ownerCharId;

    for (const entry of (manifest.campaigns || [])) {
        const cid = entry.id;
        const meta = readDoc(metaPath(cid));
        const map = readDoc(mapPath(cid));
        if (!meta) continue;

        // Only this player's character — no other PC/NPC party sheets
        const characters = {};
        const cdoc = readDoc(characterPath(cid, ownerCharId));
        if (cdoc && cdoc.data) {
            characters[ownerCharId] = Object.assign({}, cdoc.data);
            if (cdoc.data.name) ownerDisplayName = cdoc.data.name;
        }

        // Skip campaigns where this character does not exist (other arcs)
        if (!Object.keys(characters).length) continue;

        campaigns.push({
            id: meta.data.id || cid,
            name: meta.data.name || entry.name || cid,
            mapImage: meta.data.mapImage || '',
            characters,
            // Shared table/game data (not other players' sheets)
            sessionLogs: meta.data.sessionLogs || [],
            mapMarkers: (map && map.data && map.data.mapMarkers) || [],
            partyPosition: (map && map.data && map.data.partyPosition) || { x: 100, y: 100 }
        });
    }

    if (!campaigns.length) {
        return {
            error: true,
            status: 404,
            message: 'No campaign data found for your seated character.'
        };
    }

    const activeId =
        (campaigns.find(c => c.id === manifest.activeCampaignId) && manifest.activeCampaignId) ||
        campaigns[0].id;

    const combat = readDoc(combatPath(activeId));
    const combatData = (combat && combat.data) || {};
    const ownName = String(ownerDisplayName || ownerCharId).toLowerCase();

    // Combat / rolls: only rows that clearly belong to this character
    const combatants = (combatData.combatants || []).filter(c => {
        if (!c) return false;
        const n = String(c.name || c.id || '').toLowerCase();
        return n === ownName || n === String(ownerCharId).toLowerCase();
    });
    const rollHistory = (combatData.rollHistory || []).filter(r => {
        if (!r) return false;
        const who = String(r.name || r.character || r.roller || r.source || '').toLowerCase();
        return who.includes(ownName) || who.includes(String(ownerCharId).toLowerCase());
    });

    return {
        schemaHint: 'beer-club-dnd-player-export-v1',
        exportedAt: nowIso(),
        exportKind: 'player_character_only',
        tablePin: '',
        dmPin: '',
        note: 'Player-only copy: your character sheet (including private notes/passphrase) plus shared map/game data. No other player characters, no DM notes, no PIN hashes.',
        viewerCharacterId: ownerCharId,
        viewerCharacterName: ownerDisplayName,
        campaigns,
        activeCampaignId: activeId,
        combatants,
        activeCombatantIndex: 0,
        combatRound: combatData.combatRound || 1,
        rollHistory
    };
}

/* ---------- entry ---------- */

function buildEntry() {
    migrateIfNeeded();
    if (!hasSplitLayout()) {
        return {
            ready: false,
            campaignName: 'Untitled table',
            mapImage: '',
            characters: [],
            message: 'No campaign data yet. Enter as DM to set up, or Import a saved D&D game.'
        };
    }
    const snap = buildSnapshot();
    if (!snap || !snap.campaigns.length) {
        return {
            ready: false,
            campaignName: 'Blank D&D table',
            mapImage: '',
            characters: [],
            message: 'Empty table — no characters yet. Enter as DM to configure, or Import a campaign JSON.'
        };
    }
    const camp = snap.campaigns.find(c => c.id === snap.activeCampaignId) || snap.campaigns[0];
    expireStaleClaims(camp.id);
    const characters = Object.entries(camp.characters || {}).map(([id, data]) => {
        const cdoc = readDoc(characterPath(camp.id, id));
        const claim = cdoc && cdoc.claim;
        const stale = claim && Date.parse(claim.lastSeen || 0) < Date.now() - CLAIM_TTL_MS;
        // Passphrase lives on the character doc; never send the secret to the entry screen
        const rawPass = cdoc && cdoc.data && cdoc.data.playerPassphrase;
        const passphraseRequired = !!(rawPass && String(rawPass).length > 0);
        return {
            id,
            name: (data && data.name) || id,
            player: (data && data.player) || '',
            class: (data && data.class) || '',
            level: (data && data.level) || '',
            claimed: !!(claim && !stale),
            claimLabel: claim && !stale ? (claim.label || 'Player') : null,
            dmLocked: !!(cdoc && cdoc.dmEditLock),
            passphraseRequired
        };
    });
    return {
        ready: true,
        campaignId: camp.id,
        campaignName: camp.name,
        mapImage: camp.mapImage || 'phandelver-map-exterior-player.webp',
        characters
    };
}

/* ---------- seat claim ---------- */

function timingSafeStringEqual(a, b) {
    const ba = Buffer.from(String(a || ''), 'utf8');
    const bb = Buffer.from(String(b || ''), 'utf8');
    if (ba.length !== bb.length) {
        // still run a compare to reduce trivial timing difference on length
        const dummy = Buffer.alloc(ba.length || 1);
        try { crypto.timingSafeEqual(ba.length ? ba : dummy, ba.length ? ba : dummy); } catch (e) { /* ignore */ }
        return false;
    }
    if (ba.length === 0) return true;
    return crypto.timingSafeEqual(ba, bb);
}

function claimSeat({ campaignId, characterId, label, steal, passphrase }) {
    pruneSessions();
    expireStaleClaims(campaignId);
    const p = characterPath(campaignId, characterId);
    const doc = readDoc(p);
    if (!doc) return { status: 404, error: 'Character not found' };

    // Character passphrase gates sitting as this PC (when configured)
    const requiredPass = String((doc.data && doc.data.playerPassphrase) || '');
    if (requiredPass.length > 0) {
        const attempt = String(passphrase || '');
        if (!attempt) {
            return {
                status: 401,
                error: 'This character requires a passphrase to sit.',
                needsPassphrase: true
            };
        }
        if (!timingSafeStringEqual(requiredPass, attempt)) {
            return {
                status: 401,
                error: 'Incorrect character passphrase.',
                needsPassphrase: true
            };
        }
    }

    const prevClaim = doc.claim && doc.claim.sessionId ? doc.claim : null;
    if (prevClaim && prevClaim.sessionId) {
        const last = Date.parse(prevClaim.lastSeen || 0);
        const alive = last >= Date.now() - CLAIM_TTL_MS;
        // Alive claim held by a still-known session (or just recently seen) blocks unless steal.
        if (alive && !steal) {
            return {
                status: 409,
                error: 'Character seat is already claimed',
                reason: 'seat_claimed',
                claim: {
                    label: prevClaim.label || 'Player',
                    claimedAt: prevClaim.claimedAt,
                    lastSeen: prevClaim.lastSeen
                    // sessionId omitted from client response
                },
                canSteal: true
            };
        }
    }

    const previousSessionId = prevClaim && prevClaim.sessionId ? prevClaim.sessionId : null;

    const sess = createSession({
        role: 'player',
        characterId,
        campaignId,
        label: label || characterId
    });

    // Ethan #3: mark previous holder revoked so they get seat_taken on heartbeat/write.
    if (previousSessionId && previousSessionId !== sess.token) {
        markSessionSeatTaken(previousSessionId);
    }

    doc.claim = {
        sessionId: sess.token,
        label: sess.label,
        claimedAt: nowIso(),
        lastSeen: nowIso()
    };
    // New holder: drop old offers aimed at previous holder
    doc.pendingOffers = [];
    doc.updatedAt = nowIso();
    writeDoc(p, doc);

    return {
        status: 200,
        sessionToken: sess.token,
        role: 'player',
        characterId,
        campaignId,
        label: sess.label,
        tookOver: !!(previousSessionId && previousSessionId !== sess.token)
    };
}

function claimDmSeat({ label }) {
    const manifest = readManifest();
    const campaignId = (manifest && manifest.activeCampaignId) || null;
    const sess = createSession({
        role: 'dm',
        characterId: null,
        campaignId,
        label: label || 'DM'
    });
    return {
        status: 200,
        sessionToken: sess.token,
        role: 'dm',
        campaignId,
        label: sess.label
    };
}

function heartbeat(token) {
    const raw = getSessionRaw(token);
    if (!raw) {
        return { status: 401, error: 'Invalid session', reason: 'invalid_session' };
    }
    if (raw.revoked === 'seat_taken') {
        revokeSessionOnly(token);
        return {
            status: 409,
            error: 'Your seat was taken by another device.',
            reason: 'seat_taken'
        };
    }
    if (raw.revoked) {
        revokeSessionOnly(token);
        return {
            status: 409,
            error: 'Your session was revoked.',
            reason: raw.revoked
        };
    }

    const sess = touchSession(token);
    if (!sess) {
        return { status: 401, error: 'Invalid session', reason: 'invalid_session' };
    }
    if (sess.role === 'player' && sess.characterId && sess.campaignId) {
        const p = characterPath(sess.campaignId, sess.characterId);
        const doc = readDoc(p);
        if (!doc) {
            markSessionSeatTaken(token);
            revokeSessionOnly(token);
            return {
                status: 409,
                error: 'Your seat is gone (character missing).',
                reason: 'seat_gone'
            };
        }
        if (doc.claim && doc.claim.sessionId && doc.claim.sessionId !== token) {
            // Another device holds this seat — notify then drop.
            revokeSessionOnly(token);
            return {
                status: 409,
                error: 'Your seat was taken by another device.',
                reason: 'seat_taken',
                claim: {
                    label: doc.claim.label || 'Player',
                    lastSeen: doc.claim.lastSeen
                }
            };
        }
        if (doc.claim && doc.claim.sessionId === token) {
            doc.claim.lastSeen = nowIso();
            writeDoc(p, doc);
        }
        // No claim / expired claim: keep session alive; next write may reclaim via putCharacter.
    }
    return {
        status: 200,
        ok: true,
        session: { role: sess.role, characterId: sess.characterId, campaignId: sess.campaignId }
    };
}

/* ---------- character put ---------- */

function putCharacter(campaignId, charId, { baseRevision, data, sessionToken }) {
    const p = characterPath(campaignId, charId);
    const doc = readDoc(p);
    if (!doc) return { status: 404, error: 'Character not found' };

    if (typeof baseRevision !== 'number' || baseRevision !== doc.revision) {
        const sessPeek = getSession(sessionToken);
        const canSeePrivate = !!(sessPeek && (
            sessPeek.role === 'dm'
            || (sessPeek.role === 'player' && sessPeek.characterId === charId)
        ));
        return {
            status: 409,
            error: 'Revision conflict',
            currentRevision: doc.revision,
            current: {
                revision: doc.revision,
                data: filterCharacterPrivacy(doc.data, canSeePrivate),
                claim: publicClaim(doc.claim, sessionToken)
            }
        };
    }

    const sess = getSession(sessionToken);
    const isDm = sess && sess.role === 'dm';
    const isHolder = !!(sess && doc.claim && doc.claim.sessionId === sessionToken);
    const isPlayer = !!(sess && sess.role === 'player');
    const isOwnSeat = !!(isPlayer && sess.characterId && sess.characterId === charId);
    // Sitting on another seat (or any non-holder player edit of this sheet) → offer, never silent overwrite
    const isHelper = isPlayer && !isHolder && !isOwnSeat;

    if (doc.dmEditLock && !isDm) {
        return { status: 423, error: 'Character locked by DM for editing', lock: doc.dmEditLock };
    }

    // DM force apply
    if (isDm) {
        const summary = summarizeDiff(doc.data, data);
        doc.data = mergePreservePrivateFields(doc.data, data, true);
        doc.lastDmForce = {
            at: nowIso(),
            summary,
            seenByHolder: false
        };
        doc.pendingOffers = [];
        doc.revision = (doc.revision || 0) + 1;
        doc.updatedAt = nowIso();
        stampLastSavedBy(doc, (sess && sess.label) || 'DM', 'dm');
        writeDoc(p, doc);
        return { status: 200, revision: doc.revision, mode: 'dm_force', summary };
    }

    // Holder direct write
    if (isHolder) {
        doc.data = mergePreservePrivateFields(doc.data, data, true);
        doc.revision = (doc.revision || 0) + 1;
        doc.updatedAt = nowIso();
        if (doc.claim) doc.claim.lastSeen = nowIso();
        stampLastSavedBy(doc, (sess && sess.label) || charId, 'player');
        writeDoc(p, doc);
        return { status: 200, revision: doc.revision, mode: 'direct' };
    }

    // Seat was taken over: do not let a stale "own seat" session reclaim or write.
    if (isOwnSeat && doc.claim && doc.claim.sessionId && doc.claim.sessionId !== sessionToken) {
        return {
            status: 409,
            error: 'Your seat was taken by another device.',
            reason: 'seat_taken',
            claim: {
                label: doc.claim.label || 'Player',
                lastSeen: doc.claim.lastSeen
            }
        };
    }

    // Own seat but claim expired/missing — re-bind claim and direct-write
    if (isOwnSeat) {
        doc.claim = {
            sessionId: sessionToken,
            label: (sess && sess.label) || charId,
            claimedAt: (doc.claim && doc.claim.claimedAt) || nowIso(),
            lastSeen: nowIso()
        };
        doc.data = mergePreservePrivateFields(doc.data, data, true);
        doc.revision = (doc.revision || 0) + 1;
        doc.updatedAt = nowIso();
        stampLastSavedBy(doc, (sess && sess.label) || charId, 'player');
        writeDoc(p, doc);
        return { status: 200, revision: doc.revision, mode: 'direct_reclaim' };
    }

    // Helper (player on another seat) — always offer, even if target is unclaimed
    if (isHelper || (isPlayer && !isHolder)) {
        // Strip private fields from offer payload so helpers cannot overwrite secrets
        const safeData = mergePreservePrivateFields(doc.data, data, false);
        return createHelperOffer(doc, p, safeData, sessionToken, sess);
    }

    // Claimed by someone else without a valid player session — do not accept anonymous writes.
    if (doc.claim && doc.claim.sessionId) {
        const raw = getSessionRaw(sessionToken);
        if (raw && raw.revoked === 'seat_taken') {
            return {
                status: 409,
                error: 'Your seat was taken by another device.',
                reason: 'seat_taken',
                claim: {
                    label: doc.claim.label || 'Player',
                    lastSeen: doc.claim.lastSeen
                }
            };
        }
        return {
            status: 401,
            error: 'Valid seat session required to edit a claimed character.',
            reason: 'invalid_session'
        };
    }

    // Unclaimed + no session: legacy direct write
    doc.data = mergePreservePrivateFields(doc.data, data, false);
    doc.revision = (doc.revision || 0) + 1;
    doc.updatedAt = nowIso();
    stampLastSavedBy(doc, 'Unknown', null);
    writeDoc(p, doc);
    return { status: 200, revision: doc.revision, mode: 'direct_unclaimed' };
}

function createHelperOffer(doc, filePath, data, sessionToken, sess) {
    if (JSON.stringify(doc.data) === JSON.stringify(data)) {
        return { status: 200, revision: doc.revision, mode: 'noop' };
    }
    const summary = summarizeDiff(doc.data, data);
    if (summary.length === 1 && summary[0] === 'No visible field changes') {
        return { status: 200, revision: doc.revision, mode: 'noop' };
    }
    const offer = {
        id: newId(),
        fromSessionId: sessionToken || 'anonymous',
        fromLabel: (sess && sess.label) || 'Helper',
        createdAt: nowIso(),
        baseRevision: doc.revision,
        summary,
        proposedData: data
    };
    doc.pendingOffers = doc.pendingOffers || [];
    doc.pendingOffers.push(offer);
    while (doc.pendingOffers.length > MAX_OFFERS) doc.pendingOffers.shift();
    doc.updatedAt = nowIso();
    writeDoc(filePath, doc);
    return {
        status: 202,
        mode: 'offer',
        offerId: offer.id,
        summary: offer.summary
    };
}

function acceptOffer(campaignId, charId, offerId, sessionToken) {
    const p = characterPath(campaignId, charId);
    const doc = readDoc(p);
    if (!doc) return { status: 404, error: 'Character not found' };

    const sess = getSession(sessionToken);
    const isDm = sess && sess.role === 'dm';
    const isHolder = sess && doc.claim && doc.claim.sessionId === sessionToken;
    if (!isDm && !isHolder) {
        return { status: 403, error: 'Only the seat holder or DM can accept offers' };
    }

    const idx = (doc.pendingOffers || []).findIndex(o => o.id === offerId);
    if (idx < 0) return { status: 404, error: 'Offer not found' };
    const offer = doc.pendingOffers[idx];
    if (offer.baseRevision !== doc.revision) {
        return { status: 409, error: 'Offer is outdated; helper should resubmit', currentRevision: doc.revision };
    }
    doc.data = mergePreservePrivateFields(doc.data, offer.proposedData, true);
    doc.pendingOffers.splice(idx, 1);
    doc.revision = (doc.revision || 0) + 1;
    doc.updatedAt = nowIso();
    // Attribute to the offer's original author (the actual source of the change),
    // not whoever clicked accept.
    stampLastSavedBy(doc, offer.fromLabel || 'Helper', 'player');
    writeDoc(p, doc);
    return { status: 200, revision: doc.revision, summary: offer.summary };
}

function denyOffer(campaignId, charId, offerId, sessionToken) {
    const p = characterPath(campaignId, charId);
    const doc = readDoc(p);
    if (!doc) return { status: 404, error: 'Character not found' };

    const sess = getSession(sessionToken);
    const isDm = sess && sess.role === 'dm';
    const isHolder = sess && doc.claim && doc.claim.sessionId === sessionToken;
    if (!isDm && !isHolder) {
        return { status: 403, error: 'Only the seat holder or DM can deny offers' };
    }

    const before = (doc.pendingOffers || []).length;
    doc.pendingOffers = (doc.pendingOffers || []).filter(o => o.id !== offerId);
    if (doc.pendingOffers.length === before) return { status: 404, error: 'Offer not found' };
    doc.updatedAt = nowIso();
    writeDoc(p, doc);
    return { status: 200, ok: true };
}

function ackDmForce(campaignId, charId, sessionToken) {
    const p = characterPath(campaignId, charId);
    const doc = readDoc(p);
    if (!doc) return { status: 404, error: 'Character not found' };
    const sess = getSession(sessionToken);
    const isHolder = sess && doc.claim && doc.claim.sessionId === sessionToken;
    const isDm = sess && sess.role === 'dm';
    if (!isHolder && !isDm) return { status: 403, error: 'Forbidden' };
    if (doc.lastDmForce) {
        doc.lastDmForce.seenByHolder = true;
        doc.updatedAt = nowIso();
        writeDoc(p, doc);
    }
    return { status: 200, ok: true };
}

function setDmEditLock(campaignId, charId, lock, note) {
    const p = characterPath(campaignId, charId);
    const doc = readDoc(p);
    if (!doc) return { status: 404, error: 'Character not found' };
    doc.dmEditLock = lock ? { at: nowIso(), note: note || '' } : null;
    doc.updatedAt = nowIso();
    writeDoc(p, doc);
    return { status: 200, dmEditLock: doc.dmEditLock };
}

/* ---------- piece puts: combat / map / meta ---------- */

function putPiece(filePath, baseRevision, data, sessionToken) {
    const doc = readDoc(filePath);
    if (!doc) return { status: 404, error: 'Not found' };
    if (typeof baseRevision !== 'number' || baseRevision !== doc.revision) {
        return { status: 409, error: 'Revision conflict', currentRevision: doc.revision, data: doc.data };
    }
    const sess = getSession(sessionToken);
    doc.data = data;
    doc.revision = (doc.revision || 0) + 1;
    doc.updatedAt = nowIso();
    stampLastSavedBy(doc, (sess && sess.label) || 'Unknown', (sess && sess.role) || null);
    writeDoc(filePath, doc);
    return { status: 200, revision: doc.revision };
}

function putCombat(campaignId, baseRevision, data, sessionToken) {
    return putPiece(combatPath(campaignId), baseRevision, data, sessionToken);
}

function putMap(campaignId, baseRevision, data, sessionToken) {
    return putPiece(mapPath(campaignId), baseRevision, data, sessionToken);
}

function putMeta(campaignId, baseRevision, data, sessionToken) {
    return putPiece(metaPath(campaignId), baseRevision, data, sessionToken);
}

function getActiveCampaignId() {
    const m = readManifest();
    return (m && m.activeCampaignId) || null;
}

function setActiveCampaignId(id) {
    const m = readManifest();
    if (!m) return;
    m.activeCampaignId = id;
    m.updatedAt = nowIso();
    atomicWriteJson(manifestPath(), m);
}

/* ---------- equipment transfer (narrow write; never full-state) ---------- */

function parseEquipmentLineServer(line) {
    let s = String(line || '').trim();
    if (!s) return null;
    s = s.replace(/^[-*•]\s*/, '');
    let qty = 1;
    let name = s;
    let m = s.match(/^(\d+)\s*[x×]\s*(.+)$/i);
    if (m) {
        qty = parseInt(m[1], 10) || 1;
        name = m[2].trim();
    } else {
        m = s.match(/^(.+?)\s*[x×]\s*(\d+)\s*$/i);
        if (m) {
            name = m[1].trim();
            qty = parseInt(m[2], 10) || 1;
        } else {
            m = s.match(/^(\d+)\s+(.+)$/);
            if (m && !/^(ft|feet|gp|sp|cp|pp|lb|lbs)\b/i.test(m[2])) {
                const rest = m[2].trim();
                if (rest.split(/\s+/).length <= 4 && !/^\d/.test(rest)) {
                    qty = parseInt(m[1], 10) || 1;
                    name = rest;
                }
            }
        }
    }
    name = name.replace(/\s+/g, ' ').trim();
    if (!name) return null;
    if (!Number.isFinite(qty) || qty < 1) qty = 1;
    return { qty, name, key: name.toLowerCase() };
}

function parseEquipmentListServer(equipmentText) {
    const raw = String(equipmentText == null ? '' : equipmentText).trim();
    if (!raw) return [];
    const map = new Map();
    raw.split(/\r?\n|;|•/g).forEach(line => {
        const parsed = parseEquipmentLineServer(line);
        if (!parsed) return;
        const existing = map.get(parsed.key);
        if (existing) existing.qty += parsed.qty;
        else map.set(parsed.key, parsed);
    });
    return Array.from(map.values());
}

function serializeEquipmentListServer(items) {
    return (items || [])
        .filter(it => it && it.name && it.qty > 0)
        .map(it => (it.qty > 1 ? (it.qty + 'x ') : '') + it.name)
        .join('\n');
}

/**
 * Move inventory between two characters without a full-state replace.
 * Auth: DM, or player holding the source seat. Both docs revision-checked.
 */
function transferEquipment(campaignId, opts) {
    const fromCharId = opts && opts.fromCharId;
    const toCharId = opts && opts.toCharId;
    const itemKey = String((opts && opts.itemKey) || '').trim().toLowerCase();
    const sessionToken = opts && opts.sessionToken;
    const fromBaseRevision = opts && opts.fromBaseRevision;
    const toBaseRevision = opts && opts.toBaseRevision;
    let quantity = opts && opts.quantity;

    if (!fromCharId || !toCharId || !itemKey) {
        return { status: 400, error: 'fromCharId, toCharId, and itemKey are required' };
    }
    if (fromCharId === toCharId) {
        return { status: 400, error: 'Cannot transfer to the same character' };
    }

    const sess = getSession(sessionToken);
    if (!sess) {
        return { status: 401, error: 'Valid seat session required', reason: 'invalid_session' };
    }
    const isDm = sess.role === 'dm';
    const isSourceHolder = sess.role === 'player' && sess.characterId === fromCharId;
    if (!isDm && !isSourceHolder) {
        return {
            status: 403,
            error: 'Only the seat holder (or DM) can transfer from this character.',
            reason: 'not_source_holder'
        };
    }

    const fromPath = characterPath(campaignId, fromCharId);
    const toPath = characterPath(campaignId, toCharId);
    const fromDoc = readDoc(fromPath);
    const toDoc = readDoc(toPath);
    if (!fromDoc || !toDoc) {
        return { status: 404, error: 'Character not found' };
    }

    if (!isDm && fromDoc.dmEditLock) {
        return { status: 423, error: 'Source character locked by DM', lock: fromDoc.dmEditLock };
    }
    if (!isDm && toDoc.dmEditLock) {
        return { status: 423, error: 'Target character locked by DM', lock: toDoc.dmEditLock };
    }

    if (typeof fromBaseRevision !== 'number' || fromBaseRevision !== fromDoc.revision) {
        return {
            status: 409,
            error: 'Source revision conflict',
            which: 'from',
            currentRevision: fromDoc.revision
        };
    }
    if (typeof toBaseRevision !== 'number' || toBaseRevision !== toDoc.revision) {
        return {
            status: 409,
            error: 'Target revision conflict',
            which: 'to',
            currentRevision: toDoc.revision
        };
    }

    if (!isDm && isSourceHolder) {
        const claimOk = fromDoc.claim && fromDoc.claim.sessionId === sessionToken;
        if (!claimOk) {
            return {
                status: 409,
                error: 'Your seat was taken by another device.',
                reason: 'seat_taken',
                claim: publicClaim(fromDoc.claim, sessionToken)
            };
        }
    }

    const fromItems = parseEquipmentListServer(fromDoc.data && fromDoc.data.equipment);
    const item = fromItems.find(it => it.key === itemKey);
    if (!item) {
        return { status: 404, error: 'Item not found on source character' };
    }

    let moveQty;
    if (quantity === 'all' || quantity === 'ALL') moveQty = item.qty;
    else moveQty = parseInt(quantity, 10);
    if (!Number.isFinite(moveQty) || moveQty < 1) {
        return { status: 400, error: 'quantity must be a positive number or "all"' };
    }
    if (moveQty > item.qty) moveQty = item.qty;

    item.qty -= moveQty;
    const fromNext = fromItems.filter(it => it.qty > 0);

    const toItems = parseEquipmentListServer(toDoc.data && toDoc.data.equipment);
    const existing = toItems.find(it => it.key === itemKey);
    if (existing) existing.qty += moveQty;
    else toItems.push({ qty: moveQty, name: item.name, key: item.key });
    toItems.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    fromDoc.data = Object.assign({}, fromDoc.data, {
        equipment: serializeEquipmentListServer(fromNext)
    });
    toDoc.data = Object.assign({}, toDoc.data, {
        equipment: serializeEquipmentListServer(toItems)
    });

    fromDoc.revision = (fromDoc.revision || 0) + 1;
    toDoc.revision = (toDoc.revision || 0) + 1;
    fromDoc.updatedAt = nowIso();
    toDoc.updatedAt = nowIso();
    if (fromDoc.claim && fromDoc.claim.sessionId === sessionToken) {
        fromDoc.claim.lastSeen = nowIso();
    }

    const savedLabel = sess.label || (isDm ? 'DM' : fromCharId);
    const savedRole = isDm ? 'dm' : 'player';
    stampLastSavedBy(fromDoc, savedLabel, savedRole);
    stampLastSavedBy(toDoc, savedLabel, savedRole);
    writeDoc(fromPath, fromDoc);
    writeDoc(toPath, toDoc);

    return {
        status: 200,
        mode: 'transfer',
        itemKey,
        quantity: moveQty,
        itemName: item.name,
        from: {
            charId: fromCharId,
            revision: fromDoc.revision,
            equipment: fromDoc.data.equipment
        },
        to: {
            charId: toCharId,
            revision: toDoc.revision,
            equipment: toDoc.data.equipment
        }
    };
}

module.exports = {
    SCHEMA_VERSION,
    dataRoot,
    defaultDataRoot,
    runWithDataRoot,
    migrateIfNeeded,
    hasSplitLayout,
    writeSplitFromState,
    buildSnapshot,
    buildPlayerExportPayload,
    filterCharacterPrivacy,
    publicClaim,
    buildEntry,
    claimSeat,
    claimDmSeat,
    heartbeat,
    releaseSession,
    getSession,
    putCharacter,
    transferEquipment,
    acceptOffer,
    denyOffer,
    ackDmForce,
    setDmEditLock,
    putCombat,
    putMap,
    putMeta,
    getActiveCampaignId,
    setActiveCampaignId,
    monolithPath,
    characterPath,
    combatPath,
    mapPath,
    metaPath,
    readDoc,
    listCharacterIds,
    createBackupSnapshot,
    listBackups,
    restoreBackup
};
