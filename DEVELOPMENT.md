# Development status — Beer Club D&D Campaign Tracker

**Audience:** anyone working on this repo (local or collaborators).  
**Scope:** self-hosted, personal / table-use program. This tree is the **internal proof of concept** before any larger rewrite or different product direction.

This file is **tracked in git** so the whole group can see priorities and history.  
Machine-only notes (paths, personal scratch) stay in `LOCAL_NOTES.md` (gitignored).

---

## What we are building

A **self-hosted campaign dashboard** for a home table:

- Runs on a home box (Node or Docker); shared over LAN (or VPN such as Tailscale).
- One shared campaign state, character sheets, map, dice/combat, session logs.
- PIN-gated DM notes kept out of the broadcast state.
- No cloud accounts required for the POC.

**Hosting intent (POC):** one primary instance a host can run at home **or** rent on a cloud box (e.g. Azure) — same Docker + `DATA_DIR` model. Small group (&lt;10 live clients) may reach it over the internet when the host exposes a port (or tunnel/HTTPS). DNS is optional (host’s choice). Not multi-tenant SaaS.

**Out of scope for this document and for current POC work:** multi-tenant cloud product, accounts/billing, marketplace/competitor positioning, and business/legal go-to-market. Serverless rewrites (e.g. Cloudflare Workers as the app host) are out unless goals change — see OpsVault decision `brain/decisions/2026-12-06-beer-club-dnd-architecture.md`.

---

## How we work (conventions)

| Topic | Practice |
|--------|----------|
| Shared default branch | `main` — matches upstream; avoid breaking the live table without agreement |
| Experimental work | Local branches (e.g. `local/dev`); push/PR only when ready to share |
| Live campaign data | Never commit `data/`, saves, backups, or DM notes (see `.gitignore`) |
| Maps / art | Not in git (copyright). Hosts supply files beside the app or via asset paths |
| Personal scratch | `LOCAL_NOTES.md` (ignored) — not a substitute for this file |
| Focus | Prefer reliability and QoL at the table over new adventure content |
| UI layout | Left sidebar = navigate; **right panel owns actions** for that view (self-contained) |

---

## Current focus

**Theme (next):** cheaper sync / poll (F8); spell-slot level-up helpers (leftover of P2 #11); broaden automated tests beyond store sync + backups; playtest host path (tunnel/Azure).

**Theme (landed):** multi-device trust v1; Game Board + table PIN; safer Import/Reset/Delete; F6 map-missing UX; F9 in-app backup/restore (incl. encrypted DM-notes backups); server-side DM admin gates (F10); `app.js` module split; party HP strip; mobile layout fixes; Proficiency Bonus + Max HP level-up suggestions; **playtest feedback bubble + hidden site-ops console (F11)**.

Design summary lives in **this file** (below) and in History. Detailed local planning notes stay on each contributor’s machine (not in git).

### Feature tracker

| ID | Item | Status | Notes |
|----|------|--------|--------|
| F0 | Entry / seat page | **Done (v1)** | After game unlock; map + seats + DM Notes PIN |
| F0b | Game Board + table PIN | **Done (v1)** | Dropdown of games; table PIN unlock; data under `games/<id>/` |
| F0c | Blank D&D template | **Done (v1)** | Reset → empty table (not seed party); LMoP keeps live data |
| F1 | Shared vs local UI state | **Done (v1)** | Zoom/tab local only (`dnd_local_ui`); not in server docs |
| F2 | Split files + per-doc revision | **Done (v1)** | `lib/store.js`; migrate from monolith; `DATA_DIR/campaign/<id>/{meta,map,combat}.json` + `characters/*.json` |
| F2b | Seat claim + helper offers | **Done (v1)** | Holder direct write; others → pending offer; Accept/Deny + summary |
| F2c | DM force apply | **Done (v1)** | DM session writes live; holder “DM changed … Reload” |
| F2d | DM prep lock | **Done (v1)** | Lock/Unlock on **Characters panel** (not sidebar); player writes **423** while locked |
| F2e | DM Edit Specs gated on lock | **Done (v1)** | **Edit Character Specs** greyed until **Lock This Sheet**; open modal also guards |
| F2f | Panel self-contained chrome | **Done (v1)** | Status line full-width nowrap under Characters header |
| F2g | Edit modal ability layout | **Done (v1)** | Ability scores stack vertically (STR→CHA), not 6-across |
| F2h | Equipment inventory scroll UX | **Done (v1)** | Scroll host owns bar (arrow cursor); textarea keeps text caret; still scrolls |
| F3 | Visible connection + save status | **Done (v1)** | `#sync-status` Live / Saving / Conflict / Offline |
| F4 | Safer Reset & Import | **Done (v1)** | Preview + type `IMPORT`; Reset type `RESET`; Blob export; full `/api/state` replace; Import/Reset DM-seat only |
| F5 | Schema `version` on saves | **Done (v1)** | `schemaVersion: 2` in manifest |
| F6 | Missing map / asset UX | **Done (v1)** | Overlay title/body distinguish "no map set" vs "map file failed to load" (DM vs player copy); corrupt-but-200 image also now surfaces an error |
| F7 | localStorage vs server authority | **Done (v1)** | Server snapshot authoritative; local cache strips UI-only fields |
| F8 | Full re-render / poll cost | **Backlog** | ~3s poll + broad `renderAll()`; fine at table scale, still open |
| F9 | In-app restore from rolling backups | **Done (v1)** | DM Backups panel; gzip split-layout snapshots on piece writes (15 min throttle); encrypted DM-notes backups |
| F10 | DM-gated admin actions | **Done (v1)** | Import/Delete/Clone/Create via `POST /api/state/admin-replace`; Export package + Backups DM-seat gated |
| F11 | Playtest feedback + hidden site admin | **Done (v1 basics)** | Corner feedback bubble on all main screens; sanitize + rate-limit; `config/site.json` (or `DATA_DIR/site-config.json`) phrase + path; `/api/site-admin/*`; HTML only at configured path (default `/site-ops`, **no in-app link**). Admin: read/clear feedback, list games + campaign/character summary. Tenant-ready shape later — not multi-tenant yet. |

Update this table when focus changes.

### Completed summary (v1 multi-device + DM sheet UX)

- **Server/store:** versioned multi-file campaign store; one-time migrate from `campaign_state.json`; seats/sessions; claim; helper offers; DM force; prep lock; backup snapshots; `lastSavedBy`.
- **Client:** entry gate → claim → main app; piecewise saves (holder character + shared map/combat/meta); poll `/api/snapshot`; Accept/Deny / DM reload notices; sync chrome; ES modules under `js/`.
- **DM Characters flow:** pick tab → **Lock This Sheet** → **Edit Character Specs** → save → **Unlock**; status line shows working-on / locked without early word-wrap.
- **Still open:** cheaper poll (F8); spell-slot automation; broader automated tests (seats, DM notes crypto, client).

---

## Known issues & QoL backlog

Priorities are for a **home self-hosted POC**, not a commercial roadmap.

### P0 — data loss / multi-device trust

| # | Issue | Status |
|---|--------|--------|
| 1 | Last-write-wins (monolithic full-state POST) | **Addressed (v1)** — split docs + revisions + offers (F2 / F2b) |
| 2 | Personal UI mixed into shared state | **Addressed (v1)** — F1 |
| 3 | Silent save/sync failure | **Addressed (v1)** — F3 |
| 4 | No seat identity / unaware helper edits | **Addressed (v1)** — F0 / F2b / F2c |
| 5 | **DM-force "Reload sheet" prompt not appearing for the seat holder** | **Could not reproduce (2026-09-05) — needs more specific repro from reporter** |

Residual risk: full `POST /api/state` still exists for import/compat paths; prefer piece APIs in normal play.

**#5 detail:** when the DM edits a character's data (e.g. HP via the damage/heal modal) while a player holds that seat, the player is supposed to get a "DM changed &lt;character&gt;... Reload sheet to see updates" confirm prompt so their local sheet doesn't silently go stale. Originally reported as not firing.
- **2026-09-05 investigation:** ran a real two-session repro (one browser tab claiming the player seat on a character, a second tab as DM editing that character's HP) against the test game. The mechanism worked correctly in both scenarios tried: (a) a pre-existing unacknowledged `lastDmForce` fired the confirm prompt immediately on a fresh player-seat claim/boot; (b) a live DM HP edit while the player tab stayed connected (backgrounded, not focused) was picked up by the next ~3s poll and fired the prompt correctly. Confirmed end-to-end via direct state inspection: `dmForces` populated correctly, `confirm()` fired with the right message, and after acknowledging, the player's local HP updated to match and `dmForces` cleared.
- **Could not reproduce the reported failure.** Possible explanations, not yet ruled out: (a) the player session at the time wasn't actually holding a live seat claim (`processSeatNotices()` in `js/sync.js` silently no-ops if `SeatSession.get()` isn't `role: 'player'` with a matching `characterId` — no error, no log, easy to mistake for "the feature is broken" if the seat claim had quietly lapsed or was on a different device/session than expected); (b) real-browser dialog suppression — Chrome offers "Prevent this page from creating additional dialogs" after repeated `confirm()`/`alert()` calls from the same origin in a session, which would silently swallow this exact prompt if it had been checked earlier in that browser; (c) the user's description ("prompting user to confirm changes") may refer to the separate **offer** flow (`state.offers[charId]`, a different code path for a non-holder player editing a character they don't hold) rather than this DM-force flow — worth confirming which prompt wording was actually seen.
- **Next step if this recurs:** get exact repro steps (which browser/device for each side, whether the player seat was freshly claimed or already held, exact prompt wording if any partial message appeared) rather than re-investigating blind — the mechanism itself is confirmed working as designed.

