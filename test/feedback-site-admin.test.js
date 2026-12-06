const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const feedback = require('../lib/feedback');
const siteConfig = require('../lib/site-config');
const siteAdmin = require('../lib/site-admin');
const board = require('../lib/board');

let tmp;
let prevDataDir;

before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dnd-feedback-'));
    prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmp;
    fs.writeFileSync(path.join(tmp, 'site-config.json'), JSON.stringify({
        adminPath: 'test-ops',
        adminPhrase: 'secret-phrase-ok',
        feedback: { maxLength: 200, maxPerHourPerIp: 20, maxStored: 50 }
    }), 'utf8');
    siteConfig.reloadConfig();
    board.ensureReady();
});

after(() => {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    siteConfig.reloadConfig();
    fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
    feedback.clearFeedback({});
    feedback._resetRateLimitsForTests();
});

test('sanitize strips SQL-ish and collapses whitespace', () => {
    const raw = '  Hello   world\n\n\nDROP TABLE users; select * from secrets  <script>alert(1)</script>  ';
    const cleaned = feedback.sanitizeFeedbackText(raw, 800);
    assert.match(cleaned, /Hello world/i);
    assert.doesNotMatch(cleaned, /DROP\s+TABLE/i);
    assert.doesNotMatch(cleaned, /select\s+\*/i);
    assert.doesNotMatch(cleaned, /<script/i);
    assert.ok(!cleaned.includes('  '));
});

test('submit + list + clear feedback', () => {
    const a = feedback.submitFeedback({
        message: 'Map zoom feels jumpy on mobile',
        contact: 'Tester',
        page: '/',
        gameId: 'demo',
        ip: '127.0.0.1',
        userAgent: 'test'
    });
    assert.equal(a.status, 200);
    const listed = feedback.listFeedback();
    assert.equal(listed.count, 1);
    assert.equal(listed.items[0].message.includes('jumpy'), true);
    assert.equal(listed.items[0].contact, 'Tester');

    const clearedOne = feedback.clearFeedback({ id: listed.items[0].id });
    assert.equal(clearedOne.status, 200);
    assert.equal(feedback.listFeedback().count, 0);
});

test('rejects empty after sanitize', () => {
    const r = feedback.submitFeedback({
        message: '   ;;;   ',
        ip: '10.0.0.2'
    });
    assert.equal(r.status, 400);
});

test('admin unlock + game list', () => {
    const bad = siteAdmin.unlock('wrong', '1.1.1.1');
    assert.equal(bad.status, 401);

    const ok = siteAdmin.unlock('secret-phrase-ok', '1.1.1.1');
    assert.equal(ok.status, 200);
    assert.ok(ok.adminToken);
    assert.ok(siteAdmin.resolveToken(ok.adminToken));

    const games = siteAdmin.listGamesAdmin();
    assert.ok(Array.isArray(games.games));
});

test('admin path from config', () => {
    const cfg = siteConfig.getConfig();
    assert.equal(cfg.adminPath, 'test-ops');
    assert.equal(siteConfig.isAdminHtmlPath('/test-ops'), true);
    assert.equal(siteConfig.isAdminHtmlPath('/site-ops'), false);
});
