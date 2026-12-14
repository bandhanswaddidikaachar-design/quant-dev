/* QuantGit progressive UX helpers (strict external JS, zero inline scripts). */
(() => {
  'use strict';

  function isEditableTarget(el) {
    if (!el || !(el instanceof Element)) return false;
    const tag = el.tagName;
    return (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      el.isContentEditable ||
      Boolean(el.closest('[contenteditable="true"]'))
    );
  }

  // Global `/` shortcut focuses navbar search input or navigates cleanly to Explore Repositories.
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (isEditableTarget(document.activeElement)) return;
      const searchInput = document.querySelector(
        '#navbar input[type="search"], #navbar input[name="q"], form[action*="/explore"] input[name="q"]',
      );
      if (searchInput instanceof HTMLElement) {
        e.preventDefault();
        searchInput.focus();
        if (searchInput instanceof HTMLInputElement) searchInput.select();
      } else {
        e.preventDefault();
        window.location.assign('/explore/repos');
      }
      return;
    }

    if (e.key === 'Escape') {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('#navbar')) {
        active.blur();
      }
    }
  });

  // Bind Copy buttons on QuantCode quickstart blocks.
  function bindCopyButtons() {
    const buttons = document.querySelectorAll('.qg-code-copy');
    for (const btn of buttons) {
      if (!(btn instanceof HTMLButtonElement)) continue;
      btn.addEventListener('click', async () => {
        const container = btn.closest('.qg-code-terminal');
        const codeEl = container && container.querySelector('.qg-code-snippet code');
        const text = codeEl ? codeEl.textContent || '' : '';
        if (!text.trim()) return;

        let copied = false;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text.trim());
            copied = true;
          }
        } catch {
          copied = false;
        }

        if (!copied) {
          const ta = document.createElement('textarea');
          ta.value = text.trim();
          ta.setAttribute('readonly', '');
          ta.className = 'qg-sr-only';
          document.body.appendChild(ta);
          ta.select();
          try {
            copied = document.execCommand('copy');
          } catch {
            copied = false;
          }
          ta.remove();
        }

        const label = btn.querySelector('.qg-code-copy-label');
        const orig = label ? label.textContent : btn.textContent;
        if (label) label.textContent = copied ? 'Copied' : 'Copy failed';
        else btn.textContent = copied ? 'Copied' : 'Copy failed';
        btn.setAttribute('data-copied', copied ? 'true' : 'false');
        window.setTimeout(() => {
          if (label) label.textContent = orig;
          else btn.textContent = orig;
          btn.removeAttribute('data-copied');
        }, 1600);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindCopyButtons);
  } else {
    bindCopyButtons();
  }
})();