### P1 — footguns and first-run clarity

4. **Reset / Import power** — **Addressed (v1 / F4)** (+ partial F10)  
   Import preview + type `IMPORT`; Reset type `RESET`; DM seat required when seats active; full server replace. Export uses Blob download.

5. **Export via data-URI** — **Addressed (v1 / F4)**  
   Blob + object URL download of shared document only.

6. **No schema version** — **Addressed (v1 / F5)**  
   Manifest carries `schemaVersion: 2`.

7. **Missing map asset** — **Addressed (v1 / F6)**  
   Default expects `phandelver-map-exterior-player.webp` (or `mapImage` path). File is intentionally not in git. Error detection + a status line already shipped 2026-08-30; this pass closes the remaining gap where the overlay headline read "No map uploaded" even when a specific file was set but failed to load.

8. **localStorage dual path** — **Addressed (v1 / F7)**  
   Server snapshot is authoritative; local cache is subordinate.

### P2 — feel and ops at the table

9. **Poll + full `renderAll()`** — **Open (F8)**  
   ~3s full fetch and broad re-render; fine for a small table and small JSON, gets noisier as history/logs grow.

10. **Rolling backups are server-only** — **Addressed (2026-09-06, F9)**  
    In-app DM-only "Backups" panel to list and restore. Backups now snapshot the split-layout data itself (gzip, not a monolith copy) and trigger on *every* meta/map/combat/character write (piece-saves included, throttled to at most one auto-snapshot per 15 min), not just full-state writes — closes a real gap where ordinary gameplay edits were never backed up. DM Notes are backed up separately, AES-256-GCM encrypted with a key derived from the DM PIN, since the live `dm_notes.json` holds notes in plaintext and a plain copy would leak them to anyone with filesystem access. See "Backups (ops note)" below and History.

11. **Level-up partial automation** — **Partial (2026-09-14)**  
    Proficiency Bonus and Max HP now live-suggest in Edit Character Specs when Level changes — added editable **Hit Die** and **Proficiency Bonus** fields; delta-based, not a recompute-from-formula, so a DM's manual override always becomes the base for the next level-up (never silently overwritten). Spell slots are still fully manual — no editor UI exists for them at all yet (per-class 5e progression tables + a caster-type concept would be needed, out of scope this pass; see History).

12. **No compact party combat overview** — **Addressed (2026-09-05)**  
    Added a "Party Status" strip at the top of the Dice & Combat panel: a compact, color-coded HP pill per party character, sourced live from each character's sheet HP (not the combat tracker), always visible regardless of whether combat/initiative is active.

