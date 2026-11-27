/**
 * @fileoverview Tactile tabbed studio inspector sidebar (Backdrop | Frame | Devices).
 * Uses custom segmented tabs, visual mini-preview tiles, filled progress sliders,
 * 36x20 toggle switches, and zero innerHTML.
 */

import { validateAndDecodeBackgroundImage } from '../compositor/layers/background-layer.js';
import { validateAndDecodeWatermarkImage } from '../compositor/layers/watermark-layer.js';
import {
  deleteBrandProfile,
  importProfilesFromJson,
  loadProfiles,
  saveBrandProfile,
  serializeProfilesForExport,
} from '../state/profile-manager.js';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  ALLOWED_WATERMARK_MIME_TYPES,
  CORNER_OPTIONS,
  GRADIENT_PRESETS,
  MOCKUP_STYLES,
  SOLID_COLORS,
} from '../state/presets.js';
import { APP_STATES } from '../state/store.js';
import { createSvgIcon, el } from './dom.js';

/**
 * Update custom slider filled-track CSS variable (`--range-progress`).
 * @param {HTMLInputElement} input
 * @param {number} val
 */
function syncSliderProgress(input, val) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--range-progress', `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`);
}

export class ControlsSidebar {
  /**
   * @param {Object} params
   * @param {import('../state/store.js').Store} params.store
   * @param {import('./toast.js').ToastManager} params.toast
   * @param {import('../core/audio-mixer.js').AudioMixer} [params.audioMixer]
   */
  constructor({ store, toast, audioMixer }) {
    this.store = store;
    this.toast = toast;
    this.audioMixer = audioMixer;

    /** @type {'backdrop' | 'frame' | 'devices'} */
    this.activeTab = 'backdrop';

    /** @type {Map<string, HTMLButtonElement>} */
    this.tabButtons = new Map();
    /** @type {Map<string, HTMLElement>} */
    this.tabPanels = new Map();

    /** @type {Map<string, HTMLButtonElement>} */
    this.bgModeTabs = new Map();
    /** @type {Map<string, HTMLButtonElement>} */
    this.gradientSwatches = new Map();
    /** @type {Map<string, HTMLButtonElement>} */
    this.solidSwatches = new Map();
    /** @type {Map<string, HTMLButtonElement>} */
    this.styleCards = new Map();
    /** @type {number} */
    this.imageUploadToken = 0;
    /** @type {number} */
    this.watermarkUploadToken = 0;
    /** @type {number | null} */
    this.micMeterRafId = null;
    /** @type {import('../state/profile-manager.js').BrandProfile[]} */
    this.profiles = loadProfiles();
    /** @type {Set<string>} */
    this.pendingProfileUrls = new Set();

    this.root = this.#buildDom();
    this.#syncTabVisibility();
    this.#syncUi(this.store.getState());
    this.unsubscribe = this.store.subscribe((nextState) => this.#syncUi(nextState));
  }

  /**
   * Return the sidebar root element.
   * @returns {HTMLElement}
   */
  getElement() {
    return this.root;
  }

  /**
   * Build a custom-styled slider row with tabular-nums value pill.
   * @param {string} label
   * @param {{ min: number, max: number, step: number, onInput: (val: number) => void }} config
   */
  #createSliderRow(label, config) {
    const valueLabel = el('span', { className: 'clipply-value-pill' });

    const input = el('input', {
      type: 'range',
      className: 'clipply-range',
      min: String(config.min),
      max: String(config.max),
      step: String(config.step),
      onInput: (e) => {
        const target = /** @type {HTMLInputElement} */ (e.target);
        const val = Number(target.value);
        syncSliderProgress(target, val);
        config.onInput(val);
      },
    });

    const row = el(
      'div',
      { className: 'flex flex-col gap-2' },
      el(
        'div',
        { className: 'flex items-center justify-between gap-2' },
        el('span', { className: 'clipply-field-label', textContent: label }),
        valueLabel
      ),
      input
    );

    return { row, input, valueLabel };
  }

  /**
   * Build an accessible 36x20 custom toggle switch row (zero native checkbox look).
   * @param {string} label
   * @param {(checked: boolean) => void} onChange
   * @param {string} [hint]
   */
  #createToggleSwitchRow(label, onChange, hint = '') {
    const checkbox = el('input', {
      type: 'checkbox',
      className: 'clipply-switch-input',
      onChange: (e) => onChange(/** @type {HTMLInputElement} */ (e.target).checked),
    });

    const switchTrack = el(
      'span',
      { className: 'clipply-switch', 'aria-hidden': 'true' },
      checkbox,
      el(
        'span',
        { className: 'clipply-switch-track' },
        el('span', { className: 'clipply-switch-knob' })
      )
    );

    const textCol = hint
      ? el(
          'div',
          { className: 'flex flex-col gap-0.5' },
          el('span', { className: 'clipply-field-label', textContent: label }),
          el('span', {
            textContent: hint,
            style: { fontSize: '11px', color: 'var(--color-ink-mute)' },
          })
        )
      : el('span', { className: 'clipply-field-label', textContent: label });

    const row = el('label', { className: 'clipply-switch-row' }, textCol, switchTrack);

