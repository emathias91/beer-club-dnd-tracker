(function initSiteAdmin() {
    const TOKEN_KEY = 'dnd_site_admin_token';

    const loginSection = document.getElementById('site-admin-login');
    const consoleSection = document.getElementById('site-admin-console');
    const phraseInput = document.getElementById('site-admin-phrase');
    const loginStatus = document.getElementById('site-admin-login-status');
    const feedbackList = document.getElementById('feedback-list');
    const gamesList = document.getElementById('games-list');
    const gameDetail = document.getElementById('game-detail');
    const countBadge = document.getElementById('feedback-count-badge');

    function getToken() {
        try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
    }
    function setToken(t) {
        try {
            if (t) sessionStorage.setItem(TOKEN_KEY, t);
            else sessionStorage.removeItem(TOKEN_KEY);
        } catch (e) { /* ignore */ }
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    async function api(path, opts) {
        const headers = Object.assign({ 'Content-Type': 'application/json' }, (opts && opts.headers) || {});
        const token = getToken();
        if (token) headers['X-Site-Admin-Token'] = token;
        const res = await fetch(path, Object.assign({}, opts, { headers }));
        const data = await res.json().catch(() => ({}));
        return { res, data };
    }

    function showConsole(on) {
        loginSection.hidden = !!on;
        consoleSection.hidden = !on;
    }

    function renderFeedback(items) {
        countBadge.textContent = String((items && items.length) || 0);
        if (!items || !items.length) {
            feedbackList.innerHTML = '<p class="entry-hint">No feedback yet.</p>';
            return;
        }
        feedbackList.innerHTML = items.map((it) => `
            <article class="site-admin-item" data-id="${escapeHtml(it.id)}">
                <div class="site-admin-item-meta">
                    <time>${escapeHtml(it.createdAt || '')}</time>
                    ${it.page ? `<span>${escapeHtml(it.page)}</span>` : ''}
                    ${it.gameId ? `<span>game: ${escapeHtml(it.gameId)}</span>` : ''}
                    ${it.contact ? `<span>${escapeHtml(it.contact)}</span>` : ''}
                </div>
                <p class="site-admin-item-body">${escapeHtml(it.message)}</p>
                <button type="button" class="btn-dnd site-admin-clear-one" data-id="${escapeHtml(it.id)}">Clear</button>
            </article>
        `).join('');
    }

    function renderGames(games) {
        if (!games || !games.length) {
            gamesList.innerHTML = '<p class="entry-hint">No games on this install.</p>';
            return;
        }
        gamesList.innerHTML = games.map((g) => `
            <button type="button" class="site-admin-game-row" data-id="${escapeHtml(g.id)}">
                <strong>${escapeHtml(g.name || g.id)}</strong>
                <span>${escapeHtml(g.id)} · ${g.campaignCount || 0} campaign(s) · ${g.characterCount || 0} character(s)</span>
            </button>
        `).join('');
    }

    async function refresh() {
        const fb = await api('/api/site-admin/feedback');
        if (fb.res.status === 401) {
            setToken('');
            showConsole(false);
            return;
        }
        if (fb.res.ok) renderFeedback(fb.data.items || []);

        const gm = await api('/api/site-admin/games');
        if (gm.res.ok) renderGames(gm.data.games || []);
    }

    async function unlock() {
        loginStatus.textContent = '';
        loginStatus.className = 'feedback-status';
        const { res, data } = await api('/api/site-admin/unlock', {
            method: 'POST',
            body: JSON.stringify({ phrase: phraseInput.value })
        });
        // unlock endpoint does not need token — strip header path used empty token
        if (!res.ok) {
            loginStatus.textContent = data.error || 'Unlock failed';
            loginStatus.classList.add('is-error');
            return;
        }
        setToken(data.adminToken);
        phraseInput.value = '';
        showConsole(true);
        await refresh();
    }

    document.getElementById('site-admin-unlock').addEventListener('click', unlock);
    phraseInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') unlock();
    });

    document.getElementById('site-admin-logout').addEventListener('click', async () => {
        await api('/api/site-admin/logout', { method: 'POST', body: '{}' });
        setToken('');
        showConsole(false);
    });

    document.getElementById('site-admin-refresh').addEventListener('click', refresh);

    document.getElementById('site-admin-clear-all').addEventListener('click', async () => {
        if (!confirm('Clear ALL feedback on this install?')) return;
        await api('/api/site-admin/feedback/clear', { method: 'POST', body: JSON.stringify({}) });
        await refresh();
    });

    feedbackList.addEventListener('click', async (e) => {
        const btn = e.target.closest('.site-admin-clear-one');
        if (!btn) return;
        await api('/api/site-admin/feedback/clear', {
            method: 'POST',
            body: JSON.stringify({ id: btn.getAttribute('data-id') })
        });
        await refresh();
    });

    gamesList.addEventListener('click', async (e) => {
        const row = e.target.closest('.site-admin-game-row');
        if (!row) return;
        const id = row.getAttribute('data-id');
        const { res, data } = await api('/api/site-admin/games/' + encodeURIComponent(id));
        if (!res.ok) {
            gameDetail.hidden = false;
            gameDetail.innerHTML = `<p class="feedback-status is-error">${escapeHtml(data.error || 'Failed')}</p>`;
            return;
        }
        const g = data.game || {};
        const camps = (g.campaigns || []).map((c) => {
            const chars = (c.characters || []).map((ch) => {
                const hp = ch.hp ? ` HP ${ch.hp.current ?? '?'}/${ch.hp.max ?? '?'}` : '';
                const lvl = ch.level != null ? ` L${ch.level}` : '';
                return `<li>${escapeHtml(ch.name || ch.id)}${lvl}${hp}</li>`;
            }).join('') || '<li class="entry-hint">No characters</li>';
            return `<div class="site-admin-camp"><h3>${escapeHtml(c.name || c.id)}</h3><ul>${chars}</ul></div>`;
        }).join('') || '<p class="entry-hint">No campaigns</p>';
        gameDetail.hidden = false;
        gameDetail.innerHTML = `
            <h3>${escapeHtml(g.name || g.id)}</h3>
            <p class="entry-hint">${escapeHtml(g.id)} · ${escapeHtml(g.systemLabel || g.system || '')}</p>
            ${camps}
        `;
    });

    if (getToken()) {
        showConsole(true);
        refresh();
    }
})();
