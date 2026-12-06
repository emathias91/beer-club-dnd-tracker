// Privacy + equipment-transfer coverage for the five hardening fixes (2026-12-03).
const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const store = require('../lib/store');
const { makeTempDataRoot, cleanup, seedCampaign } = require('./helpers');

describe('snapshot claim privacy', () => {
    let dir;
    beforeEach(() => { dir = makeTempDataRoot(); seedCampaign(dir); });
    afterEach(() => cleanup(dir));

    test('buildSnapshot never includes claim.sessionId; sets isMine for the viewer', () => {
        store.runWithDataRoot(dir, () => {
            const player = store.claimSeat({ campaignId: 'c1', characterId: 'char1', label: 'Alice' });
            const other = store.claimSeat({ campaignId: 'c1', characterId: 'char2', label: 'Bob' });

            const snap = store.buildSnapshot(null, { sessionToken: player.sessionToken });
            assert.ok(snap.claims.char1);
            assert.equal(snap.claims.char1.label, 'Alice');
            assert.equal(snap.claims.char1.isMine, true);
            assert.equal(Object.prototype.hasOwnProperty.call(snap.claims.char1, 'sessionId'), false);

            // Bob's claim is visible as busy, but not as mine, and still no token.
            assert.ok(snap.claims.char2);
            assert.equal(snap.claims.char2.isMine, false);
            assert.equal(Object.prototype.hasOwnProperty.call(snap.claims.char2, 'sessionId'), false);

            // Other player's private fields stay stripped.
            assert.equal(
                Object.prototype.hasOwnProperty.call(snap.campaigns[0].characters.char2, 'playerPassphrase'),
                false
            );

            void other;
        });
    });
});

describe('writeSplitFromState private-field preserve', () => {
    let dir;
    beforeEach(() => { dir = makeTempDataRoot(); seedCampaign(dir); });
    afterEach(() => cleanup(dir));

    test('omitted playerNotes/passphrase on full-state write do not wipe disk values', () => {
        store.runWithDataRoot(dir, () => {
            const before = store.readDoc(store.characterPath('c1', 'char2'));
            const dm = store.claimDmSeat({ label: 'DM' });
            const put = store.putCharacter('c1', 'char2', {
                baseRevision: before.revision,
                data: {
                    ...before.data,
                    playerNotes: 'secret diary',
                    playerPassphrase: 'hunter2'
                },
                sessionToken: dm.sessionToken
            });
            assert.equal(put.status, 200);

            // Simulate a player full-state POST whose snapshot omitted private fields
            const snap = store.buildSnapshot(null, {
                sessionToken: store.claimSeat({
                    campaignId: 'c1',
                    characterId: 'char1',
                    label: 'Alice',
                    steal: true
                }).sessionToken
            });
            const char2 = snap.campaigns[0].characters.char2;
            assert.equal(Object.prototype.hasOwnProperty.call(char2, 'playerNotes'), false);

            store.writeSplitFromState({
                campaigns: snap.campaigns,
                activeCampaignId: snap.activeCampaignId,
                combatants: snap.combatants || [],
                activeCombatantIndex: 0,
                combatRound: 1,
                rollHistory: []
            }, { label: 'Alice', role: 'player' });

            const after = store.readDoc(store.characterPath('c1', 'char2'));
            assert.equal(after.data.playerNotes, 'secret diary');
            assert.equal(after.data.playerPassphrase, 'hunter2');
        });
    });
});

describe('transferEquipment', () => {
    let dir;
    beforeEach(() => { dir = makeTempDataRoot(); seedCampaign(dir); });
    afterEach(() => cleanup(dir));

    test('holder can move an item without touching the target private notes', () => {
        store.runWithDataRoot(dir, () => {
            const dm = store.claimDmSeat({ label: 'DM' });
            let fromDoc = store.readDoc(store.characterPath('c1', 'char1'));
            let toDoc = store.readDoc(store.characterPath('c1', 'char2'));

            store.putCharacter('c1', 'char1', {
                baseRevision: fromDoc.revision,
                data: { ...fromDoc.data, equipment: '2x Potion of Healing\n1x Rope' },
                sessionToken: dm.sessionToken
            });
            store.putCharacter('c1', 'char2', {
                baseRevision: toDoc.revision,
                data: {
                    ...toDoc.data,
                    equipment: '1x Torch',
                    playerNotes: 'keep me',
                    playerPassphrase: 'sekrit'
                },
                sessionToken: dm.sessionToken
            });

            const player = store.claimSeat({ campaignId: 'c1', characterId: 'char1', label: 'Alice' });
            fromDoc = store.readDoc(store.characterPath('c1', 'char1'));
            toDoc = store.readDoc(store.characterPath('c1', 'char2'));

            const result = store.transferEquipment('c1', {
                fromCharId: 'char1',
                toCharId: 'char2',
                itemKey: 'potion of healing',
                quantity: 1,
                fromBaseRevision: fromDoc.revision,
                toBaseRevision: toDoc.revision,
                sessionToken: player.sessionToken
            });
            assert.equal(result.status, 200);
            assert.equal(result.quantity, 1);

            const fromAfter = store.readDoc(store.characterPath('c1', 'char1'));
            const toAfter = store.readDoc(store.characterPath('c1', 'char2'));
            // qty 1 serializes without a "1x" prefix; one potion should remain on source
            assert.match(fromAfter.data.equipment, /^Potion of Healing$/m);
            assert.doesNotMatch(fromAfter.data.equipment, /2x Potion of Healing/i);
            assert.match(toAfter.data.equipment, /Potion of Healing/i);
            assert.equal(toAfter.data.playerNotes, 'keep me');
            assert.equal(toAfter.data.playerPassphrase, 'sekrit');
        });
    });

    test('non-holder cannot transfer from a claimed seat', () => {
        store.runWithDataRoot(dir, () => {
            const dm = store.claimDmSeat({ label: 'DM' });
            let fromDoc = store.readDoc(store.characterPath('c1', 'char1'));
            store.putCharacter('c1', 'char1', {
                baseRevision: fromDoc.revision,
                data: { ...fromDoc.data, equipment: '1x Axe' },
                sessionToken: dm.sessionToken
            });
            store.claimSeat({ campaignId: 'c1', characterId: 'char1', label: 'Alice' });
            const bob = store.claimSeat({ campaignId: 'c1', characterId: 'char2', label: 'Bob' });
            fromDoc = store.readDoc(store.characterPath('c1', 'char1'));
            const toDoc = store.readDoc(store.characterPath('c1', 'char2'));

            const result = store.transferEquipment('c1', {
                fromCharId: 'char1',
                toCharId: 'char2',
                itemKey: 'axe',
                quantity: 1,
                fromBaseRevision: fromDoc.revision,
                toBaseRevision: toDoc.revision,
                sessionToken: bob.sessionToken
            });
            assert.equal(result.status, 403);
        });
    });
});