13. **Mobile / small screens** — **Partial (2026-09-07)**  
    A targeted phone-width audit (390px) found and fixed two real bugs: the Map panel's 2-column grid had no mobile fallback at all (details panel text wrapped to one word per line); seven modal forms used a raw 2-column grid for paired fields with no `min-width: 0` safety net, so on a phone the columns couldn't shrink and several fields (XP, Armor Class, Background, Subclass on Edit Character Specs; also Add Combatant, Add Skill, Add Equipment, Session Log editor) were cut off past the screen edge, reachable only via a near-invisible scrollbar. Both fixed — see History. Everything else audited (sidebar nav, character sheet, combat/dice panel, session logs, all other modals) already rendered correctly and needed no changes. Not a full audit of every interaction (e.g. touch-drag map-pin placement wasn't specifically re-tested) — flag if something else turns up.

14a. **Save-before-revisions-loaded can silently no-op** — **Addressed (2026-09-06)**  
    `smartSaveToServer()` (`js/sync.js`) already had a top-level fallback for *all* revisions being empty, but the per-document Map/Meta/Combat blocks each read `if (typeof baseRevision === 'number') { ...PUT... }` with no `else` — if just that one document's revision hadn't loaded yet (revisions for other documents already present, so the top-level guard didn't trip), the block silently did nothing: no PUT, no error, no reload, and the function still reported `'Saved'` at the end. The edit lived only in local UI state until the next ~3s poll silently reverted it. Fixed by adding the same reload/full-save fallback used elsewhere in the function to all three blocks. Verified by deleting `state.revisions['map:<id>']` in a live session and confirming a party-position edit now reaches the server instead of vanishing.

14. **Seed vs empty start** — **Addressed (2026-08-25/26)**  
    Empty table heal loop fixed; **Create Campaign** on map empty state + Campaign Settings guarded when no active campaign; blank create uses full `POST /api/state`.

### P3 — maintainability (POC health)

15. **Large monolithic front end** (`app.js`) — **Addressed (2026-09-04)** — split into ES modules (`js/` directory), one subsystem per module (see "Frontend module map" in Design notes, and History). `app.js`: 5,934 → 207 lines across 11 focused `js/*.js` modules.  
16. **Little or no automated test coverage** — **Partial (2026-09-07)** — `npm test` (Node's built-in `node:test`, zero new deps) now covers `lib/store.js`'s piece-save revision/conflict engine and the backup/restore subsystem, 16 tests. Still open: seat/session lifecycle, DM Notes encryption, everything client-side. See History.  
17. **Admin vs player** — **Addressed (2026-09-06)** — seats + DM prep lock; Import, Delete Campaign, Clone Campaign, and Create Campaign are now DM-gated **server-side** (F10), not just in the client UI. See History.  
18. **Observability** — **Addressed (2026-09-07)** — every meta/map/combat/character document now carries `lastSavedBy: { label, role, at }`, and table-scoped requests log the resolved seat identity, not just method+path. See History.

### Explicitly deferred (not current POC goals)

- Multi-tenant cloud hosting, accounts/billing, “public internet as a product.”  
- Rewriting the app for serverless (Workers/Pages) as the primary runtime.  
- Full VTT (maps with fog, tokens combat grid, etc.) competitor scope.  
- Bundling copyrighted adventure maps or official branding in the repo.  

**Near-term direction (not a stack change):** make install/playtest easier (Docker portability home↔Azure, short host docs, optional tunnel/HTTPS); smooth table feel (F8); optional read-only observer seat later. Architecture decision locked 2026-12-06 in OpsVault.

---

## Design notes (landed + remaining)

### Shared document vs local UI (F1) — landed

**Syncs (campaign truth):** campaigns, characters, combatants, combat round/index, roll history, session logs, map markers, party position, campaign-level settings all players must see.

**Per-browser (local):** selected character tab, map zoom/pan, modal open state, “adding marker” chrome, ephemeral UI.

### Revision / conflict (F2) — landed (v1)

- Per-document `revision` on character / map / combat / meta.  
- Client sends last-seen revision; mismatch → **409** + current doc.  
- Helper non-holders → **202** pending offer; holder Accept/Deny.  
- DM writes apply; holder prompted to reload.  
- Prep lock → player write **423** until DM unlocks.

### Status UI (F3) — landed

Recognize without devtools: **Live**, **Saving…**, **Conflict — reload**, **Offline / unreachable** (and related save chrome).

### DM Characters panel flow (F2d–F2f) — landed

1. Left nav → **Characters**  
2. Right panel → pick character tab  
3. **Lock This Sheet** → **Edit Character Specs** → save → **Unlock This Sheet**  
4. Status row under header (single line when width allows)

### Backups (ops note) — F9, landed 2026-09-06

**The monolith mirror vs. the live layout.** `campaign_state.json` is a legacy full-state mirror, written on every full-state POST, kept only for backward-compatible `GET /api/state` and as the one-time migration source. It is **not** the live source of truth — that's the split per-document layout (`manifest.json` + `campaign/<id>/{meta,map,combat}.json` + `campaign/<id>/characters/<charId>.json`, all written through `writeDoc()` in `lib/store.js`). See the comment on `store.monolithPath()`.

**Campaign-data backups.** `store.createBackupSnapshot()` reads the current split-layout files straight off disk, bundles them (manifest + every campaign's meta/map/combat/characters) into one JSON object, and gzips it to `backups/backup-<timestamp>.json.gz` under the game's data root. Hooked into `writeDoc()` itself — the single low-level function every meta/map/combat/character write funnels through (piece-saves *and* full-state writes) — so it covers ordinary gameplay edits, not just full-state writes like the old mechanism did. Throttled to at most one automatic snapshot per 15 minutes; `force: true` (manual "Back Up Now", and always right before a restore) bypasses the throttle. Capped at **30**, oldest pruned. Excludes `sessions.json` (stale seat claims shouldn't be restored) and `dm_notes.json` (see below). Restoring bumps every restored document's revision strictly above whatever's currently live, which forces every connected client into the app's existing conflict/reload path on its next poll — no new client-side sync logic needed.

**DM Notes backups.** Kept separate and PIN-encrypted (AES-256-GCM, key derived via `crypto.scryptSync(pin, salt, 32)` — the same primitive already used for PIN hashing), since `dm_notes.json` holds notes in plaintext on disk (the PIN only gates API access, not the raw file) and a plain backup copy would leak them to anyone with filesystem access without needing the PIN at all. Each backup stores the salt that was active when it was taken (salts aren't secret), so it stays decryptable even after a later PIN change. Triggered on every notes save/setup (infrequent — no throttle needed), own 30-backup cap in `backups/dm-notes/`. A failed AES-GCM auth tag on restore *is* the "wrong PIN" signal.

**UI.** DM-only "Backups" button in the sidebar (same `canUseDestructiveAdmin()` gate as Import/Export/Delete Game) opens a modal listing both backup types; campaign-data restores need typing `RESTORE` to confirm, DM-notes restores need the PIN that was active at backup time. `js/backups.js` owns the panel.

**Old format.** The previous mechanism's `campaign_state.backup-*.json` files (uncompressed monolith copies) are left untouched on disk but are no longer created or listed — only the new `backups/*.json.gz` files show up in the UI.

### Frontend module map (P3 #15) — landed

`app.js` is now a thin ES module entry point (~200 lines: boot sequence, nav, master renderer, `window.*` bridges). Everything else lives under `js/`:

| Module | Owns |
|---|---|
| `js/utils.js` | Generic helpers (`escapeHtml`, `signed`, HP color, textarea auto-grow, dice sound) |
| `js/auth.js` | DM/seat-role check (`canUseDestructiveAdmin`, `requireDmAction`) |
| `js/state.js` | Shared `state` object, local-UI persistence, `getActiveCampaign`/`getActiveCharacter` |
| `js/sync.js` | Server snapshot load/save, debounced piece-save, poll loop, seat notices, `logRoll` |
| `js/dmNotes.js` | PIN-gated DM private notes |
| `js/sessionLogs.js` | Session log panel |
| `js/map.js` | Map panel, markers, upload lifecycle |
| `js/combat.js` | Combat tracker + dice roller |
| `js/campaigns.js` | Campaign settings, CRUD, selector |
| `js/characters.js` | Character sheet, equipment, skills, rests, coins (largest module) |
| `js/importExport.js` | JSON import/export, reset, admin-tools chrome |
| `js/feedback-widget.js` | Corner feedback bubble (non-module IIFE; loaded on `index.html` + site-admin) |
| `js/site-admin.js` | Hidden site-ops console client |

Also: `lib/site-config.js`, `lib/feedback.js`, `lib/site-admin.js`; `config/site.example.json`; `site-admin.html` (served only at configured admin path).

**Circular imports are expected and safe** in this graph — several modules import back from `app.js` or from a sibling module (e.g. `js/sync.js` ↔ `js/combat.js`, `js/map.js` ↔ `js/campaigns.js`). Every circular edge is documented with a comment at its import site explaining why it's safe (the imported binding is only ever referenced inside a function body, never at module-evaluation time) — read that comment before "fixing" what looks like a cycle.

---

## History

Newest first. Record shared, meaningful changes (behavior, repo process, fixes). Skip pure personal env details.

### 2026-12-06 / CONFIG.md host guide

- Added tracked **`CONFIG.md`**: from-scratch Docker/native install, folders (`maps`, `data-local`), `.env` / `HOST_PORT`, site-ops config load order, env table, switching which clone Docker runs. README “Run anywhere” points here so the landing page stays short.

### 2026-12-06 / Playtest feedback + hidden site admin (F11 basics)

- Corner **Feedback** bubble on the main app (all screens) and site-ops page; `POST /api/feedback` sanitizes (whitespace, tags, SQL-ish tokens), length-caps, rate-limits per IP hash; stores under `DATA_DIR/feedback.json`.
- Host config: `config/site.example.json` → copy to gitignored `config/site.json` and/or `DATA_DIR/site-config.json`. Fields: `adminPath`, `adminPhrase`, feedback limits. Env overrides: `SITE_ADMIN_PATH`, `SITE_ADMIN_PHRASE`, `SITE_CONFIG_PATH`.
- Hidden console at `/{adminPath}` (default `/site-ops`) — **no nav link**. Unlock with phrase → read/clear feedback, list all games, open campaign/character summary (no PIN hashes / DM notes).
- Tests: `test/feedback-site-admin.test.js`. `npm test` → 25 pass.

### 2026-12-03 / Privacy + save hardening (five fixes)

1. **Equipment transfer** — new `POST /api/characters/:campaignId/:charId/transfer-equipment` moves inventory only (seat/revision/lock checked). Client no longer uses full-state POST for transfers. `writeSplitFromState` also preserves omitted `playerNotes` / `playerPassphrase` so any remaining player full-state save cannot blank other sheets’ private fields.
2. **Seat tokens** — snapshots and conflict payloads expose `publicClaim` (`label`, times, `isMine`) and never `sessionId`. Client seat-taken check uses `isMine`.
3. **Overlapping saves** — `smartSaveToServer` queues a follow-up when a save is in flight, skips unchanged pieces via fingerprints, and combat 409 reloads instead of retrying a stale tracker payload.
4. **Static allowlist** — only `index.html`, `app.js`, `data.js`, `seat-entry.js`, `style.css`, `/js/*.js`, and image `/maps/*` are served.
5. **HTML escape** — weapon/spell (and ability card) campaign fields go through `escapeHtml` before `innerHTML`.

Tests: `test/store.privacy-transfer.test.js` (+ backup listNewest timing flake fix). `npm test` → 20 pass.

### 2026-12-02 / Status sync (docs only)

Brought the **Current focus** / feature tracker in this file back in line with landed History: marked **F9** and **F10** Done (v1); next theme is F8 + spell-slot helpers + broader tests. No code changes. Collaborator clone on Jarvis is on `main` @ `02cc1c7` (same tip as `origin/main`); `npm test` → 16 pass.

### 2026-09-14 / Level-up automation for Proficiency Bonus + Max HP (P2 #11, partial)

Investigating the backlog item found the gap was actually worse than described: `proficiencyBonus` had no editor UI at all and no connection to Level — meaning skill/save modifiers were silently wrong for any character above level 4 unless someone hand-edited the raw JSON. Also no `hitDie` field existed, so there was nothing to base a Max HP calculation on.

Added: an editable **Hit Die** field (d6/d8/d10/d12 dropdown) and an editable **Proficiency Bonus** field to Edit Character Specs. While the modal is open, changing Level (or CON, or Hit Die) live-recomputes suggested values for both, shown with an explanatory hint — but critically, **the suggestion is a delta on top of whatever was already stored, not a recompute from an absolute formula.** Proficiency Bonus uses the standard universal 5e tier formula (`2 + floor((level-1)/4)`, same for every class — only the *change* in tier since the modal opened is added). Max HP uses `levels gained × (hit die average + CON modifier)`. Per explicit user instruction: the DM can freely overwrite either suggested value before saving, and whatever gets saved becomes the base the *next* level-up's delta is computed from — never silently overwritten by the formula. Leveling up (a Max HP increase) also heals current HP by the same amount, matching 5e's "you gain the HP immediately" rule; a Max HP decrease just clamps current down as before.

Verified the full loop live: level 1→5 correctly suggested Prof +1/HP +20; manually overrode Max HP to 35 instead of the suggested 30 and saved; reopened the modal and confirmed it now showed 35 (not 30) as the starting point; leveled 5→6 (same proficiency tier) and confirmed the new suggestion was exactly 35+5=40, built on the overridden value; leveled back down to 5 and confirmed it reverted cleanly to the original snapshot (3 / 35) with the hint hidden. Character sheet, skill/save modifiers, and the activity log ("Level 1 → 5...") all confirmed correct afterward.

Spell slots remain entirely manual — deliberately out of scope this pass. There's no editor UI for them at all currently (only display + expend/restore), and real automation would need a full per-class 5e spell-slot progression table plus a way to know caster type, which doesn't fit cleanly since Class is a free-text field here, not a fixed list.

### 2026-09-07 / Mobile layout fixes — map panel + modal form overflow (P2 #13, partial)

Audited the app at a real 390px phone viewport (browser-window resizing wasn't available this session, so verification used a phone-sized `<iframe>` on a same-origin harness page — an iframe gets its own independent viewport for CSS media queries, close to actual device testing). Found and fixed two real bugs, confirmed everything else already worked:

1. **Map panel had no mobile layout at all.** `.map-view-container` (`style.css`) was a fixed `2fr 1fr` grid with a forced `height: calc(100vh - 140px)` and no `@media` override anywhere — on a phone both the map and the "location details" side panel got squeezed into unreadably narrow columns (the details text wrapped to one word per line). Added a `max-width: 900px` block: stacks to one column, lets the panel scroll instead of clipping (same `#panel-map { overflow: hidden }` → per-panel-scroll-host pattern already used for `#panel-characters` and the combat panel), and gives the map itself a sane `50vh` height instead of the desktop-only 100vh-based calc.
2. **Seven modal forms overflowed horizontally on a phone.** `Edit Character Specs`, `Add Combatant`, `Add Skill`, `Add Equipment`, and the `Session Log` editor each laid out paired fields (Level/XP, Max HP/Armor Class, etc.) in a raw inline `display:grid; grid-template-columns:1fr 1fr` (or `2fr 1fr` / `100px 1fr`). Grid items default to `min-width: auto`, which respects an `<input>`'s intrinsic minimum width (~150-190px) — two of those per row forced the modal wider than the viewport, with several fields (XP, Armor Class, Background, Subclass on the worst-hit modal) cut off past the screen edge and reachable only via a barely-visible scrollbar. Replaced the six duplicated inline styles with a shared `.form-row-2col` class (`min-width: 0` fix + a `max-width: 480px` breakpoint that stacks pairs to one column) — one fix point instead of patching six near-identical inline styles individually, and it caught a real specificity bug of its own (the `.form-row-wide`/`.form-row-qty` two-class modifiers out-specificity'd the single-class mobile override; fixed by listing all three combinations in the media query).

Verified both fixes at 390px (screenshots) and re-verified desktop width is visually unchanged (same modals, same map layout, pixel-identical). No console errors. Not exhaustive — touch-specific interactions like drag-placing a map pin weren't separately re-tested.

### 2026-09-07 / First automated test coverage — sync engine + backups (P3 #16, partial)

Added `test/` using Node's built-in `node:test` runner (zero new deps, matches this project's no-build-tool approach) — run with `npm test`. Scoped to the two highest-risk areas per the backlog's own "especially around sync" callout: `lib/store.js`'s piece-save revision/conflict engine (`putCharacter`'s DM-force/holder/reclaim/unclaimed/helper-offer branches, `putPiece` shared by `putCombat`/`putMap`/`putMeta`, `acceptOffer` attribution) and the backup/restore subsystem just added for P2 #10. 16 tests, `test/helpers.js` for a hermetic per-test temp data root via `store.runWithDataRoot()`.

Writing the backup tests caught a real (if narrow) latent bug: `createBackupSnapshot()`/`createDmNotesBackupSnapshot()` named files by millisecond timestamp alone, so two backups landing in the same millisecond (e.g. a manual "Back Up Now" immediately followed by a restore's pre-restore safety snapshot) would silently overwrite each other. Fixed by appending a random suffix to both filename generators (`lib/store.js`'s `backupFileName()`, `server.js`'s `dmNotesBackupFileName()`).

Not yet covered: seat/session lifecycle (claim/heartbeat/release/prune), DM Notes PIN/encryption, anything client-side. Left as future test-coverage work if wanted.

### 2026-09-07 / "Who saved last" observability (P3 #18, addressed)

Two additions, both server-side only (no client changes):

1. **`lastSavedBy` on every document.** Character, map, combat, and meta documents now carry `lastSavedBy: { label, role, at }`, stamped at every real write site: `putCharacter()`'s direct/DM-force/reclaim/unclaimed branches, `acceptOffer()` (attributed to the offer's original author via `offer.fromLabel`, not whoever clicked accept), `putPiece()` (shared by `putCombat`/`putMap`/`putMeta`, now takes a `sessionToken` param), and `writeSplitFromState()` (full-state writes, given a `savedBy` resolved from the requester's session in `server.js`). Answers "who last touched this" by just reading the document — no log-diving needed, and it survives log rotation since it lives with the data.
2. **Enriched request log for table-scoped API calls.** `handleTableApi()` now logs `[game] METHOD /path seat=role:label` (resolved from the session header) in addition to the existing bare `method + url` line at the very top of the request handler. Header-only (fires before the body is parsed), which covers the vast majority of real traffic since the client always sends `X-Session-Token` once a seat is claimed.

Verified via a live DM session: character HP edits, map moves, and full-state writes all correctly stamp `lastSavedBy`; the enriched log line shows the right seat identity for each.

### 2026-09-06 / In-app backup & restore UI (P2 #10 / F9, addressed)

Added a DM-only "Backups" panel. Two changes bundled together:

1. **New backup format/coverage.** Replaced the old rolling-backup mechanism (a raw copy of the legacy `campaign_state.json` monolith, only triggered on full-state writes) with `store.createBackupSnapshot()`: reads the current split-layout files (manifest + every campaign's meta/map/combat/characters) straight off disk and gzips them into one dated bundle. Hooked into `writeDoc()` — the single function every meta/map/combat/character write already funnels through — so it now covers ordinary piece-saves too, throttled to one automatic snapshot per 15 min (force-bypassed for manual "Back Up Now" and the safety snapshot always taken right before a restore). Still capped at 30. Removed the now-superseded monolith-copy call sites in `lib/store.js` (`writeSplitFromState`) and `server.js` (`saveStateSafely`) — old `campaign_state.backup-*.json` files are left on disk untouched, just no longer added to.
2. **DM Notes backed up separately, PIN-encrypted** (AES-256-GCM, key derived from the DM PIN via the same `scryptSync` primitive already used for PIN hashing) — `dm_notes.json` holds notes in plaintext, so a plain copy would leak them without needing the PIN. Own 30-backup cap in `backups/dm-notes/`, triggered on every notes save.

New: `js/backups.js` (panel), 5 new server routes (`/api/backups*`, `/api/dm-notes/backups*`), all DM-seat gated. Restoring bumps every restored document's revision above whatever's currently live, reusing the app's existing conflict/reload machinery to push connected clients to reload — no new client sync logic needed.

### 2026-09-06 / Fix silent no-op on map/meta/combat piece-saves (P2 #14a, addressed)

`smartSaveToServer()` (`js/sync.js`) had a real gap distinct from the general "no revisions loaded yet" case (which was already handled): the Map, Meta, and Combat save blocks each guarded their PUT on `typeof baseRevision === 'number'` with no `else`. If only that one document's revision key was missing from `state.revisions` — e.g. right after switching the active campaign, while other documents' revisions were already populated — the block silently skipped the network call entirely, then the function still reported `setSyncStatus('Saved', 'ok')`. The edit existed only in local UI state and got silently reverted by the next poll. Added the same reload(player)/full-save(DM) fallback already used by the character-save loop to all three blocks. Reproduced live by deleting a single revision key and confirming a map edit now reaches the server; confirmed fixed the same way.

### 2026-09-06 / Server-side DM gating for Import, Delete Campaign, Clone Campaign (P3 #17, addressed)

`POST /api/state` (full-state replace) had no server-side authorization — only the shared table PIN was required, not a DM seat. The client hid/disabled the Import, Delete Campaign, and Clone Campaign controls unless `canUseDestructiveAdmin()`, but that's cosmetic: anyone who knew the table PIN could call the endpoint directly (curl/devtools) and fully wipe or replace the campaign, regardless of seat. "Delete Game" and character DM-lock/unlock already had real server checks — this was the one gap.

Fix: `POST /api/state` couldn't just get a blanket DM check, since it's also the shared fallback save path for ordinary per-seat gameplay saves (character/map/combat edits) when a piece-save can't run yet — gating it would have broken normal play for players. Instead added a new `POST /api/state/admin-replace` endpoint (server.js) that requires `sess.role === 'dm'` (403 otherwise) before reusing the same write path (factored into a shared `persistFullState()` helper). Repointed the four genuinely-admin call sites — Import apply, Delete Campaign, Clone Campaign, Create Campaign — to it via `saveStateToServer({ admin: true })` (`js/sync.js`); every other caller (player notes, item transfer, map upload, combat fallback save) is untouched and still hits the open `/api/state`. Verified via curl (no DM session → 403; DM session → 200; plain `/api/state` still open) and in-browser (Clone → Delete round trip as DM, persisted across a hard reload).

### 2026-09-05 / Compact party combat overview (P2 #12, addressed)

Added a "Party Status" strip above the Combat Turn Tracker in the Dice & Combat panel: one compact pill per party character showing name and current/max HP, color-coded on the same red→green spectrum as the character sheet's own HP display (`hpHealthColor()`). Sourced from `partyCharactersForCombat()` (live sheet data), so it's accurate whether or not those characters are on the initiative tracker, and updates automatically on every `renderAll()` (e.g. after a DM heal/damage action or an incoming sync). New: `renderPartyStatusStrip()` in `js/combat.js`. Browser-verified against the disposable test game: full HP (green), critical HP (red), and back to full — all rendered correctly with no console errors.

### 2026-09-04 / app.js module split — Phases 11-12: importExport.js, final cleanup (P3 #15, complete)

- **`js/importExport.js`**: `buildSharedExportPayload`, `updateAdminToolsChrome`, `refreshExportStaleBanner`, `normalizeImportPayload`, `summarizeImportPayload`, `applyFullStateReplace`, `initImportExport`. `updateAdminToolsChrome`/`refreshExportStaleBanner` were bundled in here too (not explicitly called out in the original plan) since they're admin/import-export permission chrome, tightly coupled to this subsystem and already calling `refreshExportStaleBanner` internally.
- `buildSharedExportPayload` finally leaves `app.js` — retires that circular edge on `js/sync.js` (repointed to `./importExport.js`, joining the same sibling-circular pattern as the others).
- **Phase 12 turned out to be nearly free**: what remained in `app.js` after Phase 11 (`bootCampaignApp`, `applySeatFocus`, `initSeatChrome`, `initNavigation`, the generic backdrop-close `initModals()`, `migrateAllCharacters`, `renderAll`, `window.*` bridges) was already exactly the clean entry-point/orchestrator the plan anticipated — nothing left to extract. Only change: reworded a stale "5. Modals Management" section-comment left over from the original numbered sections (numbering no longer meant anything after 6 phases removed most of those sections). Kept the filename as `app.js` rather than renaming to `js/main.js` — purely cosmetic, and renaming would've meant updating `index.html`, the `Dockerfile`, and every other module's `'../app.js'` circular-import path for zero functional benefit.
- `app.js`: 2,568 → 713 (Phase 11) → **207 lines** (Phase 12, cosmetic only, no further extraction). **Total across the whole split: 5,934 → 207 lines**, split across 11 focused `js/*.js` modules.
- Browser-verified: full DM boot, the admin-chrome buttons (Export/Import/Delete Game) rendering correctly, a real "Export Game (DM)" click chained through `fetch('/api/export-package')` → `downloadJsonBlob` → `refreshExportStaleBanner()` (confirmed via server log: both `/api/export-package` and `/api/export-status` fired; the stale-export banner correctly disappeared afterward), and panel navigation re-rendering character state correctly. Console clean throughout.
- **The app.js module split (P3 #15) is now complete.** See "Design notes" below for the final module map if picking this codebase up cold.

### 2026-09-04 / app.js module split — Phase 10: characters.js (P3 #15)

- **`js/characters.js`**: the biggest phase by far (~1,860 lines, 33 exports) — the full character sheet subsystem: DM lock chrome (`updateCharSheetChrome`, `dmToggleCharLock`), core render (`renderCharacterTabs`, `renderSelectedCharacter`), equipment (parse/format/render/add/remove/transfer + `initEquipmentInventory`), skills (get/render/add-custom + `initSkillsPanel`), backstory/player-private-notes (`setBackstoryTab`, `renderBackstoryAndTraits`, `renderPlayerPrivateNotes`, `initPlayerNotesUi`), resources/rests (`renderCharacterResources`, `applyRest`, `initRestButtons`), coins (`renderCoins`), the modifier-recalculation pair (`ensureProficiencyFlags`, `recalculateCharacterModifiers`), and the char-specs/HP modals (`openEditCharSpecsModal`, `openHPModal`) with their Save handlers folded into `initCharacterPanel` (same `initModals()`-extraction pattern as Phases 6-9).
- Kept as one file per the earlier decision (still ~3x smaller than the original app.js).
- `canEditPlayerPrivate` moves here from app.js — it was already circularly imported by `js/sync.js` (from Phase 4); repointed to `./characters.js`, joining the established sibling-circular-import pattern. No other module needed anything from this subsystem via a hidden circular edge (checked the whole `js/` directory, not just app.js, per the Phase 8 lesson) — every cross-reference was caught up front this time.
- `app.js`: 2,568 → **713 lines**.
- Thoroughly browser-verified directly (dialog overrides from the start, given the scale): character sheet render, HP damage via the folded-in modal handler, ability-check roll → combat panel navigation, Lock/Unlock sheet, Edit Character Specs → full modifier recalculation (confirmed STR score change propagated to both the ability card and the Strength skill), short rest, coin purse edit, and equipment add — all correct, console clean throughout.

### 2026-09-03 / app.js module split — Phase 9: campaigns.js (P3 #15)

- **`js/campaigns.js`**: campaign settings + CRUD — `initCampaignSettings`, `openDeleteCampaignModal`, `deleteCampaignById`, `buildStarterCharacter`, `buildBlankCampaign`, `createBlankCampaign`, `openCampaignSettingsModal`, `updateEmptyCampaignChrome`, `renderCampaignSelector`.
- **Corrected a stale claim from the original exploration/plan**: `openDeleteCampaignModal`/`deleteCampaignById` looked nested inside `initCampaignSettings` from their indentation, but direct brace-tracing showed they're already top-level functions — no restructuring needed, just moved as plain exports. (Second time this session a prior summary didn't hold up under direct verification — see also Phase 3's `state` reassignment correction.)
- Simplest phase yet: no `initModals()` extraction needed, since all this subsystem's modal handlers already lived inside `initCampaignSettings` itself.
- Two more circular-import repoints, both caught up front this time (lesson from Phase 8 applied): `js/sync.js`'s existing `renderCampaignSelector` import (from Phase 4) repointed from `../app.js` to `./campaigns.js`; `js/map.js`'s existing `updateEmptyCampaignChrome` import (from Phase 7) repointed the same way — now a second sibling-to-sibling pair (`map.js` ↔ `campaigns.js`, alongside `combat.js` ↔ `sessionLogs.js`).
- `app.js`: 3,073 → 2,568 lines.
- Browser-verified directly: Campaign Settings modal, Clone Campaign (full create path, not just the button wiring), and Delete Campaign — all correct, console clean throughout.

### 2026-09-03 / app.js module split — Phase 8: combat.js (P3 #15)

- **`js/combat.js`**: the entire combat tracker + dice roller + party-on-tracker helpers — 30 functions total, the largest single phase so far: `initDefaultCombatants`, `partyCharactersForCombat`, `combatantMatchesParty`, `isPartyMemberInCombat`, `parseOptionalCombatNumber`, `combatInitSortValue`, `buildCombatantFromParty`, `ensureAllPartyOnTracker`, `renderPartyQuickAddList`, `openAddCombatantModal`, `rollForCharacter`, `switchToCombatPanel`, `initCombatPanel`, `markCombatLocalEdit`, `saveCombatNow`, `sortCombatantsByInitiative`, `moveCombatant`, `getDiceRollerName`, `rollDie`, `formatDieFace`, `getDiceCount`, `resetDiceCountToOne`, `renderDiceFaces`, `rollDice`, `renderRollHistory`, `renderInitiativeList`, `nextCombatTurn`, `resetCombatTracker`, `sortInitiativeList`, `updateCombatAndSessionChrome`.
- Same pattern again: "Save Combatant (Initiative)" handler moved out of `initModals()`'s grab-bag into `initCombatPanel()`.
- **New pattern: sibling-to-sibling circular import.** `js/combat.js` needs `updateSessionLogChrome` from `js/sessionLogs.js`; `js/sessionLogs.js` needs `getDiceRollerName`, which moved here — so `sessionLogs.js`'s import was repointed from the old `../app.js` circular edge to `./combat.js` instead. `js/sync.js` also needed `getDiceRollerName` for its own `logRoll` (repointed the same way, from `../app.js` to `./combat.js`) — this is the first phase where two *feature* modules reference each other directly, not just "feature module ↔ app.js." Same safety argument applies (function-body-only usage) and it verified working correctly.
- Applied the Phase 7 lesson: checked every one of the 30 exports' `app.js` reference counts systematically before removing. Caught two real external callers this time (`rollForCharacter`/`switchToCombatPanel`, called from character-sheet roll buttons; `initDefaultCombatants`/`rollDie`/`renderRollHistory`/`renderInitiativeList`/`updateCombatAndSessionChrome`, called from campaign CRUD, character-sheet weapon rolls, and nav/render code) and imported them all correctly the first time — `app.js` booted clean on the first real browser load this phase.
- **Caught and fixed one more bug anyway, from a different cause**: forgot that `js/sync.js` *also* had its own circular import of `getDiceRollerName` from `../app.js` (predating this phase, from Phase 4) — removing the name from `app.js`'s export list broke that second, less obvious reference. Fixed by repointing `sync.js`'s import to `./combat.js` too. **Lesson refined further: when moving a function that other modules already reach via a circular `../app.js` import, grep the whole `js/` directory for that name, not just `app.js` itself** — `grep -rn "functionName" js/*.js app.js`.
- `app.js`: 3,842 → 3,073 lines.
- Browser-verified directly (not delegated to a fork, given the fork dialog-freeze issue from Phase 7): boot, a d20 roll through the full `rollDice` → `logRoll` → `renderRollHistory` chain, Next Turn (round advance), Add Combatant via the folded-in save handler, and Session Logs panel (exercising the new sibling circular import) — all correct, console clean.

### 2026-09-03 / app.js module split — Phase 7: map.js (P3 #15)

- **`js/map.js`**: the entire Map panel subsystem — `resolveCampaignMapUrl`, `showMapMissing`, `updateMapUploadChrome`, `bindMapImageLifecycle` (the F6 missing-map-overlay fix travels intact), `uploadMapFile`, `applyUploadedMap`, `openMapFilePicker`, `openAddMarkerModal`, `openEditMarkerModal`, `initMapPanel`, `renderMapMarkers`, `showMarkerDetails`, `showPartyDetails`.
- Same Phase-6 pattern: the "Save Map Pin" handler moved out of `initModals()`'s grab-bag into `initMapPanel()`.
- New circular-import edge: `js/map.js` ↔ `app.js` for `updateEmptyCampaignChrome` (not extracted yet, moves in the Campaigns phase), same safe pattern as the others.
- `app.js`: 4,364 → 3,842 lines.
- **Caught a real bug during verification** (fixed before commit, not shipped broken): `updateAdminToolsChrome()` (still in `app.js`) called `updateMapUploadChrome()` directly, but that function moved to `js/map.js` without being imported back — threw `ReferenceError` on every DM boot, silently swallowed by a `catch` block that called a blocking `alert()` before `console.error()`, which froze the tab (this is why the first verification attempt hung with no visible error — traced by overriding `window.alert`/`confirm`/`prompt` before reproducing). Fixed by adding `updateMapUploadChrome` to `app.js`'s import from `js/map.js`. Re-verified clean afterward: boot, DM chrome, character sheet, marker add via the moved Save handler, zoom.
- **Process note:** earlier phases only spot-checked a few function names for external callers before removing them from `app.js`; this phase's larger function count (13) meant a spot-check missed one. Going forward, check *every* exported name's app.js reference count systematically (`grep -c` per name) before removing, not just the ones that seem likely to be called elsewhere.

### 2026-09-03 / app.js module split — Phase 6: sessionLogs.js (P3 #15)

- **`js/sessionLogs.js`**: `getSessionActorName`, `formatSessionAdditionTime`, `renderSessionLogBody`, `renderSessionLogsList`, `displaySessionDetail`, `openNewSessionLogModal`, `openEditSessionLogModal`, `openAddToSessionLogModal`, `updateSessionLogChrome`, `initSessionLogsPanel`.
- **First phase to restructure `initModals()`** rather than move whole functions verbatim: the "Save Session Log" and "Player/DM append to log" click handlers used to live inline inside `app.js`'s grab-bag `initModals()` — moved out and folded into `initSessionLogsPanel()` instead (both still get called unconditionally during boot, so wiring order doesn't matter). This is the pattern the plan flagged as needing careful per-domain carving rather than a verbatim cut.
- Same established circular-import pattern reused for `getDiceRollerName` (from `../app.js`).
- `app.js`: 4,715 → 4,364 lines.
- Browser-verified with extra attention on the restructured handlers: create a new log, add a party addition, edit an existing log — all save/render correctly.

### 2026-09-03 / app.js module split — Phase 5: dmNotes.js (P3 #15)

- **`js/dmNotes.js`**: the PIN-gated DM Notes subsystem — `dmShow`, `dmApi`, `refreshDmGate`, `dmSetStatus`, `initDmPanel`, `dmState`. Confirmed physically misplaced inside app.js's old "Character Sheet" section comment despite being unrelated — now its own module.
- Clean extraction, no circular import needed — only depends on `sessionHeaders` from `js/sync.js` (normal one-directional import). `app.js` now imports just `initDmPanel`, the only cross-reference from outside this subsystem. `app.js`: 4,909 → 4,715 lines.
- Browser-verified: unlock with DM PIN, edit notes, autosave POST to `/api/dm-notes/save` round-trips, and the re-lock-on-navigate-away behavior all work identically to before.

### 2026-09-03 / app.js module split — Phase 4: sync.js (P3 #15)

- **`js/sync.js`**: the entire sync core — `sessionHeaders`, `setSyncStatus`, `applyServerSnapshot`, `checkSeatClaimStillMine`, `loadState`, `loadStateFromLocalStorage`, `saveState`, `queueSmartSave`, `saveStateToServer`, `smartSaveToServer` (~280 lines, moved whole per the earlier risk note), `showOfferPendingToast`, `processSeatNotices`, `isModalOpen`, `isUserEditing`, `isSharedStateEqual`, `startPollingSync`, `resetToDefaults`, `logRoll` (the shared activity-log helper), plus `IS_SERVER_MODE`. `app.js`: 5,770 → 4,909 lines.
- **First use of a circular import in this migration**: `js/sync.js` imports `renderAll`, `renderCampaignSelector`, `canEditPlayerPrivate`, `buildSharedExportPayload`, `getDiceRollerName` back from `app.js` (which now explicitly `export`s them) — these haven't moved to their own modules yet. Safe because every usage is inside a function body, never at module-eval time; documented with a comment at the top of `sync.js`. Will be cleaned up (import source updated, no longer circular) as each function moves in a later phase.
- **`_suppressCombatSyncUntil`** (unlike `state`, this one genuinely gets reassigned by code outside its owning module — combat's `markCombatLocalEdit`) is now private to `sync.js` with an exported setter `markCombatSyncSuppressedUntil(ms)`; `markCombatLocalEdit` (still in `app.js`, moves in the Combat phase) calls the setter instead of assigning directly.
- Browser-verified with the broadest pass yet: boot, a live character-HP-edit → debounced `smartSaveToServer` → network PUT round trip, a dice roll through `logRoll`, the 3s poll loop, and a full page reload re-fetching from `/api/snapshot`.

### 2026-09-03 / app.js module split — Phase 3: state.js (P3 #15)

- **`js/state.js`**: the shared `state` object, `LOCAL_UI_KEY`, `loadLocalUi`/`saveLocalUi`, `getActiveCampaign`, `getActiveCharacter`.
- `state` is exported as a `const` — confirmed (via direct code search, not assumption) that it's never wholesale-reassigned anywhere in the codebase, only mutated field-by-field (`state.campaigns = ...`), so a plain live-binding import is sufficient; no reassignment-safe wrapper needed.
- Riskiest phase so far (~50 functions read/write `state` across the whole app) — browser-verified with a broader pass than usual, including a full page-reload round-trip through `localStorage` to confirm `loadLocalUi`/`saveLocalUi` still restore `activeCharacterId`/`zoomLevel` correctly through the new module boundary.
- Also removed a stray orphaned section-comment left over from the Phase 1 extraction.

### 2026-09-03 / app.js module split — Phases 1-2: utils.js, auth.js (P3 #15)

- **`js/utils.js`**: `escapeHtml`, `signed`, `formatCombatHpDisplay`, `hpHealthColor`, `updateCharacterHpColor`, `fitTextareaInScrollHost`, `bindTextareaScrollHosts`, `downloadJsonBlob`, `playDiceSound`+`audioCtx` — generic, dependency-free helpers.
- **`js/auth.js`**: `canUseDestructiveAdmin`, `requireDmAction` — the DM/seat-role check, called from nearly every subsystem.
- `app.js` now imports both instead of defining them; verbatim code move, no logic changes.
- `Dockerfile` gets `COPY js ./js` (needed starting this phase — Phase 0 didn't create any files under `js/` yet).
- Browser-verified: no console errors, DM chrome/auth gating, HP color, and character rendering all unaffected.
- `app.js` line count: 5,934 → 5,770 (net, after Phase 0's small additions).

### 2026-09-03 / app.js module split — Phase 0 (P3 #15)

- **`app.js` is now an ES module.** `index.html` loads it as `<script type="module" src="app.js">`; the separate `<script src="data.js">` tag is removed since `app.js` imports it directly (`import { INITIAL_CHARACTER_DATA } from './data.js';`). `data.js`'s consts now use `export const`.
- **`window.setSyncStatus = setSyncStatus;`** added explicitly right after its definition — `seat-entry.js` (still a classic script) calls it off `window`, which ES modules don't populate implicitly. `window.bootCampaignApp` needed no change (already assigned via `window.` explicitly).
- **No code moved yet, no behavior change** — browser-verified: no console errors, DM boot/render/sync-status/modal flows all work identically to before.
- Why: `app.js` is 5,900+ lines and flagged by this doc itself (P3 #15) as hard to review/test. This is the foundation phase of a full split into `js/*.js` modules — later phases (utils, auth, state, sync core, then each feature subsystem) will extract one module at a time, each independently verified and committed, tracked against a saved plan rather than done in one pass.
- Scope: `app.js`, `data.js`, `index.html` only. `seat-entry.js` intentionally stays a classic script.

### 2026-09-03 / map-missing overlay: distinct 404 vs unset copy (F6)

- **Overlay title/body now differ by cause:** "No map uploaded" (mapImage unset) vs "Map file not found" (mapImage set but failed to load — 404 or corrupt). DM/player copy variants preserved for each.
- **`showMapMissing(show, message, reason)`** takes an explicit `'unset' | 'error'` reason, stored on `#map-missing-overlay.dataset.reason` so re-renders (role/seat refresh) keep the correct headline.
- **Corrupt-but-200 images** (load fires, `naturalWidth === 0`) now also surface the "Map file not found" state instead of silently rendering blank.
- Why: a DM with a broken map path was seeing the same "no map uploaded" headline as a table that never set one, sending them down the wrong troubleshooting path.
- Scope: `app.js` only; `seat-entry.js` pre-login preview intentionally left as the simpler duplicate (no DM/player branching there yet); no README changes (wording-only, no new operator-facing setup behavior).
- Also added a `LICENSE` (MIT) and a README link to it.

### 2026-08-30 / combat turn + session delete DM-only

- **Combat Turn Tracker:** **Next Turn**, **Reset Tracker**, **Add Combatant**, and **per-row Remove (delete combatant)** are **DM seat only** (hidden for players; handlers also guarded).
- **Reset Tracker:** drops NPC/monster rows, sets round/turn/init, and **re-adds every party character** from sheets (`ensureAllPartyOnTracker`).
- **Add Combatant:** quick-click list of party members **not already** on the tracker; custom NPC form remains. **Initiative optional** (blank OK). **HP optional** → shows **`??`** when unknown.
- **Session Logs:** **Delete Log** is DM-only (hidden + guarded). Edit/write still available as before.
- Players can still view the tracker and edit row HP/init if present; table flow controls are DM.

### 2026-08-30 / campaign CRUD + location note delete DM-only

- **Add Campaign / Delete Campaign** (map header) and **Start campaign** (empty table): **DM seat only** — hidden for players; create/delete/clone handlers guarded with `requireDmAction`.
- **Campaign Settings** create / clone / delete buttons: DM-only visibility.
- **Location pin Description & Notes → Delete**: DM-only (hidden for players; handler guarded). Edit remains available.

### 2026-08-30 / session log: Edit DM-only, Add to Log for party

- **Write New Log** / **Edit Log** / **Delete Log**: **DM only** (hidden + `requireDmAction` on open/save).
- **Add to Log** (players + DM): append signed note to selected session; stored in `log.additions[]` as `{ id, at, by, text }` — Edit Log does **not** wipe additions.
- Detail view shows main DM notes + **Party additions** with name + timestamp.
- Chrome: `updateSessionLogChrome()` from `updateCombatAndSessionChrome()`.

### 2026-08-30 / map upload DM-only + blank map copy

- **POST `/api/maps/upload`:** requires **DM seat** (403 otherwise). Game token alone is not enough.
- **PUT `/api/meta/:id`:** changing `mapImage` requires DM seat.
- **UI:** Browse / change-map hidden for players; blank overlay title **No map uploaded**; players see *Only the DM can upload a campaign map.* Seat-entry empty map copy matches.
- Campaign Settings map path field read-only for non-DM; settings save does not overwrite `mapImage` as player.

### 2026-08-29 / seat takeover revoke + notify (Ethan #3)

- **claimSeat:** on take-over, **revoke** previous session token so the loser cannot keep writing.
- **heartbeat:** if claim is held by another session → **409** `reason: seat_taken` and drop loser session.
- **putCharacter:** refuse stale “own seat” reclaim when claim is another session (`seat_taken`).
- **409 claim:** returns `canSteal: true` + claim label (no sessionId leak); entry UI offers takeover from **server** 409 (not only stale free-list flag).
- **Entry seat list** polls every **5s** while seat select is open.
- **In-app:** snapshot claims + 10s heartbeat surface “seat taken” → return to seat select.

### 2026-08-29 / DM Notes require DM seat (Ethan #2)

- All `/api/dm-notes/*` (status, setup, unlock, save, change-pin) require a valid **DM seat** session (`role === 'dm'`), then the notes PIN as before.
- Player seats: DM Notes nav/panel **hidden**; API returns **403**.
- Unconfigured notes PIN: `POST /api/seats/dm` grants a **bootstrap DM seat** (`needsDmPinSetup`) so only a DM can run setup (no player race on setup).
- Normal games (PIN set at New Game): Enter as DM still needs the DM PIN.

### 2026-08-27 / dual export + player-only notes

- **Export Game (DM):** `/api/export-package` requires **DM seat**; includes PIN material + DM notes. Client button gated with `canUseDestructiveAdmin()`.
- **Export Player Copy / My Character:** `/api/export-player` — requires player character seat; **only that character’s sheet** (incl. private notes/passphrase) + shared map/game data. No other PCs, no DM notes, no PIN hashes.
- **Character passphrase** gates `/api/seats/claim` when set (timing-safe compare). Entry screen shows “Code” badge + passphrase field. Empty passphrase = open seat until one is saved under Player Only Notes.

### 2026-08-26 / Import Game · Delete Game · export reminder

- **Board:** dropdown adds **Import Game** (file picker). Restores `tableAccess` + `dmAccess` PIN hashes from v2 packages; older campaign-only JSON asks for table + DM PIN at import.
- **Export Game** (in-app): `GET /api/export-package` includes campaigns + table/DM PIN material (`schemaHint: beer-club-dnd-game-v2`) and stamps `lastExportedAt`.
- **Delete Game** replaces Reset Board (DM, type `DELETE`) → removes board entry + `games/<id>/`, returns to Game Board.
- Sidebar banner if no export yet or last export older than **1 hour**.

### 2026-08-26 / New Game on empty board

- Empty Game Board dropdown: **Select Game** + **New Game** only (no pre-seeded LMoP stub).
- **New Game** → name + table PIN (confirm) + **DM PIN (confirm)** → `POST /api/board/create-game` writes fresh `access.json` + `dm_notes.json`. DM PIN must differ from table PIN.
- **Enter as DM** requires the DM PIN — no longer allows empty/any PIN when DM notes were unconfigured (`/api/seats/dm` → 428/401).
- Default `board.json` / `defaultBoard()` starts with `games: []`.

### 2026-08-26 / blank playground in Projects

- **Projects tree is the blank build/test target:** live LMoP `data-local` moved out of the repo to OneDrive `Documents/D&D/beer-club-live-backups/` (plus existing export JSONs there). Compose still mounts `./data-local` — it starts empty (`campaignCount: 0`, needs table PIN setup).
- **Removed tracked** `data-local-pre-board-latest/**` party files from the git index; tightened `.gitignore` for `data-local-*`, pre-board dirs, and stray game roots. History on remote may still contain old blobs until a separate history cleanup (not done here).
- **Real-data test pattern:** copy/clone project to a temp folder → run compose → Import export JSON (or restore a full `data-local-*` backup into that temp only). Do not put party data back into Projects if the goal is never shipping table data.

### 2026-08-26 / first-run empty table (P1)

- **Create Campaign:** map panel empty-state card + `createBlankCampaign()` full save; Campaign Settings opens safely with zero campaigns (clone/delete/save disabled until one exists).
- **DM Notes:** `/api/dm-notes/*` client calls now send `sessionHeaders()` (`X-Game-Token`) so status/setup/unlock stop 401ing after table unlock.
- **Placeholder bleed:** map heading defaults to “Campaign Map”; party position shows “—” until a campaign exists (no hardcoded Sword Coast / Phandalin).

### 2026-08-25 / empty-table boot loop (P0)

- **Bug (fresh install only):** after F0c blank template, `loadState()` treated `campaigns: []` as “needs heal,” called `resetToDefaults()` (still empty) + `saveStateToServer()` → trailing `loadState()` → infinite snapshot/state ping-pong (~25 req/s). Boot never finished wiring handlers → dead UI; backup rotation filled with identical empty posts in &lt;1s.
- **Fix:** accept empty campaigns on OK snapshot as valid; only seed blank on true **404**. Lives that already have party data (e.g. LMoP) were unaffected.
- **Follow-ups (2026-08-26):** Create Campaign empty-state path + DM Notes game token (see next History entry).

### 2026-08-23 (cont.) / portable run

- **Run anywhere:** `PORT` from env; listen `0.0.0.0`; `/api/health`; maps under `DATA_DIR/maps` + `/maps/*`; upload API `POST /api/maps/upload`; missing-map overlay + **Browse for map**; Docker Compose data volume + optional `./maps` mount; `.dockerignore`; README Docker section; placeholder SVG.
- **Game Board (F0b/F0c):** landing “Beer Club Game Board” with game dropdown; per-game **table PIN** (`/api/board/*`); campaign data under `DATA_DIR/games/<id>/` (LMoP migrated to `games/lmop`); Reset clears to **blank D&D** (not seed party). Seat select remains after unlock.
- **F4 Safer Reset & Import:** Import preview modal + type `IMPORT`; Reset type `RESET`; Blob export; full `/api/state` replace; Import/Reset DM-seat only (partial F10).
- **DM / Characters UX polish:** Lock/Unlock on Characters panel; Edit Specs gated on lock; status nowrap; vertical abilities; equipment scroll host.
- Documented F0–F4, F0b/c in this file; next focus F6 / F8–F9 / remaining F10 / multi-game factory.
- Removed agent-only local planning scratch from the repository (gitignored going forward); shared status remains in this file only.

### 2026-08-22

- Collaborator access established; clone under development machines as needed.
- Added gitignore entries for local-only notes and local data dirs (`LOCAL_NOTES.md`, `data-local/`, related patterns) so personal/dev artifacts stay off the shared history when those rules are committed.
- Documented self-hosted POC framing and technical backlog in **this file** (`DEVELOPMENT.md`).
- Confirmed map art is **not** shipped in git; hosts supply `mapImage` (e.g. symlink/copy of `phandelver-map-exterior-player.webp` beside the app). HTTP 404 on that path is expected until the host adds the file.
- Local dev pattern validated: branch such as `local/dev`, `DATA_DIR=…/data-local node server.js`, UI on port **8080** (compose maps **8082→8080** on typical Docker hosts).
- **Architecture decision then implemented (middle-path v1):** multi-file characters + entry seat page + claim/holder writes; helper changes → Accept/Deny with diff; DM force apply + Reload prompt; DM prep lock. Files: `lib/store.js`, `seat-entry.js`, rewired `server.js` / `app.js` / `index.html` / `style.css`. Curl-verified claim, offer accept, stale 409, DM force, prep lock 423.

### Earlier (upstream / pre-shared tracker)

From README changelog and code (summary only):

- Correctness: stored skill/save proficiencies; class save table; weapons store ability used.  
- Resources & rests (including Warlock short-rest slots).  
- Coins; PIN DM notes outside shared state.  
- Hardening: path traversal fix, atomic saves, rolling backups (cap 30), refuse empty campaign saves.  
- `repair-state.js` for one-off live save stat repair.

---

## Changelog discipline

When you land a shared change:

1. Short entry under **History** (date + what + why).  
2. Move or update rows in **Current focus** / backlog statuses.  
3. Keep README user-facing install/ops in sync if behavior operators rely on changes.  
4. Do not put secrets, PINs, or live `campaign_state` into this file.

---

## Quick links

| Resource | Location |
|----------|----------|
| User-facing docs | `README.md` |
| Server | `server.js` |
| Split store / seats / locks | `lib/store.js` |
| Entry / claim UI | `seat-entry.js` |
| Client entry point | `app.js` (boot/nav/master renderer only — see "Frontend module map" above) |
| Client subsystems | `js/*.js` |
| Markup / styling | `index.html`, `style.css` |
| Seed data | `data.js` |
| Container | `Dockerfile`, `docker-compose.yml` |
| This status file | `DEVELOPMENT.md` |
