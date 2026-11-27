/**
 * @fileoverview Desktop-Only Gate & Narrow Desktop Window Notice components.
 * Rendered over the dot-grid canvas-soft backdrop with zero innerHTML and zero
 * heavy studio dependencies when mobile/unsupported.
 */

import { MIN_DESKTOP_STUDIO_WIDTH } from '../core/environment-guard.js';
import { createSvgIcon, el } from './dom.js';

/**
 * Copy text to clipboard via Clipboard API with safe hidden-textarea fallback.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyTextSafely(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}

/**
 * Build the Clipply brand mark + badge header shared by gate cards.
 * @param {string} badgeText
 * @returns {HTMLElement}
 */
function buildGateHeader(badgeText) {
  const logoMark = el(
    'div',
    {
      className: 'clipply-brand-mark',
      style: { width: '32px', height: '32px', borderRadius: '9px' },
    },
    createSvgIcon('0 0 24 24', 18, [
      'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6z',
      'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    ])
  );

  const badge = el('span', {
    textContent: badgeText,
    style: {
      fontSize: '12px',
      fontWeight: '600',
      lineHeight: '1',
      padding: '6px 11px',
      borderRadius: 'var(--radius-full)',
      backgroundColor: 'rgba(201, 180, 250, 0.25)',
      color: 'var(--color-primary)',
      whiteSpace: 'nowrap',
    },
  });

  return el(
    'div',
    { className: 'flex items-center justify-between gap-3 w-full' },
    el(
      'div',
      { className: 'flex items-center gap-2.5' },
      logoMark,
      el('span', {
        textContent: 'Clipply',
        style: {
          fontSize: '16px',
          fontWeight: '600',
          letterSpacing: '-0.02em',
          color: 'var(--color-ink)',
        },
      })
    ),
    badge
  );
}

/**
 * Render the standalone Desktop-Only capability gate screen for mobile / unsupported browsers.
 * @returns {HTMLElement}
 */
export function createDesktopOnlyScreen() {
  const copyIcon = createSvgIcon('0 0 24 24', 15, [
    'M9 9h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2z',
    'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  ]);
  const checkIcon = createSvgIcon('0 0 24 24', 15, ['M20 6L9 17l-5-5']);

  const copyBtnLabel = el('span', { textContent: 'Copy Link for Desktop' });
  const copyBtnIconSlot = el('span', { className: 'inline-flex items-center' }, copyIcon);
  const copyFeedback = el('p', {
    role: 'status',
    textContent: '',
    style: {
      margin: '0',
      display: 'none',
      fontSize: '12px',
      color: 'var(--color-ink-mute)',
      textAlign: 'center',
    },
  });

  /** @type {number | null} */
  let resetTimerId = null;

  const copyBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn-primary-dark w-full',
      style: { padding: '12px 18px', fontSize: '14px' },
      onClick: async () => {
        const ok = await copyTextSafely(window.location.href);
        if (resetTimerId !== null) {
          window.clearTimeout(resetTimerId);
          resetTimerId = null;
        }
        copyFeedback.style.display = 'block';
        if (ok) {
          copyBtnLabel.textContent = 'Link Copied';
          copyBtnIconSlot.replaceChildren(checkIcon.cloneNode(true));
          copyFeedback.textContent = 'Open this link in desktop Chrome, Edge, Firefox, or Safari.';
          resetTimerId = window.setTimeout(() => {
            copyBtnLabel.textContent = 'Copy Link for Desktop';
            copyBtnIconSlot.replaceChildren(copyIcon.cloneNode(true));
            resetTimerId = null;
          }, 2000);
        } else {
          copyFeedback.textContent = `Copy manually from your address bar: ${window.location.href}`;
        }
      },
    },
    copyBtnIconSlot,
    copyBtnLabel
  );

  const lockIcon = createSvgIcon('0 0 24 24', 14, [
    'M7 11V7a5 5 0 0 1 10 0v4',
    'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z',
  ]);
  const shieldIcon = createSvgIcon('0 0 24 24', 14, [
    'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
    'M9 12l2 2 4-4',
  ]);
  const infinityCheckIcon = createSvgIcon('0 0 24 24', 14, [
    'M12 2l2.3 4.8L19.5 8l-3.7 3.7.8 5.3-4.6-2.5L7.4 17l.8-5.3L4.5 8l5.2-1.2L12 2z',
  ]);

  /**
   * Build a compact trust pillar column inside the privacy summary strip.
   * @param {SVGSVGElement} icon
   * @param {string} headline
   * @param {string} subtitle
   * @param {boolean} withDivider
   * @returns {HTMLElement}
   */
  const buildTrustPillar = (icon, headline, subtitle, withDivider) =>
    el(
      'div',
      {
        className: 'flex flex-col items-center text-center gap-1.5',
        style: {
          padding: '12px 8px',
          borderRight: withDivider ? '1px solid var(--color-hairline)' : 'none',
        },
      },
      el(
        'span',
        {
          className: 'inline-flex items-center justify-center',
          style: {
            width: '28px',
            height: '28px',
            borderRadius: 'var(--radius-full)',
            backgroundColor: 'rgba(201, 180, 250, 0.25)',
            color: 'var(--color-primary)',
          },
        },
        icon
      ),
      el(
        'div',
        { className: 'flex flex-col', style: { lineHeight: '1.25' } },
        el('span', {
          textContent: headline,
          style: {
            fontSize: '12px',
            fontWeight: '600',
            color: 'var(--color-ink)',
            letterSpacing: '-0.01em',
          },
        }),
        el('span', {
          textContent: subtitle,
          style: {
            fontSize: '11px',
            fontWeight: '500',
            color: 'var(--color-ink-mute)',
          },
        })
      )
    );

  const trustStrip = el(
    'div',
    {
      'aria-label': 'Privacy and availability guarantees',
      style: {
        display: 'grid',
        gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
        width: '100%',
        backgroundColor: 'var(--color-canvas-soft)',
        border: '1px solid var(--color-hairline)',
        borderRadius: 'var(--radius-lg)',
        overflow: 'hidden',
      },
    },
    buildTrustPillar(lockIcon, '100%', 'Client-Side', true),
    buildTrustPillar(shieldIcon, 'Zero', 'Uploads', true),
    buildTrustPillar(infinityCheckIcon, 'Free', 'Forever', false)
  );

  const card = el(
    'section',
    {
      className: 'clipply-gate-card',
      'aria-labelledby': 'clipply-gate-title',
    },
    buildGateHeader('Desktop Required'),
    el(
      'div',
      { className: 'flex flex-col gap-3' },
      el('h1', {
        id: 'clipply-gate-title',
        textContent: 'Clipply Is Built for Desktop Browsers',
        style: {
          margin: '0',
          fontSize: '24px',
          lineHeight: '1.18',
          letterSpacing: '-0.025em',
          fontWeight: '600',
          color: 'var(--color-ink)',
        },
      }),
      el('p', {
        textContent:
          'Mobile browsers restrict the Screen Capture API (getDisplayMedia) and local video encoding needed to record and frame demos privately in-browser. Open Clipply on a desktop browser (Chrome, Edge, Firefox, or macOS Safari) to record.',
        style: {
          margin: '0',
          fontSize: '14px',
          lineHeight: '1.6',
          color: 'var(--color-ink-mute)',
        },
      })
    ),
    el('div', { className: 'flex flex-col gap-2 w-full' }, copyBtn, copyFeedback),
    trustStrip
  );

  return el('main', { className: 'clipply-gate-backdrop' }, card);
}

/**
 * Create a lightweight responsive prompt for narrow desktop windows (< 900px)
 * that resumes the full studio automatically once widened.
 * @returns {{
 *   element: HTMLElement,
 *   updateWidth: (widthPx: number) => void,
 *   setVisible: (visible: boolean) => void
 * }}
 */
export function createNarrowDesktopPrompt() {
  const widthPill = el('span', {
    className: 'clipply-value-pill',
    textContent: `${typeof window !== 'undefined' ? window.innerWidth : 800}px / ${MIN_DESKTOP_STUDIO_WIDTH}px`,
  });

  const resizeIcon = createSvgIcon('0 0 24 24', 18, [
    'M15 3h6v6',
    'M9 21H3v-6',
    'M21 3l-7 7',
    'M3 21l7-7',
  ]);

  const card = el(
    'section',
    {
      className: 'clipply-gate-card',
      'aria-label': 'Widen desktop window notice',
    },
    buildGateHeader('Widen Window'),
    el(
      'div',
      { className: 'flex flex-col gap-2.5' },
      el('h2', {
        textContent: 'Widen Your Browser Window to Edit and Record',
        style: {
          margin: '0',
          fontSize: '20px',
          lineHeight: '1.22',
          letterSpacing: '-0.02em',
          fontWeight: '600',
          color: 'var(--color-ink)',
        },
      }),
      el('p', {
        textContent:
          'Clipply needs at least 900px of viewport width for the live framing canvas and inspector studio. Expand this window to continue automatically.',
        style: {
          margin: '0',
          fontSize: '14px',
          lineHeight: '1.55',
          color: 'var(--color-ink-mute)',
        },
      })
    ),
    el(
      'div',
      {
        className: 'flex items-center justify-between gap-3 w-full p-3',
        style: {
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      el(
        'div',
        { className: 'flex items-center gap-2', style: { color: 'var(--color-primary)' } },
        resizeIcon,
        el('span', {
          textContent: 'Current viewport width',
          style: { fontSize: '12px', fontWeight: '500', color: 'var(--color-ink)' },
        })
      ),
      widthPill
    )
  );

  const root = el(
    'div',
    {
      className: 'clipply-gate-backdrop',
      style: {
        display: 'none',
        position: 'fixed',
        inset: '0',
        zIndex: '45',
      },
    },
    card
  );

  return {
    element: root,
    updateWidth(widthPx) {
      widthPill.textContent = `${Math.round(widthPx)}px / ${MIN_DESKTOP_STUDIO_WIDTH}px`;
    },
    setVisible(visible) {
      root.style.display = visible ? 'flex' : 'none';
    },
  };
}