    return { row, checkbox };
  }

  /**
   * Build miniature CSS window art for a Mockup Style tile.
   * @param {'macos-dark' | 'macos-light' | 'minimal-glass' | 'borderless' | 'phone-minimal'} styleId
   * @returns {HTMLElement}
   */
  #createMiniMockupArt(styleId) {
    const hasChrome = styleId === 'macos-dark' || styleId === 'macos-light';
    const isPhone = styleId === 'phone-minimal';
    const chromeBar = hasChrome
      ? el(
          'div',
          { className: 'clipply-tile-chrome' },
          el('span', { className: 'clipply-tile-dot', style: { backgroundColor: '#ff5f57' } }),
          el('span', { className: 'clipply-tile-dot', style: { backgroundColor: '#febc2e' } }),
          el('span', { className: 'clipply-tile-dot', style: { backgroundColor: '#28c840' } })
        )
      : isPhone
        ? el('div', {
            style: {
              width: '10px',
              height: '2.5px',
              borderRadius: '999px',
              backgroundColor: '#0e0c1f',
              margin: '3px auto 0',
            },
          })
        : null;

    const homeBar = isPhone
      ? el('div', {
          style: {
            width: '10px',
            height: '2px',
            borderRadius: '999px',
            backgroundColor: 'rgba(27, 25, 56, 0.35)',
            margin: 'auto auto 2.5px',
          },
        })
      : null;

    const bodyPreview = el(
      'div',
      {
        style: {
          flex: '1',
          padding: '4px 6px',
          display: 'flex',
          flexDirection: 'column',
          gap: '3px',
          justifyContent: 'center',
        },
      },
      el('div', {
        style: {
          width: '62%',
          height: '3px',
          borderRadius: '2px',
          backgroundColor: 'rgba(27, 25, 56, 0.22)',
        },
      }),
      el('div', {
        style: {
          width: '86%',
          height: '3px',
          borderRadius: '2px',
          backgroundColor: 'rgba(27, 25, 56, 0.1)',
        },
      })
    );

    return el(
      'div',
      { className: 'clipply-tile-artboard' },
      el(
        'div',
        { className: 'clipply-tile-window', dataset: { style: styleId } },
        chromeBar,
        bodyPreview,
        homeBar
      )
    );
  }

  /**
   * Build the full tabbed inspector sidebar DOM cleanly without innerHTML.
   * @returns {HTMLElement}
   */
  #buildDom() {
    // Segmented Tab Header (Backdrop | Frame | Devices)
    const tabTrack = el('div', {
      className: 'clipply-tab-track',
      role: 'tablist',
      'aria-label': 'Inspector sections',
    });

    for (const tabDef of [
      { id: 'backdrop', label: 'Backdrop' },
      { id: 'frame', label: 'Frame' },
      { id: 'devices', label: 'Devices' },
    ]) {
      const btn = el('button', {
        type: 'button',
        role: 'tab',
        className: 'clipply-tab-btn',
        textContent: tabDef.label,
        onClick: () => {
          this.activeTab = /** @type {'backdrop' | 'frame' | 'devices'} */ (tabDef.id);
          this.#syncTabVisibility();
        },
      });
      this.tabButtons.set(tabDef.id, btn);
      tabTrack.appendChild(btn);
    }

    const sidebarHeader = el('div', { className: 'clipply-sidebar-header' }, tabTrack);

    // -----------------------------------------------------------------------
    // Tab 1: Backdrop Panel
    // -----------------------------------------------------------------------
    const bgModeRow = el('div', {
      className: 'clipply-segmented',
      style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
    });
    for (const mode of [
      { id: 'gradient', label: 'Gradient' },
      { id: 'solid', label: 'Solid' },
      { id: 'image', label: 'Image' },
    ]) {
      const btn = el('button', {
        type: 'button',
        className: 'clipply-seg-btn',
        textContent: mode.label,
        onClick: () => {
          if (mode.id === 'image' && !this.store.getState().customImageBitmap) {
            this.fileInput.click();
            return;
          }
          this.store.updateGroup('background', {
            type: /** @type {'gradient' | 'solid' | 'image'} */ (mode.id),
          });
        },
      });
      this.bgModeTabs.set(mode.id, btn);
      bgModeRow.appendChild(btn);
    }

    this.gradientGrid = el('div', {
      className: 'grid grid-cols-4 gap-2.5',
    });
    for (const preset of GRADIENT_PRESETS) {
      const swatch = el('button', {
        type: 'button',
        className: 'swatch-btn',
        title: preset.label,
        'aria-label': `Gradient ${preset.label}`,
        style: { background: preset.previewCss },
        onClick: () =>
          this.store.updateGroup('background', {
            type: 'gradient',
            presetId: preset.id,
          }),
      });
      this.gradientSwatches.set(preset.id, swatch);
      this.gradientGrid.appendChild(swatch);
    }

    this.solidGrid = el('div', {
      className: 'grid grid-cols-4 gap-2.5',
    });
    for (const swatchColor of SOLID_COLORS) {
      const swatch = el('button', {
        type: 'button',
        className: 'swatch-btn',
        title: swatchColor.label,
        'aria-label': `Solid color ${swatchColor.label}`,
        style: { backgroundColor: swatchColor.hex },
        onClick: () =>
          this.store.updateGroup('background', {
            type: 'solid',
            solidColor: swatchColor.hex,
          }),
      });
      this.solidSwatches.set(swatchColor.hex, swatch);
      this.solidGrid.appendChild(swatch);
    }

    this.fileInput = el('input', {
      type: 'file',
      accept: ALLOWED_IMAGE_MIME_TYPES.join(','),
      style: { display: 'none' },
      onChange: (e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        const file = input.files?.[0];
        input.value = '';
        if (file) {
          void this.#handleImageUpload(file);
        }
      },
    });

    this.imageNameText = el('span', {
      textContent: 'PNG, JPG, or WebP · max 15 MB',
      style: {
        fontSize: '12px',
        color: 'var(--color-ink-mute)',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
    });

    this.clearImageBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline',
      textContent: 'Clear',
      onClick: () => this.store.setCustomBackgroundImage(null, ''),
    });

    this.imagePanel = el(
      'div',
      {
        className: 'flex flex-col gap-2.5 p-3',
        style: {
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      this.fileInput,
      this.imageNameText,
      el(
        'div',
        { className: 'flex items-center gap-2' },
        el('button', {
          type: 'button',
          className: 'btn-secondary-outline flex-1',
          textContent: 'Upload Wallpaper',
          onClick: () => this.fileInput.click(),
        }),
        this.clearImageBtn
      )
    );

    this.grainSlider = this.#createSliderRow('Film Grain', {
      min: 0,
      max: 0.25,
      step: 0.01,
      onInput: (grain) => this.store.updateGroup('background', { grain }),
    });

    // Brand Watermark Controls
    this.wmFileInput = el('input', {
      type: 'file',
      accept: ALLOWED_WATERMARK_MIME_TYPES.join(','),
      style: { display: 'none' },
      onChange: (e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        const file = input.files?.[0];
        input.value = '';
        if (file) {
          void this.#handleWatermarkUpload(file);
        }
      },
    });

    this.wmNameText = el('span', {
      textContent: 'PNG, SVG, or WebP · max 2 MB',
      style: {
        fontSize: '12px',
        color: 'var(--color-ink-mute)',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
    });

    this.clearWmBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline',
      textContent: 'Clear',
      onClick: () => {
        this.watermarkUploadToken += 1;
        this.store.setWatermarkImage(null, '');
      },
    });

    /** @type {Map<string, HTMLButtonElement>} */
    this.wmCornerBtns = new Map();
    const wmCornerGrid = el('div', { className: 'grid grid-cols-2 gap-1.5' });
    for (const cornerOpt of CORNER_OPTIONS) {
      const btn = el('button', {
        type: 'button',
        className: 'pill-tab',
        textContent: cornerOpt.label,
        onClick: () => this.store.updateGroup('watermark', { corner: cornerOpt.id }),
      });
      this.wmCornerBtns.set(cornerOpt.id, btn);
      wmCornerGrid.appendChild(btn);
    }

    this.wmSizeSlider = this.#createSliderRow('Logo Size', {
      min: 24,
      max: 120,
      step: 2,
      onInput: (size) => this.store.updateGroup('watermark', { size }),
    });

    this.wmOpacitySlider = this.#createSliderRow('Logo Opacity', {
      min: 0.15,
      max: 1,
      step: 0.05,
      onInput: (opacity) => this.store.updateGroup('watermark', { opacity }),
    });

    this.wmOptionsPanel = el(
      'div',
      { className: 'flex flex-col gap-3', style: { display: 'none' } },
      wmCornerGrid,
      this.wmSizeSlider.row,
      this.wmOpacitySlider.row
    );

    const watermarkCard = el(
      'div',
      {
        className: 'flex flex-col gap-3 p-3',
        style: {
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      this.wmFileInput,
      this.wmNameText,
      el(
        'div',
        { className: 'flex items-center gap-2' },
        el('button', {
          type: 'button',
          className: 'btn-secondary-outline flex-1',
          textContent: 'Upload Logo',
          onClick: () => this.wmFileInput.click(),
        }),
        this.clearWmBtn
      ),
      this.wmOptionsPanel
    );

    // Brand Profiles (Saved Studio Presets + JSON Export/Import)
    this.profileNameInput = el('input', {
      type: 'text',
      className: 'clipply-input',
      maxLength: 40,
      placeholder: 'Profile name',
      'aria-label': 'Brand profile name',
      style: { paddingLeft: '10px', flex: '1', minWidth: '0' },
    });

    const saveProfileBtn = el('button', {
      type: 'button',
      className: 'btn-primary-dark',
      textContent: 'Save',
      style: { padding: '8px 12px', fontSize: '12px' },
      onClick: () => {
        try {
          const { profile, profiles } = saveBrandProfile(
            this.profileNameInput.value,
            this.store.getState()
          );
          this.profiles = profiles;
          this.profileNameInput.value = '';
          this.#renderProfilesList();
          this.toast.show(`Saved brand profile "${profile.name}".`, { tone: 'info' });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to save profile.';
          this.toast.show(msg, { tone: 'warning' });
        }
      },
    });

    this.profileListEl = el('div', { className: 'flex flex-col gap-1.5' });

    this.profileJsonInput = el('input', {
      type: 'file',
      accept: '.json,application/json',
      style: { display: 'none' },
      onChange: (e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        const file = input.files?.[0];
        input.value = '';
        if (file) {
          void this.#handleProfileJsonImport(file);
        }
      },
    });

    this.exportProfilesBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline flex-1',
      textContent: 'Export JSON',
      style: { fontSize: '12px', padding: '7px 10px' },
      onClick: () => this.#handleExportProfiles(),
    });

    const importProfilesBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline flex-1',
      textContent: 'Import JSON',
      style: { fontSize: '12px', padding: '7px 10px' },
      onClick: () => this.profileJsonInput.click(),
    });

    const profilesCard = el(
      'div',
      {
        className: 'flex flex-col gap-2.5 p-3',
        style: {
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      this.profileJsonInput,
      el('div', { className: 'flex items-center gap-2' }, this.profileNameInput, saveProfileBtn),
      this.profileListEl,
      el('div', { className: 'flex items-center gap-2' }, this.exportProfilesBtn, importProfilesBtn)
    );
    this.#renderProfilesList();

    const backdropPanel = el(
      'div',
      { className: 'flex flex-col gap-4', role: 'tabpanel' },
      el('h2', { className: 'clipply-section-label', textContent: 'Canvas Backdrop' }),
      bgModeRow,
      this.gradientGrid,
      this.solidGrid,
      this.imagePanel,
      el('hr', { className: 'clipply-divider' }),
      this.grainSlider.row,
      el('hr', { className: 'clipply-divider' }),
      el('h2', { className: 'clipply-section-label', textContent: 'Brand Watermark' }),
      watermarkCard,
      el('hr', { className: 'clipply-divider' }),
      el('h2', { className: 'clipply-section-label', textContent: 'Brand Profiles' }),
      profilesCard
    );
    this.tabPanels.set('backdrop', backdropPanel);

    // -----------------------------------------------------------------------
    // Tab 2: Frame Panel (Visual Mini-Preview Tiles + Custom Sliders + Switch)
    // -----------------------------------------------------------------------
    const styleGrid = el('div', { className: 'grid grid-cols-2 gap-2.5' });
    for (const styleOpt of MOCKUP_STYLES) {
      const spanClass = styleOpt.id === 'phone-minimal' ? ' col-span-2' : '';
      const card = el(
        'button',
        {
          type: 'button',
          className: `clipply-style-tile${spanClass}`,
          onClick: () => this.store.updateGroup('mockup', { style: styleOpt.id }),
        },
        this.#createMiniMockupArt(styleOpt.id),
        el('span', {
          textContent: styleOpt.label,
          style: {
            fontSize: '12px',
            fontWeight: '600',
            color: 'var(--color-ink)',
            lineHeight: '1.2',
          },
        })
      );
      this.styleCards.set(styleOpt.id, card);
      styleGrid.appendChild(card);
    }

    this.paddingSlider = this.#createSliderRow('Frame Padding', {
      min: 0,
      max: 140,
      step: 2,
      onInput: (padding) => this.store.updateGroup('mockup', { padding }),
    });

    this.radiusSlider = this.#createSliderRow('Corner Radius', {
      min: 0,
      max: 36,
      step: 1,
      onInput: (borderRadius) => this.store.updateGroup('mockup', { borderRadius }),
    });

    this.shadowSlider = this.#createSliderRow('Shadow Depth', {
      min: 0,
      max: 1,
      step: 0.05,
      onInput: (shadowIntensity) => this.store.updateGroup('mockup', { shadowIntensity }),
    });

    this.showUrlToggle = this.#createToggleSwitchRow('Show Browser URL Pill', (showUrlBar) =>
      this.store.updateGroup('mockup', { showUrlBar })
    );

    this.urlInput = el('input', {
      type: 'text',
      className: 'clipply-input',
      maxLength: 120,
      placeholder: 'app.yourproduct.com',
      'aria-label': 'Mockup browser URL bar text',
      onInput: (e) => {
        const customUrl = /** @type {HTMLInputElement} */ (e.target).value;
        this.store.updateGroup('mockup', { customUrl });
      },
    });

    this.urlInputWrapper = el(
      'div',
      { className: 'flex flex-col gap-1.5' },
      el('label', {
        className: 'clipply-field-label',
        textContent: 'Address Bar Text',
        style: { color: 'var(--color-ink-mute)' },
      }),
      el(
        'div',
        { className: 'clipply-input-wrap' },
        el(
          'span',
          { className: 'clipply-input-icon' },
          createSvgIcon('0 0 24 24', 14, [
            'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z',
            'M2 12h20',
            'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
          ])
        ),
        this.urlInput
      )
    );

    // Input Video Crop Controls (prevents browser-inside-browser bars)
    this.quickTopCropToggle = this.#createToggleSwitchRow(
      'Quick Top Crop (72px)',
      (checked) => this.store.updateGroup('mockup', { cropTop: checked ? 72 : 0 }),
      'Hide browser tabs & URL bar on Window shares'
    );

    this.cropTopSlider = this.#createSliderRow('Top', {
      min: 0,
      max: 400,
      step: 2,
      onInput: (cropTop) => this.store.updateGroup('mockup', { cropTop }),
    });
    this.cropBottomSlider = this.#createSliderRow('Bottom', {
      min: 0,
      max: 400,
      step: 2,
      onInput: (cropBottom) => this.store.updateGroup('mockup', { cropBottom }),
    });
    this.cropLeftSlider = this.#createSliderRow('Left', {
      min: 0,
      max: 400,
      step: 2,
      onInput: (cropLeft) => this.store.updateGroup('mockup', { cropLeft }),
    });
    this.cropRightSlider = this.#createSliderRow('Right', {
      min: 0,
      max: 400,
      step: 2,
      onInput: (cropRight) => this.store.updateGroup('mockup', { cropRight }),
    });

    this.resetCropBtn = el('button', {
      type: 'button',
      className: 'pill-tab',
      textContent: 'Reset Crop',
      style: { padding: '4px 9px', fontSize: '11px', display: 'none' },
      onClick: () =>
        this.store.updateGroup('mockup', {
          cropTop: 0,
          cropBottom: 0,
          cropLeft: 0,
          cropRight: 0,
        }),
    });

    const cropCard = el(
      'div',
      {
        className: 'flex flex-col gap-3 p-3',
        style: {
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      el(
        'div',
        { className: 'flex items-center justify-between gap-2' },
        el('span', { className: 'clipply-section-label', textContent: 'Input Video Crop' }),
        this.resetCropBtn
      ),
      this.quickTopCropToggle.row,
      el(
        'div',
        { className: 'grid grid-cols-2 gap-3' },
        this.cropTopSlider.row,
        this.cropBottomSlider.row,
        this.cropLeftSlider.row,
        this.cropRightSlider.row
      )
    );

    const framePanel = el(
      'div',
      { className: 'flex flex-col gap-4', role: 'tabpanel' },
      el('h2', { className: 'clipply-section-label', textContent: 'Window Chrome' }),
      styleGrid,
      el('hr', { className: 'clipply-divider' }),
      this.paddingSlider.row,
      this.radiusSlider.row,
      this.shadowSlider.row,
      el('hr', { className: 'clipply-divider' }),
      this.showUrlToggle.row,
      this.urlInputWrapper,
      el('hr', { className: 'clipply-divider' }),
      cropCard
    );
    this.tabPanels.set('frame', framePanel);

    // -----------------------------------------------------------------------
    // Tab 3: Devices Panel (Audio + Camera PiP Switches & Live Mixer)
    // -----------------------------------------------------------------------
    this.systemAudioToggle = this.#createToggleSwitchRow(
      'System / Tab Audio',
      (systemEnabled) => this.store.updateGroup('audio', { systemEnabled }),
      'Capture browser tab or desktop sound'
    );
    this.micAudioToggle = this.#createToggleSwitchRow(
      'Microphone Voiceover',
      (micEnabled) => this.store.updateGroup('audio', { micEnabled }),
      'Include voice narration with limiter'
    );
    this.voiceCleanupToggle = this.#createToggleSwitchRow(
      'Voice Cleanup (80Hz Filter)',
      (voiceCleanup) => {
        this.store.updateGroup('audio', { voiceCleanup });
        this.audioMixer?.setVoiceCleanup(voiceCleanup);
      },
      'High-pass filter cuts fan & AC rumble'
    );
    this.micMeterStatusEl = el('span', {
      className: 'clipply-value-pill',
      textContent: 'Standby',
    });
    this.micMeterFill = el('div', { className: 'clipply-vu-fill' });
    this.micMeterCard = el(
      'div',
      {
        className: 'flex flex-col gap-2 p-3',
        style: {
          display: 'none',
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      el(
        'div',
        { className: 'flex items-center justify-between gap-2' },
        el('span', { className: 'clipply-field-label', textContent: 'Audio Level' }),
        this.micMeterStatusEl
      ),
      el('div', { className: 'clipply-vu-track' }, this.micMeterFill),
      this.voiceCleanupToggle.row
    );
    this.webcamToggle = this.#createToggleSwitchRow(
      'Webcam PiP Overlay',
      (enabled) => this.store.updateGroup('webcam', { enabled }),
      'Floating mirrored camera bubble'
    );

    this.systemGainSlider = this.#createSliderRow('System Volume', {
      min: 0,
      max: 1.5,
      step: 0.05,
      onInput: (val) => {
        this.audioMixer?.setSystemGain(val);
        this.store.setState(
          (prev) => ({
            audioLiveState: { ...prev.audioLiveState, systemGain: val },
          }),
          { persist: false }
        );
      },
    });
    this.micGainSlider = this.#createSliderRow('Mic Volume', {
      min: 0,
      max: 1.5,
      step: 0.05,
      onInput: (val) => {
        this.audioMixer?.setMicGain(val);
        this.store.setState(
          (prev) => ({
            audioLiveState: { ...prev.audioLiveState, micGain: val },
          }),
          { persist: false }
        );
      },
    });

    this.liveAudioPanel = el(
      'div',
      {
        className: 'flex flex-col gap-3 p-3',
        style: {
          display: 'none',
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      el('span', { className: 'clipply-section-label', textContent: 'Live Audio Mix' }),
      this.systemGainSlider.row,
      this.micGainSlider.row
    );

    /** @type {Map<string, HTMLButtonElement>} */
    this.webcamShapeBtns = new Map();
    const shapeTrack = el('div', {
      className: 'clipply-segmented',
      style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
    });
    for (const shapeOpt of [
      { id: 'circle', label: 'Circle' },
      { id: 'squircle', label: 'Squircle' },
    ]) {
      const btn = el('button', {
        type: 'button',
        className: 'clipply-seg-btn',
        textContent: shapeOpt.label,
        onClick: () => this.store.updateGroup('webcam', { shape: shapeOpt.id }),
      });
      this.webcamShapeBtns.set(shapeOpt.id, btn);
      shapeTrack.appendChild(btn);
    }

    /** @type {Map<string, HTMLButtonElement>} */
    this.webcamCornerBtns = new Map();
    const cornerGrid = el('div', { className: 'grid grid-cols-2 gap-1.5' });
    for (const cornerOpt of [
      { id: 'top-left', label: 'Top Left' },
      { id: 'top-right', label: 'Top Right' },
      { id: 'bottom-left', label: 'Bottom Left' },
      { id: 'bottom-right', label: 'Bottom Right' },
    ]) {
      const btn = el('button', {
        type: 'button',
        className: 'pill-tab',
        textContent: cornerOpt.label,
        onClick: () => this.store.updateGroup('webcam', { corner: cornerOpt.id }),
      });
      this.webcamCornerBtns.set(cornerOpt.id, btn);
      cornerGrid.appendChild(btn);
    }

    this.webcamSizeSlider = this.#createSliderRow('Bubble Size', {
      min: 96,
      max: 240,
      step: 8,
      onInput: (size) => this.store.updateGroup('webcam', { size }),
    });

    this.webcamOptionsPanel = el(
      'div',
      {
        className: 'flex flex-col gap-3 p-3',
        style: {
          display: 'none',
          backgroundColor: 'var(--color-canvas-soft)',
          border: '1px solid var(--color-hairline)',
          borderRadius: 'var(--radius-md)',
        },
      },
      el('span', { className: 'clipply-section-label', textContent: 'Camera Bubble' }),
      shapeTrack,
      cornerGrid,
      this.webcamSizeSlider.row
    );

    const devicesPanel = el(
      'div',
      { className: 'flex flex-col gap-3', role: 'tabpanel' },
      el('h2', { className: 'clipply-section-label', textContent: 'Audio & Camera' }),
      this.systemAudioToggle.row,
      this.micAudioToggle.row,
      this.micMeterCard,
      this.liveAudioPanel,
      el('hr', { className: 'clipply-divider' }),
      this.webcamToggle.row,
      this.webcamOptionsPanel
    );
    this.tabPanels.set('devices', devicesPanel);

    const scrollBody = el(
      'div',
      { className: 'clipply-sidebar-scroll' },
      backdropPanel,
      framePanel,
      devicesPanel
    );

    // Pinned Capabilities & Reset Footer
    this.capDisplayBadge = el('span');
    this.capMp4Badge = el('span');
    this.capPipBadge = el('span');

    const capRow = el(
      'div',
      { className: 'flex flex-wrap gap-1.5' },
      this.capDisplayBadge,
      this.capMp4Badge,
      this.capPipBadge
    );

    const resetBtn = el('button', {
      type: 'button',
      className: 'btn-secondary-outline w-full',
      textContent: 'Reset Studio Preferences',
      onClick: () => {
        this.imageUploadToken += 1;
        this.store.resetPreferences();
        this.toast.show('Studio preferences reset to defaults.', { tone: 'info' });
      },
    });

    const attributionRow = el(
      'div',
      {
        className: 'flex items-center justify-between gap-2',
        style: {
          fontSize: '11px',
          color: 'var(--color-ink-mute)',
        },
      },
      el('span', { textContent: 'Created by Kholiq Fadhilah' }),
      el('a', {
        href: 'https://github.com/fadhilahkholiq/clipply',
        target: '_blank',
        rel: 'noopener noreferrer',
        textContent: 'GitHub',
        style: {
          color: 'var(--color-primary)',
          fontWeight: '600',
          textDecoration: 'none',
        },
      })
    );

    const footer = el(
      'div',
      { className: 'clipply-sidebar-footer' },
      capRow,
      resetBtn,
      attributionRow
    );

    return el(
      'aside',
      { className: 'clipply-sidebar', 'aria-label': 'Studio inspector controls' },
      sidebarHeader,
      scrollBody,
      footer
    );
  }

  #syncTabVisibility() {
    for (const [id, btn] of this.tabButtons.entries()) {
      const active = this.activeTab === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const [id, panel] of this.tabPanels.entries()) {
      panel.style.display = this.activeTab === id ? 'flex' : 'none';
    }
    this.#syncMicMeterLoop(this.store.getState());
  }

  /**
   * Handle validated brand watermark upload and store the ImageBitmap cleanly.
   * @param {File} file
   */
  async #handleWatermarkUpload(file) {
    this.watermarkUploadToken += 1;
    const token = this.watermarkUploadToken;
    try {
      const bitmap = await validateAndDecodeWatermarkImage(file);
      if (token !== this.watermarkUploadToken) {
        try {
          bitmap.close();
        } catch {
          // Ignore close error
        }
        return;
      }
      this.store.setWatermarkImage(bitmap, file.name);
      this.toast.show(`Loaded brand watermark: ${file.name}`, { tone: 'info' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load watermark logo.';
      this.toast.show(msg, { tone: 'error' });
    }
  }

  #stopMicMeterLoop() {
    if (this.micMeterRafId !== null) {
      window.cancelAnimationFrame(this.micMeterRafId);
      this.micMeterRafId = null;
    }
    if (this.micMeterFill) {
      this.micMeterFill.style.width = '0%';
    }
  }

  /**
   * Start or stop the real-time VU meter animation loop depending on tab visibility & mic state.
   * @param {import('../state/store.js').AppState} state
   */
  #syncMicMeterLoop(state) {
    const canSample =
      this.activeTab === 'devices' &&
      state.audio.micEnabled &&
      !state.audioLiveState.micMuted &&
      Boolean(this.audioMixer?.hasActiveMicAnalyser());

    if (!canSample) {
      this.#stopMicMeterLoop();
      if (this.micMeterStatusEl) {
        this.micMeterStatusEl.textContent = state.audioLiveState.micMuted
          ? 'Muted'
          : state.audio.micEnabled
            ? 'Standby'
            : 'Off';
      }
      return;
    }

    if (this.micMeterRafId !== null) return;

    const tick = () => {
      const cur = this.store.getState();
      if (
        this.activeTab !== 'devices' ||
        !cur.audio.micEnabled ||
        cur.audioLiveState.micMuted ||
        !this.audioMixer?.hasActiveMicAnalyser()
      ) {
        this.#stopMicMeterLoop();
        return;
      }
      const level = this.audioMixer.getMicLevel();
      const pct = Math.min(100, Math.max(0, Math.round(level * 100)));
      this.micMeterFill.style.width = `${pct}%`;
      this.micMeterStatusEl.textContent = `${pct}%`;
      this.micMeterRafId = window.requestAnimationFrame(tick);
    };

    this.micMeterRafId = window.requestAnimationFrame(tick);
    this.#renderProfilesList();
  }

  #renderProfilesList() {
    this.exportProfilesBtn.disabled = this.profiles.length === 0;
    if (this.profiles.length === 0) {
      this.profileListEl.replaceChildren(
        el('span', {
          textContent: 'No saved profiles yet.',
          style: { fontSize: '12px', color: 'var(--color-ink-faint)' },
        })
      );
      return;
    }

    const rows = this.profiles.map((profile) => {
      const applyBtn = el('button', {
        type: 'button',
        className: 'pill-tab flex-1',
        textContent: profile.name,
        title: `Apply profile "${profile.name}"`,
        style: {
          textAlign: 'left',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        },
        onClick: () => {
          this.store.setState({ ...profile.prefs });
          this.toast.show(`Applied profile "${profile.name}".`, { tone: 'info' });
        },
      });

      const delBtn = el('button', {
        type: 'button',
        className: 'btn-secondary-outline',
        textContent: '×',
        'aria-label': `Delete profile ${profile.name}`,
        style: { padding: '5px 9px', fontSize: '13px' },
        onClick: () => {
          this.profiles = deleteBrandProfile(profile.id);
          this.#renderProfilesList();
        },
      });

      return el('div', { className: 'flex items-center gap-1.5' }, applyBtn, delBtn);
    });

    this.profileListEl.replaceChildren(...rows);
  }

  #handleExportProfiles() {
    if (this.profiles.length === 0) {
      this.toast.show('Save at least one profile before exporting.', { tone: 'warning' });
      return;
    }
    const json = serializeProfilesForExport(this.profiles);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    this.pendingProfileUrls.add(url);
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `clipply-profiles-${stamp}.json`;
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => {
      if (this.pendingProfileUrls.delete(url)) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore
        }
      }
    }, 1000);
    this.toast.show(`Exported ${filename} locally.`, { tone: 'info' });
  }

  /**
   * @param {File} file
   */
  async #handleProfileJsonImport(file) {
    try {
      const text = await file.text();
      const { importedCount, profiles } = importProfilesFromJson(text);
      this.profiles = profiles;
      this.#renderProfilesList();
      this.toast.show(
        `Imported ${importedCount} brand profile${importedCount === 1 ? '' : 's'}.`,
        { tone: 'info' }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid profile JSON file.';
      this.toast.show(msg, { tone: 'error' });
    }
  }

  /**
   * Handle validated custom image upload and store the ImageBitmap cleanly.
   * Closes decoded bitmap if superseded by a newer upload or reset.
   * @param {File} file
   */
  async #handleImageUpload(file) {
    this.imageUploadToken += 1;
    const token = this.imageUploadToken;
    try {
      const bitmap = await validateAndDecodeBackgroundImage(file);
      if (token !== this.imageUploadToken) {
        try {
          bitmap.close();
        } catch {
          // Ignore close error
        }
        return;
      }
      this.store.setCustomBackgroundImage(bitmap, file.name);
      this.toast.show(`Loaded backdrop image: ${file.name}`, { tone: 'info' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load image.';
      this.toast.show(msg, { tone: 'error' });
    }
  }

  /**
   * Synchronize all sidebar controls with the reactive store snapshot.
   * @param {import('../state/store.js').AppState} state
   */
  #syncUi(state) {
    const { background, mockup, audio, webcam, watermark } = state;

    for (const [id, btn] of this.bgModeTabs.entries()) {
      btn.classList.toggle('is-active', background.type === id);
    }

    this.gradientGrid.style.display = background.type === 'gradient' ? 'grid' : 'none';
    this.solidGrid.style.display = background.type === 'solid' ? 'grid' : 'none';
    this.imagePanel.style.display = background.type === 'image' ? 'flex' : 'none';

    for (const [id, btn] of this.gradientSwatches.entries()) {
      btn.classList.toggle('is-active', background.type === 'gradient' && background.presetId === id);
    }

    for (const [hex, btn] of this.solidSwatches.entries()) {
      btn.classList.toggle('is-active', background.type === 'solid' && background.solidColor === hex);
    }

    if (state.customImageBitmap && state.customImageName) {
      this.imageNameText.textContent = state.customImageName;
      this.clearImageBtn.style.display = 'inline-flex';
    } else {
      this.imageNameText.textContent = 'PNG, JPG, or WebP · max 15 MB';
      this.clearImageBtn.style.display = 'none';
    }

    this.grainSlider.input.value = String(background.grain);
    syncSliderProgress(this.grainSlider.input, background.grain);
    this.grainSlider.valueLabel.textContent = `${Math.round(background.grain * 100)}%`;

    if (state.watermarkBitmap && state.watermarkName) {
      this.wmNameText.textContent = state.watermarkName;
      this.clearWmBtn.style.display = 'inline-flex';
      this.wmOptionsPanel.style.display = 'flex';
    } else {
      this.wmNameText.textContent = 'PNG, SVG, or WebP · max 2 MB';
      this.clearWmBtn.style.display = 'none';
      this.wmOptionsPanel.style.display = 'none';
    }

    for (const [cornerId, btn] of this.wmCornerBtns.entries()) {
      btn.classList.toggle('is-active', watermark.corner === cornerId);
    }
    this.wmSizeSlider.input.value = String(watermark.size);
    syncSliderProgress(this.wmSizeSlider.input, watermark.size);
    this.wmSizeSlider.valueLabel.textContent = `${watermark.size}px`;

    this.wmOpacitySlider.input.value = String(watermark.opacity);
    syncSliderProgress(this.wmOpacitySlider.input, watermark.opacity);
    this.wmOpacitySlider.valueLabel.textContent = `${Math.round(watermark.opacity * 100)}%`;

    for (const [id, card] of this.styleCards.entries()) {
      card.classList.toggle('is-active', mockup.style === id);
    }

    this.paddingSlider.input.value = String(mockup.padding);
    syncSliderProgress(this.paddingSlider.input, mockup.padding);
    this.paddingSlider.valueLabel.textContent = `${mockup.padding}px`;

    this.radiusSlider.input.value = String(mockup.borderRadius);
    syncSliderProgress(this.radiusSlider.input, mockup.borderRadius);
    this.radiusSlider.valueLabel.textContent = `${mockup.borderRadius}px`;

    this.shadowSlider.input.value = String(mockup.shadowIntensity);
    syncSliderProgress(this.shadowSlider.input, mockup.shadowIntensity);
    this.shadowSlider.valueLabel.textContent = `${Math.round(mockup.shadowIntensity * 100)}%`;

    const supportsUrlBar = mockup.style === 'macos-dark' || mockup.style === 'macos-light';
    this.showUrlToggle.row.style.display = supportsUrlBar ? 'flex' : 'none';
    this.showUrlToggle.checkbox.checked = mockup.showUrlBar;
    this.urlInputWrapper.style.display = supportsUrlBar && mockup.showUrlBar ? 'flex' : 'none';

    if (this.urlInput.value !== mockup.customUrl) {
      this.urlInput.value = mockup.customUrl;
    }

    this.quickTopCropToggle.checkbox.checked = mockup.cropTop === 72;
    this.cropTopSlider.input.value = String(mockup.cropTop);
    syncSliderProgress(this.cropTopSlider.input, mockup.cropTop);
    this.cropTopSlider.valueLabel.textContent = `${mockup.cropTop}px`;

    this.cropBottomSlider.input.value = String(mockup.cropBottom);
    syncSliderProgress(this.cropBottomSlider.input, mockup.cropBottom);
    this.cropBottomSlider.valueLabel.textContent = `${mockup.cropBottom}px`;

    this.cropLeftSlider.input.value = String(mockup.cropLeft);
    syncSliderProgress(this.cropLeftSlider.input, mockup.cropLeft);
    this.cropLeftSlider.valueLabel.textContent = `${mockup.cropLeft}px`;

    this.cropRightSlider.input.value = String(mockup.cropRight);
    syncSliderProgress(this.cropRightSlider.input, mockup.cropRight);
    this.cropRightSlider.valueLabel.textContent = `${mockup.cropRight}px`;

    const hasCrop =
      mockup.cropTop > 0 || mockup.cropBottom > 0 || mockup.cropLeft > 0 || mockup.cropRight > 0;
    this.resetCropBtn.style.display = hasCrop ? 'inline-flex' : 'none';

    const isIdle = state.appState === APP_STATES.IDLE;

    this.systemAudioToggle.checkbox.checked = audio.systemEnabled;
    this.systemAudioToggle.checkbox.disabled = !isIdle;
    this.micAudioToggle.checkbox.checked = audio.micEnabled;
    this.micAudioToggle.checkbox.disabled = !isIdle;
    this.voiceCleanupToggle.checkbox.checked = audio.voiceCleanup;
    this.micMeterCard.style.display = audio.micEnabled ? 'flex' : 'none';
    this.#syncMicMeterLoop(state);
    this.webcamToggle.checkbox.checked = webcam.enabled;
    this.webcamToggle.checkbox.disabled = !isIdle;

    // Live audio mixer sliders during recording
    const isCapturing =
      state.appState === APP_STATES.RECORDING || state.appState === APP_STATES.PAUSED;
    const { hasSystemAudio, hasMicAudio, systemGain, micGain } = state.audioLiveState;
    this.liveAudioPanel.style.display =
      isCapturing && (hasSystemAudio || hasMicAudio) ? 'flex' : 'none';
    this.systemGainSlider.row.style.display = hasSystemAudio ? 'flex' : 'none';
    this.systemGainSlider.input.value = String(systemGain);
    syncSliderProgress(this.systemGainSlider.input, systemGain);
    this.systemGainSlider.valueLabel.textContent = `${Math.round(systemGain * 100)}%`;
    this.micGainSlider.row.style.display = hasMicAudio ? 'flex' : 'none';
    this.micGainSlider.input.value = String(micGain);
    syncSliderProgress(this.micGainSlider.input, micGain);
    this.micGainSlider.valueLabel.textContent = `${Math.round(micGain * 100)}%`;

    // Webcam PiP customization options
    this.webcamOptionsPanel.style.display = webcam.enabled ? 'flex' : 'none';
    for (const [shapeId, btn] of this.webcamShapeBtns.entries()) {
      btn.classList.toggle('is-active', webcam.shape === shapeId);
    }
    for (const [cornerId, btn] of this.webcamCornerBtns.entries()) {
      btn.classList.toggle('is-active', webcam.corner === cornerId);
    }
    this.webcamSizeSlider.input.value = String(webcam.size);
    syncSliderProgress(this.webcamSizeSlider.input, webcam.size);
    this.webcamSizeSlider.valueLabel.textContent = `${webcam.size}px`;

    // Capability badges
    const { capabilities } = state;
    const styleBadge = (node, label, ok) => {
      node.textContent = `${ok ? '●' : '○'} ${label}`;
      Object.assign(node.style, {
        fontSize: '11px',
        padding: '3px 8px',
        borderRadius: 'var(--radius-full)',
        border: '1px solid var(--color-hairline)',
        backgroundColor: 'var(--color-canvas)',
        color: ok ? 'var(--color-surface-teal-deep)' : 'var(--color-ink-faint)',
      });
    };
    const captureOk = capabilities.displayMedia && capabilities.mediaRecorder && capabilities.canvasCapture;
    styleBadge(this.capDisplayBadge, 'Screen Capture', captureOk);
    styleBadge(
      this.capMp4Badge,
      capabilities.webCodecsH264 ? 'WebCodecs MP4' : 'WASM MP4 Fallback',
      true
    );
    styleBadge(this.capPipBadge, 'Floating PiP', capabilities.documentPiP);
  }

  /**
   * Clean up subscriptions.
   */
  destroy() {
    this.#stopMicMeterLoop();
    for (const url of this.pendingProfileUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }
    this.pendingProfileUrls.clear();
    this.unsubscribe();
  }
}
