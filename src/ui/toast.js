/**
 * @fileoverview Non-blocking status & error toast notifications.
 * Strictly renders messages via textContent (never innerHTML).
 */

import { el } from './dom.js';

export class ToastManager {
  /**
   * @param {HTMLElement} [mountParent]
   */
  constructor(mountParent = document.body) {
    /** @type {HTMLElement} */
    this.region = el('div', {
      className: 'clipply-toast-region',
      role: 'status',
      'aria-live': 'polite',
    });
    mountParent.appendChild(this.region);
  }

  /**
   * Display a temporary toast message.
   * @param {string} message
   * @param {{ tone?: 'info' | 'warning' | 'error', durationMs?: number }} [options]
   */
  show(message, options = {}) {
    const { tone = 'info', durationMs = 4200 } = options;

    const closeBtn = el(
      'button',
      {
        type: 'button',
        'aria-label': 'Dismiss notification',
        style: {
          background: 'transparent',
          border: 'none',
          color: 'var(--color-on-dark-mute)',
          cursor: 'pointer',
          padding: '0 2px',
          fontSize: '16px',
          lineHeight: '1',
        },
      },
      '×'
    );

    const toastEl = el(
      'div',
      {
        className: 'clipply-toast',
        dataset: { tone },
      },
      el('span', { textContent: message }),
      closeBtn
    );

    const dismiss = () => {
      if (toastEl.parentNode) {
        toastEl.parentNode.removeChild(toastEl);
      }
    };

    closeBtn.addEventListener('click', dismiss);
    this.region.appendChild(toastEl);

    if (durationMs > 0) {
      window.setTimeout(dismiss, durationMs);
    }
  }

  /**
   * Remove toast region from DOM.
   */
  destroy() {
    if (this.region.parentNode) {
      this.region.parentNode.removeChild(this.region);
    }
  }
}
