/**
 * Corner feedback bubble — available on every screen of the main app
 * and on the hidden site-admin page. No build step; plain IIFE.
 */
(function initFeedbackWidget() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('feedback-bubble-root')) return;

    const MAX_LEN = 800;

    function currentGameId() {
        try {
            const raw = localStorage.getItem('dnd_game_access');
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return parsed && parsed.gameId ? String(parsed.gameId) : null;
        } catch (e) {
            return null;
        }
    }

    const root = document.createElement('div');
    root.id = 'feedback-bubble-root';
    root.innerHTML = `
        <button type="button" id="feedback-fab" class="feedback-fab" aria-label="Send feedback" title="Send feedback">
            <i class="fa-solid fa-comment-dots" aria-hidden="true"></i>
        </button>
        <div id="feedback-panel" class="feedback-panel" hidden>
            <div class="feedback-panel-head">
                <strong>Feedback</strong>
                <button type="button" id="feedback-close" class="feedback-close" aria-label="Close">&times;</button>
            </div>
            <p class="feedback-hint">Short note for the host — bugs, confusing bits, ideas. Keep it under ${MAX_LEN} characters.</p>
            <label class="feedback-label" for="feedback-message">Message
                <textarea id="feedback-message" maxlength="${MAX_LEN}" rows="5" placeholder="What felt off or what you wanted…"></textarea>
            </label>
            <div class="feedback-count"><span id="feedback-count">0</span> / ${MAX_LEN}</div>
            <label class="feedback-label" for="feedback-contact">Name or contact (optional)
                <input type="text" id="feedback-contact" maxlength="80" autocomplete="nickname" placeholder="Optional">
            </label>
            <p id="feedback-status" class="feedback-status" role="status"></p>
            <button type="button" class="btn-dnd btn-dnd-primary" id="feedback-send" style="width:100%;">
                Send feedback
            </button>
        </div>
    `;
    document.body.appendChild(root);

    const fab = document.getElementById('feedback-fab');
    const panel = document.getElementById('feedback-panel');
    const closeBtn = document.getElementById('feedback-close');
    const message = document.getElementById('feedback-message');
    const contact = document.getElementById('feedback-contact');
    const sendBtn = document.getElementById('feedback-send');
    const status = document.getElementById('feedback-status');
    const count = document.getElementById('feedback-count');

    function setOpen(open) {
        if (open) {
            panel.hidden = false;
            fab.setAttribute('aria-expanded', 'true');
            message.focus();
        } else {
            panel.hidden = true;
            fab.setAttribute('aria-expanded', 'false');
            status.textContent = '';
            status.className = 'feedback-status';
        }
    }

    fab.addEventListener('click', () => setOpen(panel.hidden));
    closeBtn.addEventListener('click', () => setOpen(false));

    message.addEventListener('input', () => {
        count.textContent = String(message.value.length);
    });

    sendBtn.addEventListener('click', async () => {
        status.textContent = '';
        status.className = 'feedback-status';
        const text = message.value;
        if (!text || text.trim().length < 3) {
            status.textContent = 'Please write a short note first.';
            status.classList.add('is-error');
            return;
        }
        sendBtn.disabled = true;
        try {
            const res = await fetch('/api/feedback', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message: text,
                    contact: contact.value,
                    page: location.pathname + location.hash,
                    gameId: currentGameId()
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                status.textContent = data.error || 'Could not send feedback.';
                status.classList.add('is-error');
                return;
            }
            message.value = '';
            contact.value = '';
            count.textContent = '0';
            status.textContent = 'Thanks — feedback sent.';
            status.classList.add('is-ok');
            setTimeout(() => setOpen(false), 1200);
        } catch (e) {
            status.textContent = 'Network error — try again.';
            status.classList.add('is-error');
        } finally {
            sendBtn.disabled = false;
        }
    });
})();
