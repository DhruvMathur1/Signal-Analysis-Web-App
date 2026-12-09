/**
 * MDDriven Respiratory Signal Analysis — Main UI & Canvas Rendering Controller
 */
(function () {
  'use strict';

  const state = {
    theme: localStorage.getItem('mddriven_theme') || 'light',
    recording: null, // parsed NPZ recording
    channelStats: [], // { rawStats, dspStats } per channel
    signalMode: 'raw', // 'raw' | 'dsp' | 'overlay'
    viewMode: 'time', // 'time' | 'spectrogram'
    freqMax: 2500, // 2500 | 6000 | 'full'
    showAnnotations: true,
    annotationsMinimized: false,
    compareMode: false,
    compareScaleMode: 'none', // 'none' | 'individual' | 'all'
    sharedCompareStats: null, // { rawPeak, dspLim, specMaxDbRaw, specMaxDbDsp }
    viewStartSec: 0,
    viewEndSec: 0,
    hoverSec: null,
    hoverChannelIdx: null,
    hoverFreqHz: null,
    hoverDb: null,
    dragZoom: null, // { channelIdx, startX, currentX }
    scaledChannels: new Set(),
    minimizedChannels: new Set(),
    openAnalyticsChannels: new Set(),
    channelGains: new Map(), // channelIdx -> gain multiplier
    playback: null, // { ctx, source, gainNode, channelIdx, startSec, endSec, currentSec, startedAtCtxTime, rafId }
    specCache: new Map(), // key -> spectrogram matrix
    colormapLut: null,
    channelCards: [], // DOM + canvas refs
    layoutOrder: null,
    hiddenWindows: new Set(),
  };

  const LAYOUT_WINDOWS = [
    { id: 'toolbar', label: 'View Options' },
    { id: 'annotations', label: 'Annotations' },
    { id: 'overview', label: 'Overview Bar' },
    { id: 'channels', label: 'Signal Channels' },
    { id: 'metadata', label: 'Recording Metadata' },
  ];

  // Distinct per-annotation color palette (light & dark variants)
  const ANNOTATION_PALETTE_LIGHT = [
    { solid: '#c28e2b', text: '#8c6211', rgb: '194, 142, 43' },
    { solid: '#2b7cd3', text: '#1d5696', rgb: '43, 124, 211' },
    { solid: '#8b5cf6', text: '#5b34b5', rgb: '139, 92, 246' },
    { solid: '#d9486b', text: '#9f2846', rgb: '217, 72, 107' },
    { solid: '#159969', text: '#0d6b48', rgb: '21, 153, 105' },
    { solid: '#d97706', text: '#9a5204', rgb: '217, 119, 6' },
    { solid: '#c026d3', text: '#86198f', rgb: '192, 38, 211' },
    { solid: '#0891b2', text: '#0e667e', rgb: '8, 145, 178' },
    { solid: '#65a30d', text: '#426e07', rgb: '101, 163, 13' },
    { solid: '#dc2626', text: '#991b1b', rgb: '220, 38, 38' },
  ];

  const ANNOTATION_PALETTE_DARK = [
    { solid: '#e5be67', text: '#f6dc9b', rgb: '229, 190, 103' },
    { solid: '#60a5fa', text: '#93c5fd', rgb: '96, 165, 250' },
    { solid: '#a78bfa', text: '#c4b5fd', rgb: '167, 139, 250' },
    { solid: '#fb7185', text: '#fda4af', rgb: '251, 113, 133' },
    { solid: '#34d399', text: '#6ee7b7', rgb: '52, 211, 153' },
    { solid: '#fbbf24', text: '#fde68a', rgb: '251, 191, 36' },
    { solid: '#e879f9', text: '#f0abfc', rgb: '232, 121, 249' },
    { solid: '#22d3ee', text: '#67e8f9', rgb: '34, 211, 238' },
    { solid: '#a3e635', text: '#bef264', rgb: '163, 230, 53' },
    { solid: '#f87171', text: '#fca5a5', rgb: '248, 113, 113' },
  ];

  const ANNOTATION_PALETTE_PASTEL = [
    { solid: '#de6b98', text: '#7b214a', rgb: '222, 107, 152' },
    { solid: '#5b8ee2', text: '#244785', rgb: '91, 142, 226' },
    { solid: '#9b7be0', text: '#4a3185', rgb: '155, 123, 224' },
    { solid: '#e6786b', text: '#852e24', rgb: '230, 120, 107' },
    { solid: '#45a692', text: '#1d6658', rgb: '69, 166, 146' },
    { solid: '#e09b52', text: '#7d4d16', rgb: '224, 155, 82' },
    { solid: '#c976d6', text: '#6e287d', rgb: '201, 118, 214' },
    { solid: '#4fb2c9', text: '#1b6375', rgb: '79, 178, 201' },
    { solid: '#72b86a', text: '#32662c', rgb: '114, 184, 106' },
    { solid: '#df6c84', text: '#82243a', rgb: '223, 108, 132' },
  ];

  const ANNOTATION_PALETTE_EARTH = [
    { solid: '#c8925a', text: '#eed5b7', rgb: '200, 146, 90' },
    { solid: '#6d94b0', text: '#c8dfee', rgb: '109, 148, 176' },
    { solid: '#987c8c', text: '#e2cfd9', rgb: '152, 124, 140' },
    { solid: '#b86e56', text: '#ecc3b6', rgb: '184, 110, 86' },
    { solid: '#6f9e7d', text: '#c5e2cd', rgb: '111, 158, 125' },
    { solid: '#cc9c5c', text: '#f0d8b6', rgb: '204, 156, 92' },
    { solid: '#849a74', text: '#d4e2c9', rgb: '132, 154, 116' },
    { solid: '#63969b', text: '#bfe2e6', rgb: '99, 150, 155' },
    { solid: '#95a368', text: '#dbe4ba', rgb: '149, 163, 104' },
    { solid: '#ad6556', text: '#e5bdb4', rgb: '173, 101, 86' },
  ];

  const ANNOTATION_PALETTE_HIGH_CONTRAST = [
    { solid: '#ffd60a', text: '#ffffff', rgb: '255, 214, 10' },
    { solid: '#38bdf8', text: '#ffffff', rgb: '56, 189, 248' },
    { solid: '#c084fc', text: '#ffffff', rgb: '192, 132, 252' },
    { solid: '#ff4d6d', text: '#ffffff', rgb: '255, 77, 109' },
    { solid: '#00ff9d', text: '#ffffff', rgb: '0, 255, 157' },
    { solid: '#ff9f1c', text: '#ffffff', rgb: '255, 159, 28' },
    { solid: '#ff66ff', text: '#ffffff', rgb: '255, 102, 255' },
    { solid: '#00f5d4', text: '#ffffff', rgb: '0, 245, 212' },
    { solid: '#b8ff00', text: '#ffffff', rgb: '184, 255, 0' },
    { solid: '#ff3b30', text: '#ffffff', rgb: '255, 59, 48' },
  ];

  const THEME_CONFIG = {
    light: { label: 'Light', isDark: false, palette: ANNOTATION_PALETTE_LIGHT },
    dark: { label: 'Dark', isDark: true, palette: ANNOTATION_PALETTE_DARK },
    'high-contrast': { label: 'High Contrast', isDark: true, palette: ANNOTATION_PALETTE_HIGH_CONTRAST },
    pastel: { label: 'Pastel', isDark: false, palette: ANNOTATION_PALETTE_PASTEL },
    earth: { label: 'Earth Tones', isDark: true, palette: ANNOTATION_PALETTE_EARTH },
  };

  function getAnnotationColors(index) {
    const cfg = THEME_CONFIG[state.theme] || THEME_CONFIG.light;
    const palette = cfg.palette;
    const alpha =
      state.theme === 'high-contrast'
        ? 0.24
        : state.theme === 'pastel'
          ? 0.22
          : state.theme === 'earth'
            ? 0.20
            : 0.14;
    const strokeAlpha =
      state.theme === 'high-contrast'
        ? 0.95
        : state.theme === 'pastel' || state.theme === 'earth'
          ? 0.84
          : 0.78;
    if (index < palette.length) {
      const c = palette[index];
      return {
        solid: c.solid,
        text: c.text,
        fill: `rgba(${c.rgb}, ${alpha})`,
        stroke: `rgba(${c.rgb}, ${strokeAlpha})`,
        pillBg: `rgba(${c.rgb}, ${alpha})`,
      };
    }
    const hue = Math.round((index * 137.508) % 360);
    const isDark = cfg.isDark;
    const sat = isDark ? 78 : 66;
    const light = isDark ? 66 : 48;
    const textLight = state.theme === 'high-contrast' ? 96 : (isDark ? 78 : 30);
    return {
      solid: `hsl(${hue}, ${sat}%, ${light}%)`,
      text: `hsl(${hue}, ${sat}%, ${textLight}%)`,
      fill: `hsla(${hue}, ${sat}%, ${light}%, ${alpha})`,
      stroke: `hsla(${hue}, ${sat}%, ${light}%, ${strokeAlpha})`,
      pillBg: `hsla(${hue}, ${sat}%, ${light}%, ${alpha})`,
    };
  }

  // DOM References
  const els = {
    html: document.documentElement,
    analyzePage: document.getElementById('analyzePage'),
    recordPage: document.getElementById('recordPage'),
    navAnalyzeBtn: document.getElementById('navAnalyzeBtn'),
    navRecordBtn: document.getElementById('navRecordBtn'),
    helpBtn: document.getElementById('helpBtn'),
    helpModal: document.getElementById('helpModal'),
    helpCloseBtn: document.getElementById('helpCloseBtn'),
    settingsBtn: document.getElementById('settingsBtn'),
    settingsMenu: document.getElementById('settingsMenu'),
    settingsCloseBtn: document.getElementById('settingsCloseBtn'),
    resetLayoutBtn: document.getElementById('resetLayoutBtn'),
    layoutEditorList: document.getElementById('layoutEditorList'),
    activeThemeLabel: document.getElementById('activeThemeLabel'),
    fileInput: document.getElementById('fileInput'),
    dropZone: document.getElementById('dropZone'),
    uploadBtn: document.getElementById('uploadBtn'),
    uploadBtnText: document.getElementById('uploadBtnText'),
    uploadHeading: document.getElementById('uploadHeading'),
    uploadSubtext: document.getElementById('uploadSubtext'),
    fileSummaryBar: document.getElementById('fileSummaryBar'),
    metaFileName: document.getElementById('metaFileName'),
    metaDuration: document.getElementById('metaDuration'),
    metaSampleRate: document.getElementById('metaSampleRate'),
    metaChannels: document.getElementById('metaChannels'),
    metaAnnotations: document.getElementById('metaAnnotations'),
    loadingBarWrap: document.getElementById('loadingBarWrap'),
    loadingBarFill: document.getElementById('loadingBarFill'),
    loadingMessage: document.getElementById('loadingMessage'),
    errorBanner: document.getElementById('errorBanner'),
    emptyState: document.getElementById('emptyState'),
    activeViewer: document.getElementById('activeViewer'),
    viewerToolbarWindow: document.getElementById('viewerToolbarWindow'),
    toolbarPrimaryRow: document.getElementById('toolbarPrimaryRow'),
    freqRangeGroup: document.getElementById('freqRangeGroup'),
    toggleAnnotationsBtn: document.getElementById('toggleAnnotationsBtn'),
    annotationsPanel: document.getElementById('annotationsPanel'),
    annotationChips: document.getElementById('annotationChips'),
    overviewCanvas: document.getElementById('overviewCanvas'),
    compareHeaderBar: document.getElementById('compareHeaderBar'),
    compareHoverAnn: document.getElementById('compareHoverAnn'),
    compareScaleIndBtn: document.getElementById('compareScaleIndBtn'),
    compareScaleAllBtn: document.getElementById('compareScaleAllBtn'),
    channelsGrid: document.getElementById('channelsGrid'),
    metadataBody: document.getElementById('metadataBody'),
    driveBtn: document.getElementById('driveBtn'),
    driveModal: document.getElementById('driveModal'),
    driveCloseBtn: document.getElementById('driveCloseBtn'),
    driveSetupView: document.getElementById('driveSetupView'),
    driveBrowserView: document.getElementById('driveBrowserView'),
    driveOriginBadge: document.getElementById('driveOriginBadge'),
    driveFileOriginWarn: document.getElementById('driveFileOriginWarn'),
    driveClientIdInput: document.getElementById('driveClientIdInput'),
    driveSaveConnectBtn: document.getElementById('driveSaveConnectBtn'),
    driveBreadcrumbs: document.getElementById('driveBreadcrumbs'),
    drivePinCurrentBtn: document.getElementById('drivePinCurrentBtn'),
    drivePinnedSection: document.getElementById('drivePinnedSection'),
    drivePinnedList: document.getElementById('drivePinnedList'),
    driveChangeClientBtn: document.getElementById('driveChangeClientBtn'),
    driveSignOutBtn: document.getElementById('driveSignOutBtn'),
    driveSearchInput: document.getElementById('driveSearchInput'),
    driveSearchBtn: document.getElementById('driveSearchBtn'),
    driveStatusMsg: document.getElementById('driveStatusMsg'),
    driveErrorMsg: document.getElementById('driveErrorMsg'),
    driveFileList: document.getElementById('driveFileList'),
  };

  // Layout constants inside channel canvas
  const PAD = { left: 58, right: 16, top: 14, bottom: 26 };

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(resolve));
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec)) return '0.00 s';
    if (sec >= 60) {
      const m = Math.floor(sec / 60);
      const s = (sec % 60).toFixed(2).padStart(5, '0');
      return `${m}:${s}`;
    }
    return `${sec.toFixed(2)} s`;
  }

  function formatAxisTime(sec, spanSec) {
    if (sec >= 60) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return spanSec < 10 ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${m}:${Math.round(s).toString().padStart(2, '0')}`;
    }
    if (spanSec < 3) return `${sec.toFixed(2)}s`;
    if (spanSec < 20) return `${sec.toFixed(1)}s`;
    return `${sec.toFixed(1)}s`;
  }

  function getCssVar(name) {
    return getComputedStyle(els.html).getPropertyValue(name).trim();
  }

  function loadSavedLayoutOrder() {
    const defaults = LAYOUT_WINDOWS.map((w) => w.id);
    try {
      const parsed = JSON.parse(localStorage.getItem('mddriven_layout_order') || 'null');
      if (Array.isArray(parsed)) {
        const valid = parsed.filter((id, idx) => defaults.includes(id) && parsed.indexOf(id) === idx);
        defaults.forEach((id) => {
          if (!valid.includes(id)) valid.push(id);
        });
        return valid;
      }
    } catch (_) {}
    return defaults;
  }

  function loadSavedHiddenWindows() {
    const validIds = new Set(LAYOUT_WINDOWS.map((w) => w.id));
    try {
      const parsed = JSON.parse(localStorage.getItem('mddriven_hidden_windows') || '[]');
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((id) => validIds.has(id)));
      }
    } catch (_) {}
    return new Set();
  }

  function applyWindowLayout() {
    if (!els.activeViewer) return;
    if (!state.layoutOrder) state.layoutOrder = loadSavedLayoutOrder();

    state.layoutOrder.forEach((id) => {
      const winEl = els.activeViewer.querySelector(`[data-window-id="${id}"]`);
      if (!winEl) return;
      els.activeViewer.appendChild(winEl);
      winEl.classList.toggle('layout-window-hidden', state.hiddenWindows.has(id));
    });

    try {
      localStorage.setItem('mddriven_layout_order', JSON.stringify(state.layoutOrder));
      localStorage.setItem('mddriven_hidden_windows', JSON.stringify(Array.from(state.hiddenWindows)));
    } catch (_) {}

    if (state.recording && !els.activeViewer.classList.contains('hidden')) {
      resizeAllCanvases();
      renderAll();
    }
  }

  let activeLayoutDrag = null;

  function buildLayoutEditorList() {
    if (!els.layoutEditorList) return;
    if (!state.layoutOrder) state.layoutOrder = loadSavedLayoutOrder();
    els.layoutEditorList.innerHTML = '';

    const labelMap = new Map(LAYOUT_WINDOWS.map((w) => [w.id, w.label]));
    state.layoutOrder.forEach((id) => {
      const label = labelMap.get(id);
      if (!label) return;
      const isHidden = state.hiddenWindows.has(id);

      const row = document.createElement('div');
      row.className = `layout-editor-row${isHidden ? ' is-hidden-win' : ''}`;
      row.dataset.windowId = id;
      row.setAttribute('role', 'listitem');
      row.title = 'Drag to reorder window';

      const grip = document.createElement('span');
      grip.className = 'layout-drag-grip';
      grip.setAttribute('aria-hidden', 'true');
      grip.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">' +
        '<circle cx="9" cy="6" r="1.6"></circle><circle cx="15" cy="6" r="1.6"></circle>' +
        '<circle cx="9" cy="12" r="1.6"></circle><circle cx="15" cy="12" r="1.6"></circle>' +
        '<circle cx="9" cy="18" r="1.6"></circle><circle cx="15" cy="18" r="1.6"></circle>' +
        '</svg>';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'layout-vis-check';
      checkbox.checked = !isHidden;
      checkbox.setAttribute('aria-label', `Show ${label} window`);
      checkbox.title = `Show or hide ${label}`;
      checkbox.addEventListener('pointerdown', (e) => e.stopPropagation());
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          state.hiddenWindows.delete(id);
        } else {
          state.hiddenWindows.add(id);
        }
        row.classList.toggle('is-hidden-win', !checkbox.checked);
        applyWindowLayout();
      });

      const nameEl = document.createElement('span');
      nameEl.className = 'layout-win-name';
      nameEl.textContent = label;

      row.appendChild(grip);
      row.appendChild(checkbox);
      row.appendChild(nameEl);

      row.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.target.closest('.layout-vis-check')) return;
        e.preventDefault();
        activeLayoutDrag = { row };
        row.classList.add('is-dragging');
      });

      els.layoutEditorList.appendChild(row);
    });
  }

  function setSettingsMenuOpen(open) {
    if (!els.settingsMenu || !els.settingsBtn) return;
    els.settingsMenu.classList.toggle('hidden', !open);
    els.settingsBtn.classList.toggle('active', open);
    els.settingsBtn.setAttribute('aria-expanded', String(open));
  }

  function openHelpModal() {
    setSettingsMenuOpen(false);
    if (els.helpModal) els.helpModal.classList.remove('hidden');
  }

  function closeHelpModal() {
    if (els.helpModal) els.helpModal.classList.add('hidden');
  }

  function applyTheme(theme) {
    const normalized = Object.prototype.hasOwnProperty.call(THEME_CONFIG, theme) ? theme : 'light';
    const cfg = THEME_CONFIG[normalized];
    state.theme = normalized;
    els.html.setAttribute('data-theme', state.theme);
    if (els.activeThemeLabel) {
      els.activeThemeLabel.textContent = cfg.label;
    }
    document.querySelectorAll('[data-theme-opt]').forEach((btn) => {
      const isMatch = btn.dataset.themeOpt === state.theme;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-checked', String(isMatch));
    });
    localStorage.setItem('mddriven_theme', state.theme);
    state.colormapLut = window.SignalDsp.buildColormapLut(state.theme);
    if (state.recording) {
      updateAnnotationChipsColors();
    }
    renderAll();
    window.dispatchEvent(new CustomEvent('mddriven:themechange', { detail: { theme: state.theme } }));
  }

  function setActivePage(pageName) {
    const isRecord = pageName === 'record';
    if (els.analyzePage) els.analyzePage.classList.toggle('hidden', isRecord);
    if (els.recordPage) els.recordPage.classList.toggle('hidden', !isRecord);
    document.querySelectorAll('[data-page-target]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pageTarget === (isRecord ? 'record' : 'analyze'));
    });

    if (isRecord) {
      if (window.RecorderController && typeof window.RecorderController.onPageShown === 'function') {
        window.RecorderController.onPageShown();
      }
    } else {
      updateToolbarFit();
      resizeAllCanvases();
      renderAll();
    }
  }

  function setLoading(active, progress = 0, msg = '') {
    if (active) {
      els.loadingBarWrap.classList.remove('hidden');
      els.loadingBarFill.style.width = `${Math.round(progress * 100)}%`;
      els.loadingMessage.textContent = msg;
    } else {
      els.loadingBarWrap.classList.add('hidden');
      els.loadingBarFill.style.width = '0%';
    }
  }

  function showError(message) {
    if (!message) {
      els.errorBanner.classList.add('hidden');
      els.errorBanner.textContent = '';
      return;
    }
    els.errorBanner.textContent = message;
    els.errorBanner.classList.remove('hidden');
  }

  async function loadRecordingFromBuffer(buffer, fileName) {
    stopPlayback();
    showError(null);
    setLoading(true, 0.08, `Parsing ${fileName}...`);

    try {
      const recording = await window.NpzParser.parseNpzRecording(buffer, fileName, (frac, msg) => {
        setLoading(true, 0.08 + frac * 0.64, msg);
      });

      if (!recording.channels || recording.channels.length === 0) {
        throw new Error('No ch*_raw or ch*_dsp channels found in this .npz file.');
      }

      // Compute stats and min/max mipmaps smoothly
      const channelStats = [];
      for (let i = 0; i < recording.channels.length; i++) {
        const ch = recording.channels[i];
        setLoading(true, 0.72 + 0.25 * (i / recording.channels.length), `Indexing ${ch.name}...`);
        await nextFrame();
        channelStats.push({
          rawStats: ch.raw ? window.SignalDsp.computeSignalStatsAndMipmap(ch.raw) : null,
          dspStats: ch.dsp ? window.SignalDsp.computeSignalStatsAndMipmap(ch.dsp) : null,
        });
      }

      state.recording = recording;
      state.channelStats = channelStats;
      state.viewStartSec = 0;
      state.viewEndSec = recording.duration;
      state.hoverSec = null;
      state.specCache.clear();
      state.scaledChannels.clear();
      state.minimizedChannels.clear();
      state.compareScaleMode = 'none';
      state.sharedCompareStats = null;
      state.openAnalyticsChannels.clear();

      // Update signal mode availability if needed
      const hasRaw = recording.channels.some((c) => !!c.raw);
      const hasDsp = recording.channels.some((c) => !!c.dsp);
      if (state.signalMode === 'raw' && !hasRaw && hasDsp) state.signalMode = 'dsp';
      if (state.signalMode === 'dsp' && !hasDsp && hasRaw) state.signalMode = 'raw';

      updateLoadedHeaderUI();
      buildChannelCards();
      buildMetadataPanel();
      syncControlStates();

      els.emptyState.classList.add('hidden');
      els.activeViewer.classList.remove('hidden');

      setLoading(false);
      await nextFrame();
      resizeAllCanvases();
      renderAll();
    } catch (err) {
      console.error(err);
      setLoading(false);
      showError(err.message || 'Could not read this .npz file.');
    }
  }

  async function handleFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.npz')) {
      showError('Please select a valid .npz recording file.');
      return;
    }

    showError(null);
    setLoading(true, 0.03, `Opening ${file.name}...`);
    try {
      const buffer = await file.arrayBuffer();
      await loadRecordingFromBuffer(buffer, file.name);
    } catch (err) {
      console.error(err);
      setLoading(false);
      showError(err.message || 'Could not read this .npz file.');
    }
  }

  function updateLoadedHeaderUI() {
    const rec = state.recording;
    els.dropZone.classList.add('compact');
    els.uploadHeading.textContent = 'Recording Loaded';
    els.uploadSubtext.textContent = 'Drop another .npz file anytime to replace the current view.';
    els.uploadBtnText.textContent = 'Upload Another .npz File';

    els.fileSummaryBar.classList.remove('hidden');
    els.metaFileName.textContent = rec.fileName;
    els.metaDuration.textContent = `${rec.duration.toFixed(2)} s`;
    els.metaSampleRate.textContent = `${(rec.sampleRate / 1000).toFixed(1)} kHz`;
    els.metaChannels.textContent = `${rec.channels.length} Channels`;
    const annCount = rec.annotations.length;
    els.metaAnnotations.textContent = `${annCount} Annotation${annCount === 1 ? '' : 's'}`;

    // Build clickable annotation chips with distinct colors
    els.annotationChips.innerHTML = '';
    if (annCount === 0) {
      const span = document.createElement('span');
      span.className = 'window-readout';
      span.style.marginLeft = '0';
      span.textContent = 'No annotations in recording';
      els.annotationChips.appendChild(span);
    } else {
      rec.annotations.forEach((ann, annIdx) => {
        const colors = getAnnotationColors(annIdx);
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ann-chip';
        chip.dataset.annId = String(ann.id);
        chip.dataset.annIdx = String(annIdx);
        chip.style.setProperty('--ann-bg', colors.pillBg);
        chip.style.setProperty('--ann-border', colors.stroke);
        chip.style.setProperty('--ann-color', colors.text);
        chip.style.setProperty('--ann-solid', colors.solid);
        chip.title = `Zoom to ${ann.label} (${ann.start.toFixed(2)}s – ${ann.end.toFixed(2)}s)`;
        chip.innerHTML = `<span class="ann-dot" style="opacity:1;background:${colors.solid}"></span><span>${escapeHtml(ann.label)}</span><span style="opacity:0.75">${ann.start.toFixed(2)}s – ${ann.end.toFixed(2)}s</span>`;
        chip.addEventListener('click', () => {
          setZoomWindow(ann.start, ann.end);
        });
        els.annotationChips.appendChild(chip);
      });
    }
  }

  function updateAnnotationChipsColors() {
    document.querySelectorAll('#annotationChips .ann-chip').forEach((chip) => {
      const annIdx = Number(chip.dataset.annIdx);
      const colors = getAnnotationColors(annIdx);
      chip.style.setProperty('--ann-bg', colors.pillBg);
      chip.style.setProperty('--ann-border', colors.stroke);
      chip.style.setProperty('--ann-color', colors.text);
      chip.style.setProperty('--ann-solid', colors.solid);
      const dot = chip.querySelector('.ann-dot');
      if (dot) dot.style.background = colors.solid;
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildChannelCards() {
    els.channelsGrid.innerHTML = '';
    state.channelCards = [];

    state.recording.channels.forEach((ch, idx) => {
      const card = document.createElement('section');
      card.className = 'channel-card';

      const header = document.createElement('div');
      header.className = 'channel-header';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'channel-title-group';

      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'channel-badge';
      badge.textContent = ch.name;
      badge.title = `Minimize ${ch.name}`;
      badge.setAttribute('aria-expanded', 'true');
      badge.addEventListener('click', () => {
        const isMin = state.minimizedChannels.has(idx);
        if (isMin) {
          state.minimizedChannels.delete(idx);
          card.classList.remove('minimized');
          badge.setAttribute('aria-expanded', 'true');
          badge.title = `Minimize ${ch.name}`;
          resizeCanvas(cardObj.canvas);
          renderChannel(idx);
        } else {
          state.minimizedChannels.add(idx);
          card.classList.add('minimized');
          badge.setAttribute('aria-expanded', 'false');
          badge.title = `Expand ${ch.name}`;
        }
      });

      const sensorLetters = ['A', 'B', 'C', 'D'];
      const subtitle = document.createElement('span');
      subtitle.className = 'channel-subtitle';
      subtitle.textContent = `Sensor ${sensorLetters[idx] || String.fromCharCode(65 + idx)}`;

      titleGroup.appendChild(badge);
      titleGroup.appendChild(subtitle);

      const compareReadout = document.createElement('div');
      compareReadout.className = 'compare-hover-readout';

      const rightGroup = document.createElement('div');
      rightGroup.className = 'channel-right';

      const statsEl = document.createElement('span');
      statsEl.className = 'channel-stats';

      // Audio playback + Gain controls
      const initialGain = state.channelGains.has(idx) ? state.channelGains.get(idx) : 3.0;
      state.channelGains.set(idx, initialGain);

      const audioControls = document.createElement('div');
      audioControls.className = 'audio-controls';

      const gainWrap = document.createElement('label');
      gainWrap.className = 'gain-control';
      gainWrap.title = 'Amplify audio playback gain';

      const gainIcon = document.createElement('span');
      gainIcon.textContent = 'Gain';

      const gainSlider = document.createElement('input');
      gainSlider.type = 'range';
      gainSlider.className = 'gain-slider';
      gainSlider.min = '1';
      gainSlider.max = '20';
      gainSlider.step = '0.5';
      gainSlider.value = String(initialGain);
      gainSlider.setAttribute('aria-label', `${ch.name} playback gain`);

      const gainValueEl = document.createElement('span');
      gainValueEl.className = 'gain-value';
      gainValueEl.textContent = `${initialGain.toFixed(1)}×`;

      gainSlider.addEventListener('input', () => {
        const val = parseFloat(gainSlider.value);
        state.channelGains.set(idx, val);
        gainValueEl.textContent = `${val.toFixed(1)}×`;
        if (state.playback && state.playback.channelIdx === idx && state.playback.gainNode) {
          state.playback.gainNode.gain.setTargetAtTime(val, state.playback.ctx.currentTime, 0.02);
        }
      });

      gainWrap.appendChild(gainIcon);
      gainWrap.appendChild(gainSlider);
      gainWrap.appendChild(gainValueEl);

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'play-btn';
      playBtn.innerHTML = '<span>▶</span><span>Play</span>';
      playBtn.title = 'Listen to the visible segment on this channel';
      playBtn.addEventListener('click', () => togglePlayback(idx));

      audioControls.appendChild(gainWrap);
      audioControls.appendChild(playBtn);

      const scaleBtn = document.createElement('button');
      scaleBtn.type = 'button';
      scaleBtn.className = 'scale-btn scale-toggle-btn';
      scaleBtn.textContent = 'Autoscale';
      scaleBtn.title = 'Toggle vertical autoscale to the visible range';
      scaleBtn.addEventListener('click', () => {
        if (state.scaledChannels.has(idx)) {
          state.scaledChannels.delete(idx);
          scaleBtn.classList.remove('active');
        } else {
          state.scaledChannels.add(idx);
          scaleBtn.classList.add('active');
        }
        renderChannel(idx);
      });

      const analyticsBtn = document.createElement('button');
      analyticsBtn.type = 'button';
      analyticsBtn.className = 'analytics-btn';
      analyticsBtn.textContent = 'Show Stats';
      analyticsBtn.title = 'Show or hide signal statistics for this channel';
      analyticsBtn.addEventListener('click', () => {
        if (state.openAnalyticsChannels.has(idx)) {
          state.openAnalyticsChannels.delete(idx);
          analyticsBtn.classList.remove('active');
          analyticsBtn.textContent = 'Show Stats';
          analyticsDrawer.classList.add('hidden');
        } else {
          state.openAnalyticsChannels.add(idx);
          analyticsBtn.classList.add('active');
          analyticsBtn.textContent = 'Hide Stats';
          analyticsDrawer.classList.remove('hidden');
          cardObj.lastAnalyticsKey = null;
          updateChannelAnalytics(idx);
        }
      });

      rightGroup.appendChild(statsEl);
      rightGroup.appendChild(audioControls);
      rightGroup.appendChild(scaleBtn);
      rightGroup.appendChild(analyticsBtn);

      const leftWrap = document.createElement('div');
      leftWrap.className = 'channel-left';
      leftWrap.appendChild(titleGroup);
      leftWrap.appendChild(compareReadout);

      header.appendChild(leftWrap);
      header.appendChild(rightGroup);

      const scrubBar = document.createElement('div');
      scrubBar.className = 'audio-scrub-bar hidden';

      const scrubCurrentEl = document.createElement('span');
      scrubCurrentEl.className = 'scrub-time';
      scrubCurrentEl.textContent = '0.00 s';

      const scrubSlider = document.createElement('input');
      scrubSlider.type = 'range';
      scrubSlider.className = 'audio-scrub-slider';
      scrubSlider.min = '0';
      scrubSlider.max = '1000';
      scrubSlider.step = '1';
      scrubSlider.value = '0';
      scrubSlider.setAttribute('aria-label', `${ch.name} audio playback position`);

      const scrubEndEl = document.createElement('span');
      scrubEndEl.className = 'scrub-time scrub-time-end';
      scrubEndEl.textContent = '0.00 s';

      let lastSeekAt = 0;
      const handleScrubInput = () => {
        const pb = state.playback;
        if (!pb || pb.channelIdx !== idx) return;
        pb.isScrubbing = true;
        const frac = Number(scrubSlider.value) / 1000;
        const targetSec = pb.startSec + frac * Math.max(1e-6, pb.endSec - pb.startSec);
        pb.currentSec = targetSec;
        scrubCurrentEl.textContent = formatTime(targetSec);
        renderAll();
        const now = performance.now();
        if (now - lastSeekAt > 90) {
          lastSeekAt = now;
          seekPlayback(pb, targetSec);
        }
      };

      const finishScrub = () => {
        const pb = state.playback;
        if (!pb || pb.channelIdx !== idx || !pb.isScrubbing) return;
        const frac = Number(scrubSlider.value) / 1000;
        const targetSec = pb.startSec + frac * Math.max(1e-6, pb.endSec - pb.startSec);
        pb.isScrubbing = false;
        seekPlayback(pb, targetSec);
      };

      scrubSlider.addEventListener('pointerdown', () => {
        if (state.playback && state.playback.channelIdx === idx) {
          state.playback.isScrubbing = true;
        }
      });
      scrubSlider.addEventListener('input', handleScrubInput);
      scrubSlider.addEventListener('change', finishScrub);
      window.addEventListener('pointerup', finishScrub);

      scrubBar.appendChild(scrubCurrentEl);
      scrubBar.appendChild(scrubSlider);
      scrubBar.appendChild(scrubEndEl);

      const plotCol = document.createElement('div');
      plotCol.className = 'channel-plot-col';

      const canvasWrap = document.createElement('div');
      canvasWrap.className = 'channel-canvas-wrap';

      const canvas = document.createElement('canvas');
      canvas.className = 'channel-canvas';

      const footerRow = document.createElement('div');
      footerRow.className = 'channel-footer-row';

      const overlayLegend = document.createElement('div');
      overlayLegend.className = 'channel-overlay-legend hidden';

      const overlayLegendInner = document.createElement('span');
      overlayLegendInner.className = 'channel-overlay-legend-inner';
      overlayLegendInner.innerHTML =
        '<span class="legend-item"><span class="legend-dot legend-raw"></span>Raw (DC-centered &amp; scaled)</span>' +
        '<span class="legend-item"><span class="legend-dot legend-dsp"></span>DSP Filtered</span>';
      overlayLegend.appendChild(overlayLegendInner);

      const hoverAnnBar = document.createElement('div');
      hoverAnnBar.className = 'hover-annotation-bar';

      const tooltip = document.createElement('div');
      tooltip.className = 'hover-tooltip';

      canvasWrap.appendChild(canvas);
      footerRow.appendChild(overlayLegend);
      footerRow.appendChild(hoverAnnBar);
      footerRow.appendChild(tooltip);
      plotCol.appendChild(canvasWrap);
      plotCol.appendChild(footerRow);

      // Expandable Analytics Drawer
      const analyticsDrawer = document.createElement('div');
      analyticsDrawer.className = 'analytics-drawer hidden';

      const analyticsHead = document.createElement('div');
      analyticsHead.className = 'analytics-drawer-head';

      const analyticsTitleGroup = document.createElement('div');
      analyticsTitleGroup.className = 'analytics-title-group';

      const analyticsTitle = document.createElement('span');
      analyticsTitle.className = 'analytics-drawer-title';
      analyticsTitle.textContent = 'Basic Signal Statistics';

      const analyticsWarning = document.createElement('div');
      analyticsWarning.className = 'analytics-warning hidden';
      analyticsWarning.setAttribute('role', 'alert');

      analyticsTitleGroup.appendChild(analyticsTitle);
      analyticsTitleGroup.appendChild(analyticsWarning);

      const analyticsRangeNote = document.createElement('span');
      analyticsRangeNote.className = 'analytics-range-note';

      analyticsHead.appendChild(analyticsTitleGroup);
      analyticsHead.appendChild(analyticsRangeNote);

      const analyticsStatsWrap = document.createElement('div');
      analyticsStatsWrap.className = 'analytics-stats-wrap';

      analyticsDrawer.appendChild(analyticsHead);
      analyticsDrawer.appendChild(analyticsStatsWrap);

      card.appendChild(header);
      card.appendChild(scrubBar);
      card.appendChild(plotCol);
      card.appendChild(analyticsDrawer);
      els.channelsGrid.appendChild(card);

      const cardObj = {
        card,
        canvas,
        canvasWrap,
        footerRow,
        overlayLegend,
        overlayLegendInner,
        hoverAnnBar,
        lastHoverAnnKey: '',
        statsEl,
        tooltip,
        compareReadout,
        playBtn,
        scrubBar,
        scrubSlider,
        scrubCurrentEl,
        scrubEndEl,
        analyticsDrawer,
        analyticsRangeNote,
        analyticsStatsWrap,
        analyticsWarning,
        lastAnalyticsKey: null,
        idx,
      };
      state.channelCards.push(cardObj);

      attachCanvasInteractions(cardObj);
    });
  }

  function buildMetadataPanel() {
    const rec = state.recording;
    const blocks = [
      { label: 'File Name', value: rec.fileName },
      { label: 'Sample Rate', value: `${rec.sampleRate.toLocaleString()} Hz` },
      { label: 'Samples per Channel', value: rec.sampleCount.toLocaleString() },
      { label: 'Recording Duration', value: `${rec.duration.toFixed(3)} seconds` },
      { label: 'Channel Names', value: rec.channels.map((c) => c.name).join(', ') },
      {
        label: 'Annotations',
        value: rec.annotations.length
          ? rec.annotations.map((a) => `${a.label} (${a.start.toFixed(2)}s – ${a.end.toFixed(2)}s)`).join('; ')
          : 'None',
      },
      { label: 'Archive Arrays', value: rec.arrayKeys.join(', ') },
    ];

    rec.extraMetadata.forEach((m) => {
      blocks.push({
        label: `Extra: ${m.key} (${m.descr} ${m.shape})`,
        value: m.preview || '—',
      });
    });

    els.metadataBody.innerHTML = blocks
      .map(
        (b) => `
        <div class="meta-block">
          <div class="meta-block-label">${escapeHtml(b.label)}</div>
          <div class="meta-block-val">${escapeHtml(b.value)}</div>
        </div>`
      )
      .join('');
  }

  function syncControlStates() {
    document.querySelectorAll('[data-signal-mode]').forEach((btn) => {
      const active = btn.dataset.signalMode === state.signalMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    document.querySelectorAll('[data-view-mode]').forEach((btn) => {
      const active = btn.dataset.viewMode === state.viewMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    document.querySelectorAll('[data-freq-max]').forEach((btn) => {
      const val = btn.dataset.freqMax === 'full' ? 'full' : Number(btn.dataset.freqMax);
      const active = val === state.freqMax;
      btn.classList.toggle('active', active);
    });

    els.freqRangeGroup.classList.toggle('hidden', state.viewMode !== 'spectrogram');
    const activeLayoutMode = state.compareMode ? 'compare' : 'analyze';
    document.querySelectorAll('[data-layout-mode]').forEach((btn) => {
      const active = btn.dataset.layoutMode === activeLayoutMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    els.compareHeaderBar.classList.toggle('hidden', !state.compareMode);
    els.compareScaleIndBtn.classList.toggle('active', state.compareScaleMode === 'individual');
    els.compareScaleAllBtn.classList.toggle('active', state.compareScaleMode === 'all');
    els.channelsGrid.classList.toggle('compare-mode', state.compareMode);
    els.toggleAnnotationsBtn.classList.toggle('active', state.showAnnotations);
    els.toggleAnnotationsBtn.setAttribute('aria-pressed', String(state.showAnnotations));
    els.toggleAnnotationsBtn.setAttribute('aria-expanded', String(state.showAnnotations));
    els.toggleAnnotationsBtn.title = state.showAnnotations
      ? 'Hide annotations and minimize window'
      : 'Show annotations and expand window';
    els.annotationsPanel.classList.toggle('annotations-off', !state.showAnnotations);
    els.annotationsPanel.classList.toggle('minimized', !state.showAnnotations);
    updateToolbarFit();
  }

  function updateToolbarFit() {
    const row = els.toolbarPrimaryRow;
    const toolbar = els.viewerToolbarWindow;
    if (!row || !toolbar || els.activeViewer.classList.contains('hidden')) return;

    const cs = window.getComputedStyle(toolbar);
    const padX = parseFloat(cs.paddingLeft || '0') + parseFloat(cs.paddingRight || '0');
    const availW = toolbar.clientWidth - padX;
    if (availW <= 0) return;

    const rowCs = window.getComputedStyle(row);
    const gap = parseFloat(rowCs.columnGap || rowCs.gap || '10') || 10;
    const groups = Array.from(row.children);
    const fits = () => {
      const total =
        groups.reduce((acc, el) => acc + el.getBoundingClientRect().width, 0) +
        Math.max(0, groups.length - 1) * gap;
      return total <= availW - 1;
    };

    const applyGridCenter = () => {
      if (groups.length < 3) return;
      const leftW = groups[0].getBoundingClientRect().width;
      const midW = groups[1].getBoundingClientRect().width;
      const rightW = groups[2].getBoundingClientRect().width;
      if (2 * Math.max(leftW, rightW) + midW + 2 * gap <= availW - 1) {
        row.classList.add('is-grid-centered');
      }
    };

    row.classList.remove('is-grid-centered', 'compact-mode-icons', 'compact-labels-hidden', 'compact-view-icons');
    if (fits()) {
      applyGridCenter();
      return;
    }

    row.classList.add('compact-mode-icons');
    if (fits()) {
      applyGridCenter();
      return;
    }

    row.classList.add('compact-labels-hidden');
    if (fits()) {
      applyGridCenter();
      return;
    }

    row.classList.add('compact-view-icons');
    applyGridCenter();
  }

  function setZoomWindow(startSec, endSec) {
    if (!state.recording) return;
    const dur = state.recording.duration;
    const minSpan = Math.min(dur, 0.25);
    let s = Math.max(0, startSec);
    let e = Math.min(dur, endSec);
    if (e - s < minSpan) {
      const mid = (s + e) / 2;
      s = Math.max(0, mid - minSpan / 2);
      e = Math.min(dur, s + minSpan);
      s = Math.max(0, e - minSpan);
    }
    state.viewStartSec = s;
    state.viewEndSec = e;
    state.specCache.clear();
    renderAll();
  }

  function resizeCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  }

  function resizeAllCanvases() {
    if (!state.recording) return;
    updateToolbarFit();
    resizeCanvas(els.overviewCanvas);
    state.channelCards.forEach((c) => resizeCanvas(c.canvas));
  }

  function renderAll() {
    if (!state.recording) return;
    // Highlight annotation chip if viewport is currently focused on that annotation
    if (state.recording.annotations.length > 0) {
      document.querySelectorAll('#annotationChips .ann-chip').forEach((chip) => {
        const id = Number(chip.dataset.annId);
        const ann = state.recording.annotations.find((a) => a.id === id);
        if (!ann) return;
        chip.classList.toggle('active', isViewWithinAnnotation(ann, state.recording.duration));
      });
    }
    computeSharedCompareStats();
    renderOverview();
    renderHoverSyncedViews();
  }

  function renderHoverSyncedViews() {
    state.channelCards.forEach((c) => renderChannel(c.idx));
    syncHoverAnnotationContainer(
      els.compareHoverAnn,
      state,
      'lastCompareHoverAnnKey',
      state.recording,
      state.compareMode && state.hoverChannelIdx !== null,
      state.compareMode
    );
  }

  function computeSharedCompareStats() {
    state.sharedCompareStats = null;
    if (!state.recording || !state.compareMode || state.compareScaleMode !== 'all') return;

    const rec = state.recording;
    const sr = rec.sampleRate;
    const startIdx = Math.max(0, Math.floor(state.viewStartSec * sr));
    const endIdx = Math.min(rec.sampleCount, Math.ceil(state.viewEndSec * sr));

    let maxRawPeak = 1e-6;
    let maxDspPeak = 1e-6;
    const rawSegs = [];
    const dspSegs = [];

    for (let i = 0; i < rec.channels.length; i++) {
      const ch = rec.channels[i];
      const cs = state.channelStats[i];
      if (ch.raw && cs.rawStats) {
        const seg = window.SignalDsp.computeSegmentStats(ch.raw, cs.rawStats, startIdx, endIdx);
        rawSegs[i] = seg;
        if (seg.peakAbsCentered > maxRawPeak) maxRawPeak = seg.peakAbsCentered;
      }
      if (ch.dsp && cs.dspStats) {
        const seg = window.SignalDsp.computeSegmentStats(ch.dsp, cs.dspStats, startIdx, endIdx);
        dspSegs[i] = seg;
        const pk = Math.max(Math.abs(seg.min), Math.abs(seg.max));
        if (pk > maxDspPeak) maxDspPeak = pk;
      }
    }

    state.sharedCompareStats = { maxRawPeak, maxDspPeak, rawSegs, dspSegs };
  }

  /* ------------------------------------------------------------------------
     Overview Timeline Scrubber
     ------------------------------------------------------------------------ */
  function renderOverview() {
    const canvas = els.overviewCanvas;
    resizeCanvas(canvas);
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = getCssVar('--bg-canvas');
    ctx.fillRect(0, 0, w, h);

    const rec = state.recording;
    const ch0 = rec.channels[0];
    const stats0 = state.channelStats[0];
    const dur = rec.duration || 1;

    // Annotation bands on overview (distinct color per annotation, shaded ranges only)
    if (state.showAnnotations) {
      rec.annotations.forEach((ann, annIdx) => {
        const colors = getAnnotationColors(annIdx);
        ctx.fillStyle = colors.fill;
        const x0 = (ann.start / dur) * w;
        const x1 = Math.max(x0 + 2, (ann.end / dur) * w);
        ctx.fillRect(x0, 0, x1 - x0, h);
      });
    }

    // Mini waveform preview of CH 0
    const useDsp = state.signalMode !== 'raw' && ch0.dsp;
    const samples = useDsp ? ch0.dsp : ch0.raw;
    const stats = useDsp ? stats0.dspStats : stats0.rawStats;
    if (samples && stats) {
      const cols = Math.max(10, Math.floor(w));
      const mins = new Float32Array(cols);
      const maxs = new Float32Array(cols);
      window.SignalDsp.sampleEnvelope(samples, stats, 0, samples.length, cols, mins, maxs);

      ctx.fillStyle = useDsp ? getCssVar('--signal-dsp') : getCssVar('--signal-raw');
      ctx.globalAlpha = 0.42;
      const mid = h / 2;
      const scale = (h * 0.42) / stats.peakAbsCentered;
      for (let x = 0; x < cols; x++) {
        const yTop = mid - (maxs[x] - stats.mean) * scale;
        const yBot = mid - (mins[x] - stats.mean) * scale;
        ctx.fillRect(x, Math.min(yTop, yBot), 1, Math.max(1, Math.abs(yBot - yTop)));
      }
      ctx.globalAlpha = 1;
    }

    // Dim outside viewport + draw viewport bracket
    const vx0 = (state.viewStartSec / dur) * w;
    const vx1 = (state.viewEndSec / dur) * w;
    const cfg = THEME_CONFIG[state.theme] || THEME_CONFIG.light;
    ctx.fillStyle = cfg.isDark ? 'rgba(10, 15, 22, 0.58)' : 'rgba(226, 232, 240, 0.55)';
    ctx.fillRect(0, 0, vx0, h);
    ctx.fillRect(vx1, 0, w - vx1, h);

    ctx.strokeStyle = getCssVar('--brand-teal');
    ctx.lineWidth = 2;
    ctx.strokeRect(vx0 + 1, 1, Math.max(4, vx1 - vx0 - 2), h - 2);

    // Live audio playhead on overview
    if (state.playback && Number.isFinite(state.playback.currentSec)) {
      const px = (state.playback.currentSec / dur) * w;
      ctx.strokeStyle = getCssVar('--brand-gold');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }

    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     Channel Rendering (Time Domain & Spectrogram)
     ------------------------------------------------------------------------ */
  function renderChannel(idx) {
    const cardObj = state.channelCards[idx];
    if (!cardObj) return;
    const { canvas, statsEl, tooltip } = cardObj;
    resizeCanvas(canvas);

    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const plotW = Math.max(40, w - PAD.left - PAD.right);
    const plotH = Math.max(40, h - PAD.top - PAD.bottom);

    const rec = state.recording;
    const ch = rec.channels[idx];
    const chStats = state.channelStats[idx];
    const sr = rec.sampleRate;
    const startIdx = Math.max(0, Math.floor(state.viewStartSec * sr));
    const endIdx = Math.min(rec.sampleCount, Math.ceil(state.viewEndSec * sr));
    const scaleMode = state.compareMode
      ? state.compareScaleMode
      : (state.scaledChannels.has(idx) ? 'individual' : 'none');

    let activeRawStats = chStats.rawStats;
    let activeDspStats = chStats.dspStats;
    if (scaleMode === 'individual') {
      if (ch.raw) activeRawStats = window.SignalDsp.computeSegmentStats(ch.raw, chStats.rawStats, startIdx, endIdx);
      if (ch.dsp) activeDspStats = window.SignalDsp.computeSegmentStats(ch.dsp, chStats.dspStats, startIdx, endIdx);
    } else if (scaleMode === 'all' && state.sharedCompareStats) {
      const sh = state.sharedCompareStats;
      if (ch.raw && sh.rawSegs[idx]) {
        activeRawStats = {
          min: sh.rawSegs[idx].mean - sh.maxRawPeak,
          max: sh.rawSegs[idx].mean + sh.maxRawPeak,
          mean: sh.rawSegs[idx].mean,
          peakAbsCentered: sh.maxRawPeak,
        };
      }
      if (ch.dsp && sh.dspSegs[idx]) {
        activeDspStats = {
          min: -sh.maxDspPeak,
          max: sh.maxDspPeak,
          mean: 0,
          peakAbsCentered: sh.maxDspPeak,
        };
      }
    }

    // Update header signal-mode label next to playback controls
    const signalModeLabels = { raw: 'Raw', dsp: 'DSP', overlay: 'Overlay' };
    statsEl.textContent = signalModeLabels[state.signalMode] || '';

    if (state.viewMode === 'time') {
      drawTimeDomainChannel(ctx, w, h, plotW, plotH, rec, ch, chStats, activeRawStats, activeDspStats);
    } else {
      drawSpectrogramChannel(ctx, w, h, plotW, plotH, rec, ch, idx, scaleMode);
    }

    // Selection drag-zoom box
    if (state.dragZoom && state.dragZoom.channelIdx === idx) {
      const xA = Math.max(PAD.left, Math.min(PAD.left + plotW, state.dragZoom.startX));
      const xB = Math.max(PAD.left, Math.min(PAD.left + plotW, state.dragZoom.currentX));
      const rx = Math.min(xA, xB);
      const rw = Math.abs(xB - xA);
      if (rw > 2) {
        ctx.fillStyle = getCssVar('--selection-fill');
        ctx.fillRect(rx, PAD.top, rw, plotH);
        ctx.strokeStyle = getCssVar('--selection-stroke');
        ctx.lineWidth = 1.5;
        ctx.strokeRect(rx, PAD.top, rw, plotH);
      }
    }

    // Synchronized crosshair across all channels
    if (
      state.hoverSec !== null &&
      state.hoverSec >= state.viewStartSec &&
      state.hoverSec <= state.viewEndSec
    ) {
      const span = Math.max(1e-6, state.viewEndSec - state.viewStartSec);
      const cx = PAD.left + ((state.hoverSec - state.viewStartSec) / span) * plotW;
      ctx.strokeStyle = getCssVar('--crosshair');
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(cx, PAD.top);
      ctx.lineTo(cx, PAD.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Live audio playhead line + draggable handle
    if (
      state.playback &&
      state.playback.currentSec >= state.viewStartSec &&
      state.playback.currentSec <= state.viewEndSec
    ) {
      const span = Math.max(1e-6, state.viewEndSec - state.viewStartSec);
      const px = PAD.left + ((state.playback.currentSec - state.viewStartSec) / span) * plotW;
      const playColor = state.playback.channelIdx === idx ? getCssVar('--brand-teal') : getCssVar('--brand-gold');
      ctx.strokeStyle = playColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, PAD.top);
      ctx.lineTo(px, PAD.top + plotH);
      ctx.stroke();

      // Grab handle at top of playhead
      ctx.fillStyle = playColor;
      ctx.beginPath();
      ctx.arc(px, PAD.top + 5, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Tooltip readout, hover annotation label, and inline overlay key for this channel
    updateChannelTooltip(cardObj, ch, chStats, idx);
    updateHoverAnnotationBar(cardObj, rec, idx);
    updateChannelOverlayLegend(cardObj);

    // Refresh analytics stats if this channel's analytics drawer is open
    if (state.openAnalyticsChannels.has(idx)) {
      updateChannelAnalytics(idx);
    }

    ctx.restore();
  }

  function formatStatNum(val, isRaw) {
    if (!Number.isFinite(val)) return '—';
    if (isRaw) return Math.abs(val) >= 100 ? val.toFixed(1) : val.toFixed(2);
    const abs = Math.abs(val);
    if (abs === 0) return '0.0000';
    if (abs < 0.01) return val.toFixed(5);
    if (abs < 1) return val.toFixed(4);
    return val.toFixed(3);
  }

  function renderStatGroupHtml(title, dotColor, stats, isRaw) {
    if (!stats) return '';
    const items = [
      {
        label: 'Mean',
        value: formatStatNum(stats.mean, isRaw),
        desc: 'Average signal level in this window (baseline offset).',
        formula: 'μ = (1/N) Σ xᵢ',
      },
      {
        label: 'RMS',
        value: formatStatNum(stats.rms, isRaw),
        desc: isRaw
          ? 'Average signal strength or loudness after removing the sensor baseline.'
          : 'Average signal strength or loudness over the selected window.',
        formula: isRaw ? '√[(1/N) Σ (xᵢ − μ)²]' : '√[(1/N) Σ xᵢ²]',
      },
      {
        label: 'Std. Dev',
        value: formatStatNum(stats.std, isRaw),
        desc: 'How widely the signal fluctuates around its average level.',
        formula: 'σ = √[(1/N) Σ (xᵢ − μ)²]',
      },
      {
        label: 'Min',
        value: formatStatNum(stats.min, isRaw),
        desc: 'Lowest value reached in this time window.',
        formula: 'min(xᵢ)',
      },
      {
        label: 'Max',
        value: formatStatNum(stats.max, isRaw),
        desc: 'Highest value reached in this time window.',
        formula: 'max(xᵢ)',
      },
      {
        label: 'Peak-to-Peak',
        value: formatStatNum(stats.peakToPeak, isRaw),
        desc: 'Total height from the lowest dip to the highest peak.',
        formula: 'Max − Min',
      },
      {
        label: 'Zero-Cross Rate',
        value: `${stats.zcrHz.toFixed(1)} Hz`,
        desc: 'How many times per second the signal crosses its center line (tracks pitch & noisiness).',
        formula: 'crossings / (2 · Δt)',
      },
      {
        label: 'Crest Factor',
        value: stats.crestFactor.toFixed(2),
        desc: 'How spiky the sound is compared to its average loudness (higher for coughs or taps).',
        formula: 'Peak / RMS',
      },
    ];

    return `
      <div class="stats-signal-block">
        <div class="stats-signal-heading">
          <span class="stats-signal-dot" style="background:${dotColor}"></span>
          <span>${escapeHtml(title)}</span>
        </div>
        <div class="stats-grid">
          ${items
            .map(
              (it) => `
              <div class="stat-card" tabindex="0">
                <div class="stat-label">${escapeHtml(it.label)}</div>
                <div class="stat-value">${escapeHtml(it.value)}</div>
                <div class="stat-popover" role="tooltip">
                  <div class="stat-pop-desc">${escapeHtml(it.desc)}</div>
                  <div class="stat-pop-formula">${escapeHtml(it.formula)}</div>
                </div>
              </div>`
            )
            .join('')}
        </div>
      </div>
    `;
  }

  function updateChannelAnalytics(idx) {
    const cardObj = state.channelCards[idx];
    if (!cardObj || !state.recording) return;
    const rec = state.recording;
    const ch = rec.channels[idx];
    const sr = rec.sampleRate;
    const startIdx = Math.max(0, Math.floor(state.viewStartSec * sr));
    const endIdx = Math.min(rec.sampleCount, Math.ceil(state.viewEndSec * sr));
    const key = `${idx}:${state.signalMode}:${startIdx}:${endIdx}`;
    if (cardObj.lastAnalyticsKey === key) return;
    cardObj.lastAnalyticsKey = key;

    const spanSec = Math.max(0, state.viewEndSec - state.viewStartSec);
    cardObj.analyticsRangeNote.textContent = `Highlighted Range: ${formatTime(state.viewStartSec)} – ${formatTime(state.viewEndSec)} (${spanSec.toFixed(2)} s · ${(endIdx - startIdx).toLocaleString()} samples)`;

    let html = '';
    if ((state.signalMode === 'raw' || state.signalMode === 'overlay') && ch.raw) {
      const rawStats = window.SignalDsp.computeDetailedStats(ch.raw, startIdx, endIdx, sr, false);
      const rawColor = state.signalMode === 'overlay' ? getCssVar('--swatch-raw-overlay') : getCssVar('--signal-raw');
      html += renderStatGroupHtml('Raw Signal (ADC Counts)', rawColor, rawStats, true);
    }
    if ((state.signalMode === 'dsp' || state.signalMode === 'overlay') && ch.dsp) {
      const dspStats = window.SignalDsp.computeDetailedStats(ch.dsp, startIdx, endIdx, sr, true);
      const dspColor = state.signalMode === 'overlay' ? getCssVar('--swatch-dsp-overlay') : getCssVar('--signal-dsp');
      html += renderStatGroupHtml('DSP Filtered Signal', dspColor, dspStats, false);
    }

    cardObj.analyticsStatsWrap.innerHTML = html;
    cardObj.analyticsStatsWrap.querySelectorAll('.stat-card').forEach((sc) => {
      sc.addEventListener('mouseenter', () => {
        const rect = sc.getBoundingClientRect();
        sc.classList.toggle('popover-align-right', rect.left + 250 > window.innerWidth - 16);
      });
    });

    // Live unannotated-time warning next to "Basic Signal Statistics"
    const cov = window.SignalDsp.checkAnnotationCoverage(
      rec.annotations,
      state.viewStartSec,
      state.viewEndSec
    );
    if (cov.hasUnannotated) {
      cardObj.analyticsWarning.innerHTML = `
        <svg class="danger-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-label="Danger">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
          <line x1="12" y1="9" x2="12" y2="13"></line>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
        <span>Selected range contains unannotated data</span>
      `;
      cardObj.analyticsWarning.classList.remove('hidden');
    } else {
      cardObj.analyticsWarning.classList.add('hidden');
      cardObj.analyticsWarning.innerHTML = '';
    }
  }

  function drawTimeAxesAndGrid(ctx, plotW, plotH, yTicks) {
    const gridColor = getCssVar('--grid-line');
    const textMuted = getCssVar('--text-muted');
    const span = Math.max(1e-6, state.viewEndSec - state.viewStartSec);

    ctx.font = '500 11px Inter, sans-serif';

    // Horizontal grid & Y labels
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    yTicks.forEach((tk) => {
      const y = PAD.top + tk.normY * plotH;
      ctx.strokeStyle = tk.isZero ? getCssVar('--zero-line') : gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD.left, y);
      ctx.lineTo(PAD.left + plotW, y);
      ctx.stroke();

      ctx.fillStyle = textMuted;
      ctx.fillText(tk.label, PAD.left - 8, y);
    });

    // Vertical grid & Time labels
    const tickCount = Math.max(3, Math.min(10, Math.floor(plotW / 110)));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= tickCount; i++) {
      const u = i / tickCount;
      const x = PAD.left + u * plotW;
      const t = state.viewStartSec + u * span;

      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, PAD.top);
      ctx.lineTo(x, PAD.top + plotH);
      ctx.stroke();

      ctx.fillStyle = textMuted;
      if (i === 0) ctx.textAlign = 'left';
      else if (i === tickCount) ctx.textAlign = 'right';
      else ctx.textAlign = 'center';
      ctx.fillText(formatAxisTime(t, span), x, PAD.top + plotH + 7);
    }
  }

  function drawAnnotationBands(ctx, plotW, plotH, rec, compactBadgesOnly) {
    if (!state.showAnnotations || !rec.annotations.length) return;
    const span = Math.max(1e-6, state.viewEndSec - state.viewStartSec);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();

    rec.annotations.forEach((ann, annIdx) => {
      if (ann.end < state.viewStartSec || ann.start > state.viewEndSec) return;
      const colors = getAnnotationColors(annIdx);
      const xStart = PAD.left + ((ann.start - state.viewStartSec) / span) * plotW;
      const xEnd = PAD.left + ((ann.end - state.viewStartSec) / span) * plotW;
      const cx0 = Math.max(PAD.left, xStart);
      const cx1 = Math.min(PAD.left + plotW, xEnd);
      const bandW = Math.max(2, cx1 - cx0);

      if (!compactBadgesOnly) {
        ctx.fillStyle = colors.fill;
        ctx.fillRect(cx0, PAD.top, bandW, plotH);
      } else {
        // Subtle top band in spectrogram so spectrogram colors stay pure
        ctx.fillStyle = colors.fill;
        ctx.fillRect(cx0, PAD.top, bandW, 24);
      }
    });

    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawWaveformSeries(ctx, plotW, plotH, samples, stats, startIdx, endIdx, yMin, yMax, color, alpha) {
    const cols = Math.max(4, Math.floor(plotW));
    const mins = new Float32Array(cols);
    const maxs = new Float32Array(cols);
    window.SignalDsp.sampleEnvelope(samples, stats, startIdx, endIdx, cols, mins, maxs);

    const range = Math.max(1e-6, yMax - yMin);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();

    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.25;

    const samplesPerCol = (endIdx - startIdx) / cols;
    if (samplesPerCol <= 1.6) {
      // Smooth connected line when deeply zoomed in
      ctx.beginPath();
      for (let px = 0; px < cols; px++) {
        const val = (mins[px] + maxs[px]) * 0.5;
        const norm = (val - yMin) / range;
        const y = PAD.top + (1 - norm) * plotH;
        const x = PAD.left + px;
        if (px === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    } else {
      // Crisp envelope vertical bars + subtle continuous ridge
      for (let px = 0; px < cols; px++) {
        const nMax = (maxs[px] - yMin) / range;
        const nMin = (mins[px] - yMin) / range;
        const yTop = PAD.top + (1 - nMax) * plotH;
        const yBot = PAD.top + (1 - nMin) * plotH;
        const rectH = Math.max(1.2, yBot - yTop);
        ctx.fillRect(PAD.left + px, yTop, 1.15, rectH);
      }
    }

    ctx.restore();
  }

  function formatAmplitudeTick(val) {
    const abs = Math.abs(val);
    const sign = val >= 0 ? '+' : '-';
    if (abs === 0) return '0.00';
    if (abs < 0.01) return `${sign}${abs.toFixed(4)}`;
    if (abs < 0.1) return `${sign}${abs.toFixed(3)}`;
    return `${sign}${abs.toFixed(2)}`;
  }

  function drawTimeDomainChannel(ctx, w, h, plotW, plotH, rec, ch, chStats, activeRawStats, activeDspStats) {
    const sr = rec.sampleRate;
    const startIdx = Math.max(0, Math.floor(state.viewStartSec * sr));
    const endIdx = Math.min(rec.sampleCount, Math.ceil(state.viewEndSec * sr));

    // Determine Y range & ticks
    let yTicks = [];
    if (state.signalMode === 'raw' && ch.raw && activeRawStats) {
      const s = activeRawStats;
      const padAmp = s.peakAbsCentered * 1.12;
      const yMin = s.mean - padAmp;
      const yMax = s.mean + padAmp;
      yTicks = [
        { normY: 0.1, label: Math.round(yMin + (yMax - yMin) * 0.9).toString() },
        { normY: 0.5, label: Math.round(s.mean).toString(), isZero: true },
        { normY: 0.9, label: Math.round(yMin + (yMax - yMin) * 0.1).toString() },
      ];
      drawTimeAxesAndGrid(ctx, plotW, plotH, yTicks);
      drawAnnotationBands(ctx, plotW, plotH, rec, false);
      drawWaveformSeries(ctx, plotW, plotH, ch.raw, chStats.rawStats, startIdx, endIdx, yMin, yMax, getCssVar('--signal-raw'), 0.72);
    } else if (state.signalMode === 'dsp' && ch.dsp && activeDspStats) {
      const s = activeDspStats;
      const lim = Math.max(Math.abs(s.min), Math.abs(s.max), 1e-6) * 1.12;
      yTicks = [
        { normY: 0.1, label: formatAmplitudeTick(lim * 0.8) },
        { normY: 0.5, label: '0.00', isZero: true },
        { normY: 0.9, label: formatAmplitudeTick(-lim * 0.8) },
      ];
      drawTimeAxesAndGrid(ctx, plotW, plotH, yTicks);
      drawAnnotationBands(ctx, plotW, plotH, rec, false);
      drawWaveformSeries(ctx, plotW, plotH, ch.dsp, chStats.dspStats, startIdx, endIdx, -lim, lim, getCssVar('--signal-dsp'), 0.74);
    } else if (state.signalMode === 'overlay') {
      yTicks = [
        { normY: 0.1, label: '+0.8' },
        { normY: 0.5, label: '0.0', isZero: true },
        { normY: 0.9, label: '-0.8' },
      ];
      drawTimeAxesAndGrid(ctx, plotW, plotH, yTicks);
      drawAnnotationBands(ctx, plotW, plotH, rec, false);

      if (ch.raw && activeRawStats) {
        const padAmp = activeRawStats.peakAbsCentered * 1.12;
        drawWaveformSeries(
          ctx, plotW, plotH, ch.raw, chStats.rawStats, startIdx, endIdx,
          activeRawStats.mean - padAmp, activeRawStats.mean + padAmp,
          getCssVar('--signal-raw-overlay'), 0.88
        );
      }
      if (ch.dsp && activeDspStats) {
        const lim = Math.max(Math.abs(activeDspStats.min), Math.abs(activeDspStats.max), 1e-6) * 1.12;
        drawWaveformSeries(
          ctx, plotW, plotH, ch.dsp, chStats.dspStats, startIdx, endIdx,
          -lim, lim,
          getCssVar('--signal-dsp-overlay'), 0.88
        );
      }
    }
  }

  function getCachedSpectrogram(idx, sourceKey, samples, sampleRate, startIdx, endIdx, targetCols) {
    const key = `${idx}:${sourceKey}:${startIdx}:${endIdx}:${targetCols}`;
    if (state.specCache.has(key)) return state.specCache.get(key);
    const spec = window.SignalDsp.computeSpectrogram(samples, sampleRate, startIdx, endIdx, targetCols, 2048);
    state.specCache.set(key, spec);
    return spec;
  }

  function getSpecLocalMaxDb(spec, maxBin) {
    let mx = -160;
    for (let col = 0; col < spec.cols; col++) {
      const colBase = col * spec.bins;
      for (let b = 1; b <= maxBin; b++) {
        const v = spec.dbData[colBase + b];
        if (v > mx) mx = v;
      }
    }
    return mx;
  }

  function paintSpectrogramBand(ctx, spec, x, y, bandW, bandH, maxFreqHz, scaleMode, sharedMaxDb) {
    const nyquist = spec.sampleRate / 2;
    const clampedMaxFreq = Math.min(nyquist, maxFreqHz);
    const maxBin = Math.max(2, Math.min(spec.bins - 1, Math.round((clampedMaxFreq / nyquist) * (spec.bins - 1))));

    const iw = Math.max(1, Math.round(bandW));
    const ih = Math.max(1, Math.round(bandH));
    const offCanvas = document.createElement('canvas');
    offCanvas.width = spec.cols;
    offCanvas.height = ih;
    const offCtx = offCanvas.getContext('2d');
    const imgData = offCtx.createImageData(spec.cols, ih);
    const pixels = imgData.data;
    const lut = state.colormapLut;

    let localMaxDb = spec.maxDb;
    if (scaleMode === 'all' && Number.isFinite(sharedMaxDb)) {
      localMaxDb = sharedMaxDb;
    } else if (scaleMode === 'individual') {
      localMaxDb = getSpecLocalMaxDb(spec, maxBin);
    }
    const minDb = scaleMode !== 'none' ? localMaxDb - 42 : spec.minDb;
    const dbRange = Math.max(1, localMaxDb - minDb);

    for (let py = 0; py < ih; py++) {
      // Bottom = 0 Hz, Top = clampedMaxFreq
      const binFloat = ((ih - 1 - py) / Math.max(1, ih - 1)) * maxBin;
      const b0 = Math.floor(binFloat);
      const b1 = Math.min(maxBin, b0 + 1);
      const frac = binFloat - b0;

      for (let col = 0; col < spec.cols; col++) {
        const colBase = col * spec.bins;
        const db = spec.dbData[colBase + b0] * (1 - frac) + spec.dbData[colBase + b1] * frac;
        const norm = Math.max(0, Math.min(1, (db - minDb) / dbRange));
        const lutIdx = Math.min(255, Math.floor(norm * 255)) * 3;
        const pIdx = (py * spec.cols + col) * 4;
        pixels[pIdx] = lut[lutIdx];
        pixels[pIdx + 1] = lut[lutIdx + 1];
        pixels[pIdx + 2] = lut[lutIdx + 2];
        pixels[pIdx + 3] = 255;
      }
    }

    offCtx.putImageData(imgData, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(offCanvas, x, y, iw, ih);
  }

  function formatFreqLabel(hz) {
    if (hz >= 1000) {
      const k = hz / 1000;
      return `${Number.isInteger(k) ? k : k.toFixed(1)}k`;
    }
    return `${Math.round(hz)}`;
  }

  function drawSpectrogramChannel(ctx, w, h, plotW, plotH, rec, ch, idx, scaleMode) {
    const sr = rec.sampleRate;
    const nyquist = sr / 2;
    const maxFreqHz = state.freqMax === 'full' ? nyquist : Math.min(nyquist, state.freqMax);
    const startIdx = Math.max(0, Math.floor(state.viewStartSec * sr));
    const endIdx = Math.min(rec.sampleCount, Math.ceil(state.viewEndSec * sr));
    const targetCols = Math.max(120, Math.min(380, Math.floor(plotW * 0.6)));

    if (!state.colormapLut) {
      state.colormapLut = window.SignalDsp.buildColormapLut(state.theme);
    }

    let sharedMaxDbRaw = null;
    let sharedMaxDbDsp = null;
    if (scaleMode === 'all') {
      const dummySpecBins = 1025;
      const maxBin = Math.max(2, Math.min(dummySpecBins - 1, Math.round((maxFreqHz / nyquist) * (dummySpecBins - 1))));
      rec.channels.forEach((c, ci) => {
        if ((state.signalMode === 'raw' || state.signalMode === 'overlay') && c.raw) {
          const sp = getCachedSpectrogram(ci, 'raw', c.raw, sr, startIdx, endIdx, targetCols);
          const m = getSpecLocalMaxDb(sp, maxBin);
          if (sharedMaxDbRaw === null || m > sharedMaxDbRaw) sharedMaxDbRaw = m;
        }
        if ((state.signalMode === 'dsp' || state.signalMode === 'overlay') && c.dsp) {
          const sp = getCachedSpectrogram(ci, 'dsp', c.dsp, sr, startIdx, endIdx, targetCols);
          const m = getSpecLocalMaxDb(sp, maxBin);
          if (sharedMaxDbDsp === null || m > sharedMaxDbDsp) sharedMaxDbDsp = m;
        }
      });
    }

    if (state.signalMode === 'overlay' && ch.raw && ch.dsp) {
      const gap = 8;
      const halfH = (plotH - gap) / 2;
      const specRaw = getCachedSpectrogram(idx, 'raw', ch.raw, sr, startIdx, endIdx, targetCols);
      const specDsp = getCachedSpectrogram(idx, 'dsp', ch.dsp, sr, startIdx, endIdx, targetCols);

      paintSpectrogramBand(ctx, specRaw, PAD.left, PAD.top, plotW, halfH, maxFreqHz, scaleMode, sharedMaxDbRaw);
      paintSpectrogramBand(ctx, specDsp, PAD.left, PAD.top + halfH + gap, plotW, halfH, maxFreqHz, scaleMode, sharedMaxDbDsp);

      // Subtle micro-labels inside split overlay spectrogram
      ctx.font = '600 10px Inter, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      roundRect(ctx, PAD.left + 8, PAD.top + 6, 36, 17, 6);
      ctx.fill();
      roundRect(ctx, PAD.left + 8, PAD.top + halfH + gap + 6, 34, 17, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText('RAW', PAD.left + 14, PAD.top + 9);
      ctx.fillText('DSP', PAD.left + 15, PAD.top + halfH + gap + 9);

      // Y ticks for both halves
      const textMuted = getCssVar('--text-muted');
      ctx.font = '500 10px Inter, sans-serif';
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatFreqLabel(maxFreqHz), PAD.left - 8, PAD.top + 6);
      ctx.fillText('0 Hz', PAD.left - 8, PAD.top + halfH - 4);
      ctx.fillText(formatFreqLabel(maxFreqHz), PAD.left - 8, PAD.top + halfH + gap + 6);
      ctx.fillText('0 Hz', PAD.left - 8, PAD.top + plotH - 4);
    } else {
      const useDsp = (state.signalMode === 'dsp' && ch.dsp) || !ch.raw;
      const samples = useDsp ? ch.dsp : ch.raw;
      const key = useDsp ? 'dsp' : 'raw';
      if (samples) {
        const spec = getCachedSpectrogram(idx, key, samples, sr, startIdx, endIdx, targetCols);
        const sharedDb = useDsp ? sharedMaxDbDsp : sharedMaxDbRaw;
        paintSpectrogramBand(ctx, spec, PAD.left, PAD.top, plotW, plotH, maxFreqHz, scaleMode, sharedDb);
      }

      const textMuted = getCssVar('--text-muted');
      ctx.font = '500 11px Inter, sans-serif';
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      [1, 0.5, 0].forEach((frac) => {
        const y = PAD.top + (1 - frac) * plotH;
        const hz = frac * maxFreqHz;
        ctx.fillText(frac === 0 ? '0 Hz' : `${formatFreqLabel(hz)} Hz`, PAD.left - 8, y);
      });
    }

    // Time ticks along bottom
    const span = Math.max(1e-6, state.viewEndSec - state.viewStartSec);
    const tickCount = Math.max(3, Math.min(10, Math.floor(plotW / 110)));
    ctx.font = '500 11px Inter, sans-serif';
    ctx.fillStyle = getCssVar('--text-muted');
    ctx.textBaseline = 'top';
    for (let i = 0; i <= tickCount; i++) {
      const u = i / tickCount;
      const x = PAD.left + u * plotW;
      const t = state.viewStartSec + u * span;
      ctx.textAlign = i === 0 ? 'left' : i === tickCount ? 'right' : 'center';
      ctx.fillText(formatAxisTime(t, span), x, PAD.top + plotH + 7);
    }

    drawAnnotationBands(ctx, plotW, plotH, rec, true);
  }

  function updateChannelTooltip(cardObj, ch, chStats, idx) {
    const { tooltip, compareReadout } = cardObj;
    if (
      state.hoverSec === null ||
      state.hoverSec < state.viewStartSec ||
      state.hoverSec > state.viewEndSec
    ) {
      tooltip.classList.remove('visible');
      if (compareReadout) compareReadout.classList.remove('visible');
      return;
    }

    const rec = state.recording;
    const sampleIdx = Math.max(0, Math.min(rec.sampleCount - 1, Math.round(state.hoverSec * rec.sampleRate)));
    const timeStr = `t = ${state.hoverSec.toFixed(3)} s`;
    const valParts = [];

    if (state.viewMode === 'time') {
      if ((state.signalMode === 'raw' || state.signalMode === 'overlay') && ch.raw) {
        valParts.push(`Raw: ${ch.raw[sampleIdx]}`);
      }
      if ((state.signalMode === 'dsp' || state.signalMode === 'overlay') && ch.dsp) {
        valParts.push(`DSP: ${ch.dsp[sampleIdx].toFixed(4)}`);
      }
    } else if (state.hoverChannelIdx === idx && state.hoverFreqHz !== null) {
      valParts.push(`${Math.round(state.hoverFreqHz)} Hz`);
    }

    tooltip.textContent = [timeStr, ...valParts].join('  ·  ');
    tooltip.classList.add('visible');

    if (compareReadout) {
      compareReadout.textContent = '';
      const timeEl = document.createElement('span');
      timeEl.className = 'compare-hover-time';
      timeEl.textContent = timeStr;
      compareReadout.appendChild(timeEl);

      valParts.forEach((vp) => {
        const valEl = document.createElement('span');
        valEl.className = 'compare-hover-val';
        valEl.textContent = vp;
        compareReadout.appendChild(valEl);
      });
      compareReadout.classList.add('visible');
    }
  }

  function isViewWithinAnnotation(ann, duration) {
    const targetStart = Math.max(0, ann.start);
    const targetEnd = Math.min(duration, ann.end);
    return state.viewStartSec >= targetStart - 0.05 && state.viewEndSec <= targetEnd + 0.05;
  }

  function getFocusedAnnotations(rec) {
    if (!rec || !rec.annotations.length) return [];
    const matches = [];
    for (let i = 0; i < rec.annotations.length; i++) {
      const ann = rec.annotations[i];
      if (isViewWithinAnnotation(ann, rec.duration)) {
        matches.push({ ann, i });
      }
    }
    return matches;
  }

  function syncHoverAnnotationContainer(container, cacheObj, cacheProp, rec, allowHover, allowFocused) {
    if (!container) return;
    if (!state.showAnnotations || !rec || !rec.annotations.length) {
      container.classList.remove('visible');
      return;
    }

    let matches = [];
    if (
      allowHover &&
      state.hoverSec !== null &&
      state.hoverSec >= state.viewStartSec &&
      state.hoverSec <= state.viewEndSec
    ) {
      for (let i = 0; i < rec.annotations.length; i++) {
        const ann = rec.annotations[i];
        if (state.hoverSec >= ann.start && state.hoverSec <= ann.end) {
          matches.push({ ann, i });
        }
      }
    }

    if (!matches.length && allowFocused) {
      matches = getFocusedAnnotations(rec);
    }

    if (!matches.length) {
      container.classList.remove('visible');
      return;
    }

    const themeKey = document.documentElement.getAttribute('data-theme') || 'light';
    const key = `${themeKey}:${matches.map((m) => m.i).join(',')}`;
    if (cacheObj[cacheProp] !== key) {
      cacheObj[cacheProp] = key;
      container.textContent = '';
      matches.forEach(({ ann, i }) => {
        const c = getAnnotationColors(i);
        const pill = document.createElement('span');
        pill.className = 'hover-annotation-pill';
        pill.style.setProperty('--ann-bg', c.pillBg);
        pill.style.setProperty('--ann-border', c.stroke);
        pill.style.setProperty('--ann-color', c.text);
        pill.style.setProperty('--ann-solid', c.solid);

        const dot = document.createElement('span');
        dot.className = 'hover-annotation-dot';

        const text = document.createElement('span');
        text.textContent = ann.label;

        pill.appendChild(dot);
        pill.appendChild(text);
        container.appendChild(pill);
      });
    }

    container.classList.add('visible');
  }

  function updateHoverAnnotationBar(cardObj, rec, idx) {
    syncHoverAnnotationContainer(
      cardObj.hoverAnnBar,
      cardObj,
      'lastHoverAnnKey',
      rec,
      !state.compareMode && state.hoverChannelIdx === idx,
      !state.compareMode
    );
  }

  function updateChannelOverlayLegend(cardObj) {
    const legend = cardObj.overlayLegend;
    const legendInner = cardObj.overlayLegendInner;
    const footerRow = cardObj.footerRow;
    if (!legend || !legendInner || !footerRow) return;

    const annVisible = Boolean(cardObj.hoverAnnBar && cardObj.hoverAnnBar.classList.contains('visible'));
    const tipVisible = Boolean(cardObj.tooltip && cardObj.tooltip.classList.contains('visible'));
    footerRow.classList.toggle('has-ann-label', annVisible);
    footerRow.classList.toggle('has-hover-tooltip', tipVisible);

    if (state.signalMode !== 'overlay' || state.compareMode) {
      legend.classList.add('hidden');
      legend.classList.remove('collides-hidden');
      return;
    }

    legend.classList.remove('hidden');

    const footerRect = footerRow.getBoundingClientRect();
    if (footerRect.width <= 0) return;

    const neededW = Math.ceil(legendInner.getBoundingClientRect().width);
    const isGrid = window.getComputedStyle(footerRow).display === 'grid';

    let availableW;
    if (isGrid) {
      let limitRight = footerRect.right;
      if (annVisible) {
        limitRight = Math.min(limitRight, cardObj.hoverAnnBar.getBoundingClientRect().left - 10);
      }
      if (tipVisible) {
        limitRight = Math.min(limitRight, cardObj.tooltip.getBoundingClientRect().left - 10);
      }
      availableW = limitRight - footerRect.left;
    } else {
      let usedW = 0;
      if (annVisible) {
        usedW += cardObj.hoverAnnBar.getBoundingClientRect().width + 8;
      }
      if (tipVisible) {
        usedW += cardObj.tooltip.getBoundingClientRect().width + 8;
      }
      availableW = footerRect.width - usedW;
    }

    legend.classList.toggle('collides-hidden', neededW > availableW);
  }

  /* ------------------------------------------------------------------------
     Mouse & Touch Interactions
     ------------------------------------------------------------------------ */
  function attachCanvasInteractions(cardObj) {
    const { canvas, idx } = cardObj;

    function clientXToSec(clientX) {
      const rect = canvas.getBoundingClientRect();
      const plotW = Math.max(1, rect.width - PAD.left - PAD.right);
      const localX = clientX - rect.left;
      const u = Math.max(0, Math.min(1, (localX - PAD.left) / plotW));
      return state.viewStartSec + u * (state.viewEndSec - state.viewStartSec);
    }

    let canvasScrubbing = false;
    let lastCanvasSeekAt = 0;

    function isNearPlayhead(localX) {
      if (!state.playback) return false;
      const rect = canvas.getBoundingClientRect();
      const plotW = Math.max(1, rect.width - PAD.left - PAD.right);
      const span = Math.max(1e-6, state.viewEndSec - state.viewStartSec);
      const playX = PAD.left + ((state.playback.currentSec - state.viewStartSec) / span) * plotW;
      return Math.abs(localX - playX) <= 10;
    }

    canvas.addEventListener('mousemove', (e) => {
      if (!state.recording) return;
      const rect = canvas.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const plotH = Math.max(1, rect.height - PAD.top - PAD.bottom);

      state.hoverSec = clientXToSec(e.clientX);
      state.hoverChannelIdx = idx;

      if (canvasScrubbing && state.playback) {
        canvas.style.cursor = 'ew-resize';
        const targetSec = Math.max(state.playback.startSec, Math.min(state.playback.endSec, state.hoverSec));
        state.playback.isScrubbing = true;
        state.playback.currentSec = targetSec;
        syncScrubBarUI(state.playback);
        renderAll();
        const now = performance.now();
        if (now - lastCanvasSeekAt > 90) {
          lastCanvasSeekAt = now;
          seekPlayback(state.playback, targetSec);
        }
        return;
      }

      canvas.style.cursor = isNearPlayhead(localX) ? 'ew-resize' : 'crosshair';

      if (state.viewMode === 'spectrogram') {
        const nyquist = state.recording.sampleRate / 2;
        const maxFreqHz = state.freqMax === 'full' ? nyquist : Math.min(nyquist, state.freqMax);
        const normY = Math.max(0, Math.min(1, 1 - (localY - PAD.top) / plotH));
        state.hoverFreqHz = normY * maxFreqHz;
      } else {
        state.hoverFreqHz = null;
      }

      if (state.dragZoom && state.dragZoom.channelIdx === idx) {
        state.dragZoom.currentX = localX;
      }

      renderHoverSyncedViews();
    });

    canvas.addEventListener('mouseleave', () => {
      state.hoverSec = null;
      state.hoverChannelIdx = null;
      state.hoverFreqHz = null;
      if (!state.dragZoom && !canvasScrubbing) {
        renderHoverSyncedViews();
      }
    });

    canvas.addEventListener('mousedown', (e) => {
      if (!state.recording || e.button !== 0) return;
      const rect = canvas.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      if (isNearPlayhead(localX) && state.playback) {
        canvasScrubbing = true;
        state.playback.isScrubbing = true;
        return;
      }
      state.dragZoom = { channelIdx: idx, startX: localX, currentX: localX };
    });

    window.addEventListener('mouseup', () => {
      if (canvasScrubbing) {
        canvasScrubbing = false;
        if (state.playback) {
          state.playback.isScrubbing = false;
          seekPlayback(state.playback, state.playback.currentSec);
        }
        return;
      }
      if (!state.dragZoom || state.dragZoom.channelIdx !== idx) return;
      const rect = canvas.getBoundingClientRect();
      const plotW = Math.max(1, rect.width - PAD.left - PAD.right);
      const x0 = Math.max(0, Math.min(plotW, state.dragZoom.startX - PAD.left));
      const x1 = Math.max(0, Math.min(plotW, state.dragZoom.currentX - PAD.left));
      state.dragZoom = null;

      if (Math.abs(x1 - x0) > 10) {
        const span = state.viewEndSec - state.viewStartSec;
        const t0 = state.viewStartSec + (Math.min(x0, x1) / plotW) * span;
        const t1 = state.viewStartSec + (Math.max(x0, x1) / plotW) * span;
        setZoomWindow(t0, t1);
      } else {
        renderAll();
      }
    });

    canvas.addEventListener('dblclick', (e) => {
      if (!state.recording) return;
      const clickSec = clientXToSec(e.clientX);
      const matching = state.recording.annotations
        .filter((a) => clickSec >= a.start && clickSec <= a.end)
        .sort((a, b) => (a.end - a.start) - (b.end - b.start));

      if (matching.length > 0) {
        const ann = matching[0];
        const alreadyZoomed =
          Math.abs(state.viewStartSec - ann.start) < 0.05 &&
          Math.abs(state.viewEndSec - ann.end) < 0.05;
        if (!alreadyZoomed) {
          setZoomWindow(ann.start, ann.end);
          return;
        }
      }
      setZoomWindow(0, state.recording.duration);
    });

    canvas.addEventListener('wheel', (e) => {
      if (!state.recording) return;
      if (!e.ctrlKey && !e.shiftKey && Math.abs(e.deltaX) < Math.abs(e.deltaY)) {
        return; // Let page scroll naturally unless holding Ctrl or Shift or horizontal swipe
      }
      e.preventDefault();
      const span = state.viewEndSec - state.viewStartSec;
      const dur = state.recording.duration;
      if (e.ctrlKey) {
        const anchor = clientXToSec(e.clientX);
        const factor = e.deltaY > 0 ? 1.25 : 0.8;
        const newSpan = Math.min(dur, Math.max(0.25, span * factor));
        const ratio = (anchor - state.viewStartSec) / Math.max(1e-6, span);
        let ns = anchor - ratio * newSpan;
        let ne = ns + newSpan;
        if (ns < 0) { ns = 0; ne = newSpan; }
        if (ne > dur) { ne = dur; ns = Math.max(0, dur - newSpan); }
        setZoomWindow(ns, ne);
      } else {
        const delta = (e.deltaY !== 0 ? e.deltaY : e.deltaX) * 0.002 * span;
        let ns = state.viewStartSec + delta;
        let ne = ns + span;
        if (ns < 0) { ns = 0; ne = span; }
        if (ne > dur) { ne = dur; ns = Math.max(0, dur - span); }
        setZoomWindow(ns, ne);
      }
    }, { passive: false });
  }

  // Overview Scrubber pan drag
  let overviewDragging = false;
  let overviewDragStartX = 0;
  let overviewInitialStartSec = 0;

  els.overviewCanvas.addEventListener('mousedown', (e) => {
    if (!state.recording) return;
    overviewDragging = true;
    overviewDragStartX = e.clientX;
    overviewInitialStartSec = state.viewStartSec;
  });

  window.addEventListener('mousemove', (e) => {
    if (!overviewDragging || !state.recording) return;
    const rect = els.overviewCanvas.getBoundingClientRect();
    const dx = e.clientX - overviewDragStartX;
    const dur = state.recording.duration;
    const span = state.viewEndSec - state.viewStartSec;
    const shiftSec = (dx / Math.max(1, rect.width)) * dur;
    let ns = overviewInitialStartSec + shiftSec;
    ns = Math.max(0, Math.min(dur - span, ns));
    setZoomWindow(ns, ns + span);
  });

  els.overviewCanvas.addEventListener('dblclick', () => {
    if (!state.recording) return;
    setZoomWindow(0, state.recording.duration);
  });

  window.addEventListener('mouseup', () => {
    overviewDragging = false;
  });

  /* ------------------------------------------------------------------------
     Audio Playback (Web Audio API with Gain & Safety Limiter)
     ------------------------------------------------------------------------ */
  function syncScrubBarUI(pb) {
    if (!pb) return;
    const cardObj = state.channelCards[pb.channelIdx];
    if (!cardObj || !cardObj.scrubBar) return;
    const span = Math.max(1e-6, pb.endSec - pb.startSec);
    const frac = Math.max(0, Math.min(1, (pb.currentSec - pb.startSec) / span));
    cardObj.scrubSlider.value = String(Math.round(frac * 1000));
    cardObj.scrubCurrentEl.textContent = formatTime(pb.currentSec);
    cardObj.scrubEndEl.textContent = formatTime(pb.endSec);
  }

  function seekPlayback(pb, targetSec) {
    if (!pb || state.playback !== pb || !pb.audioBuf || !pb.ctx) return;
    const clamped = Math.max(pb.startSec, Math.min(pb.endSec - 0.01, targetSec));
    const offset = Math.max(0, clamped - pb.startSec);

    try {
      if (pb.source) {
        pb.source.onended = null;
        pb.source.stop();
        pb.source.disconnect();
      }
    } catch (_) {}

    const newSource = pb.ctx.createBufferSource();
    newSource.buffer = pb.audioBuf;
    newSource.connect(pb.gainNode);
    newSource.onended = () => {
      if (state.playback === pb && !pb.isScrubbing) {
        stopPlayback();
      }
    };

    pb.source = newSource;
    pb.startedAtCtxTime = pb.ctx.currentTime - offset;
    pb.currentSec = clamped;
    syncScrubBarUI(pb);
    newSource.start(0, offset);
  }

  function stopPlayback() {
    if (!state.playback) return;
    const pb = state.playback;
    state.playback = null;
    if (pb.rafId) cancelAnimationFrame(pb.rafId);
    try {
      pb.source.onended = null;
      pb.source.stop();
      pb.source.disconnect();
    } catch (_) {}
    if (pb.ctx && pb.ctx.state !== 'closed') {
      pb.ctx.close().catch(() => {});
    }
    state.channelCards.forEach((c) => {
      if (c.playBtn) {
        c.playBtn.classList.remove('playing');
        c.playBtn.innerHTML = '<span>▶</span><span>Play</span>';
      }
      if (c.scrubBar) {
        c.scrubBar.classList.add('hidden');
      }
    });
    renderAll();
  }

  function togglePlayback(idx) {
    if (!state.recording) return;
    if (state.playback && state.playback.channelIdx === idx) {
      stopPlayback();
      return;
    }

    stopPlayback();

    const rec = state.recording;
    const ch = rec.channels[idx];
    const chStats = state.channelStats[idx];
    const useDsp = (state.signalMode !== 'raw' && ch.dsp) || !ch.raw;
    const samples = useDsp ? ch.dsp : ch.raw;
    if (!samples || samples.length === 0) return;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      showError('Audio playback is not supported in this browser.');
      return;
    }

    const sr = rec.sampleRate;
    const startSec = Math.max(0, state.viewStartSec);
    const endSec = Math.min(rec.duration, state.viewEndSec);
    const startIdx = Math.max(0, Math.floor(startSec * sr));
    const endIdx = Math.min(samples.length, Math.ceil(endSec * sr));
    const len = endIdx - startIdx;
    if (len < 16) return;

    const ctx = new AudioCtx({ sampleRate: Math.min(192000, Math.max(8000, Math.round(sr))) });
    const audioBuf = ctx.createBuffer(1, len, sr);
    const out = audioBuf.getChannelData(0);

    if (useDsp) {
      for (let i = 0; i < len; i++) {
        out[i] = samples[startIdx + i];
      }
    } else {
      const segStats = window.SignalDsp.computeSegmentStats(samples, chStats.rawStats, startIdx, endIdx);
      const mean = segStats.mean;
      const scale = 1.0 / Math.max(1e-6, chStats.rawStats ? chStats.rawStats.peakAbsCentered : segStats.peakAbsCentered);
      for (let i = 0; i < len; i++) {
        out[i] = (samples[startIdx + i] - mean) * scale;
      }
    }

    // Gentle 10ms fade-in/out to prevent clicks
    const fadeSamples = Math.min(Math.floor(len / 4), Math.floor(sr * 0.01));
    for (let i = 0; i < fadeSamples; i++) {
      const ramp = i / fadeSamples;
      out[i] *= ramp;
      out[len - 1 - i] *= ramp;
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuf;

    const gainNode = ctx.createGain();
    const gainVal = state.channelGains.get(idx) || 3.0;
    gainNode.gain.value = gainVal;

    // Gentle safety compressor/limiter so high gain on quiet breaths doesn't clip harshly on coughs
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -6;
    compressor.knee.value = 12;
    compressor.ratio.value = 12;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.15;

    source.connect(gainNode);
    gainNode.connect(compressor);
    compressor.connect(ctx.destination);

    const pb = {
      ctx,
      audioBuf,
      source,
      gainNode,
      channelIdx: idx,
      startSec,
      endSec,
      currentSec: startSec,
      startedAtCtxTime: ctx.currentTime,
      isScrubbing: false,
      rafId: null,
    };
    state.playback = pb;

    const cardObj = state.channelCards[idx];
    if (cardObj && cardObj.playBtn) {
      cardObj.playBtn.classList.add('playing');
      cardObj.playBtn.innerHTML = '<span>■</span><span>Stop</span>';
    }
    if (cardObj && cardObj.scrubBar) {
      cardObj.scrubBar.classList.remove('hidden');
      syncScrubBarUI(pb);
    }

    source.onended = () => {
      if (state.playback === pb && !pb.isScrubbing) {
        stopPlayback();
      }
    };

    const tickPlayhead = () => {
      if (state.playback !== pb) return;
      if (!pb.isScrubbing) {
        const elapsed = pb.ctx.currentTime - pb.startedAtCtxTime;
        pb.currentSec = Math.min(pb.endSec, pb.startSec + elapsed);
        syncScrubBarUI(pb);
        renderAll();
      }
      if (pb.currentSec < pb.endSec || pb.isScrubbing) {
        pb.rafId = requestAnimationFrame(tickPlayhead);
      }
    };

    source.start(0);
    pb.rafId = requestAnimationFrame(tickPlayhead);
  }

  /* ------------------------------------------------------------------------
     Google Drive Browser Modal
     ------------------------------------------------------------------------ */
  const STORAGE_KEY_DRIVE_PINS = 'mddriven_gdrive_pinned_folders';
  const driveNav = {
    breadcrumbs: [{ id: 'root', name: 'My Drive' }],
    searchQuery: '',
  };

  function normalizeDrivePinPath(folderId, folderName, rawPath) {
    const clean = Array.isArray(rawPath)
      ? rawPath
          .filter((c) => c && typeof c.id === 'string' && c.id && typeof c.name === 'string' && c.name)
          .map((c) => ({ id: c.id, name: c.name }))
      : [];
    if (!clean.length || clean[0].id !== 'root') {
      clean.unshift({ id: 'root', name: 'My Drive' });
    }
    if (clean[clean.length - 1].id !== folderId) {
      clean.push({ id: folderId, name: folderName });
    }
    return clean;
  }

  function loadDrivePinnedFolders() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY_DRIVE_PINS) || '[]');
      if (!Array.isArray(parsed)) return [];
      const seen = new Set();
      return parsed
        .filter((item) => item && typeof item.id === 'string' && item.id && item.id !== 'root' && typeof item.name === 'string' && item.name)
        .filter((item) => {
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        })
        .map((item) => ({
          id: item.id,
          name: item.name,
          path: normalizeDrivePinPath(item.id, item.name, item.path),
        }));
    } catch (_) {
      return [];
    }
  }

  let drivePinnedFolders = loadDrivePinnedFolders();

  function saveDrivePinnedFolders() {
    try {
      localStorage.setItem(STORAGE_KEY_DRIVE_PINS, JSON.stringify(drivePinnedFolders));
    } catch (_) {}
  }

  function isDriveFolderPinned(folderId) {
    return drivePinnedFolders.some((p) => p.id === folderId);
  }

  function createStarSvg(filled, size = 14) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', filled ? 'currentColor' : 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const poly = document.createElementNS(svgNS, 'polygon');
    poly.setAttribute('points', '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2');
    svg.appendChild(poly);
    return svg;
  }

  function updateDrivePinCurrentButton() {
    if (!els.drivePinCurrentBtn) return;
    const currentFolder = driveNav.breadcrumbs[driveNav.breadcrumbs.length - 1];
    const canPinCurrent = Boolean(!driveNav.searchQuery && currentFolder && currentFolder.id !== 'root');
    els.drivePinCurrentBtn.classList.toggle('hidden', !canPinCurrent);
    if (!canPinCurrent) return;

    const pinned = isDriveFolderPinned(currentFolder.id);
    els.drivePinCurrentBtn.classList.toggle('is-pinned', pinned);
    els.drivePinCurrentBtn.setAttribute('aria-pressed', String(pinned));
    els.drivePinCurrentBtn.title = pinned
      ? `Unpin "${currentFolder.name}"`
      : `Pin "${currentFolder.name}" for quick access`;
    els.drivePinCurrentBtn.replaceChildren(
      createStarSvg(pinned, 13),
      document.createTextNode(pinned ? ' Pinned' : ' Pin Folder')
    );
  }

  function applyDriveRowPinState(btn, folderId, folderName) {
    const pinned = isDriveFolderPinned(folderId);
    btn.classList.toggle('is-pinned', pinned);
    btn.setAttribute('aria-pressed', String(pinned));
    btn.title = pinned ? `Unpin "${folderName}"` : `Pin "${folderName}"`;
    btn.setAttribute('aria-label', pinned ? `Unpin folder ${folderName}` : `Pin folder ${folderName}`);
    btn.replaceChildren(createStarSvg(pinned, 14));
  }

  function syncDriveRowPinStates() {
    if (!els.driveFileList) return;
    els.driveFileList.querySelectorAll('.drive-pin-btn[data-folder-id]').forEach((btn) => {
      const folderId = btn.getAttribute('data-folder-id');
      const folderName = btn.getAttribute('data-folder-name') || 'folder';
      applyDriveRowPinState(btn, folderId, folderName);
    });
  }

  function renderDrivePinnedFolders() {
    if (!els.drivePinnedSection || !els.drivePinnedList) return;
    els.drivePinnedList.innerHTML = '';
    if (!drivePinnedFolders.length) {
      els.drivePinnedSection.classList.add('hidden');
      return;
    }

    els.drivePinnedSection.classList.remove('hidden');
    const currentFolder = driveNav.breadcrumbs[driveNav.breadcrumbs.length - 1];

    drivePinnedFolders.forEach((pin) => {
      const chip = document.createElement('div');
      const isCurrent = Boolean(!driveNav.searchQuery && currentFolder && currentFolder.id === pin.id);
      chip.className = `drive-pinned-chip${isCurrent ? ' active' : ''}`;
      chip.setAttribute('role', 'listitem');

      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'drive-pinned-jump-btn';
      jumpBtn.title = pin.path.map((c) => c.name).join(' › ');
      jumpBtn.appendChild(createStarSvg(true, 12));
      const label = document.createElement('span');
      label.className = 'drive-pinned-jump-name';
      label.textContent = pin.name;
      jumpBtn.appendChild(label);
      jumpBtn.addEventListener('click', () => openPinnedDriveFolder(pin));

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'drive-pinned-remove-btn';
      removeBtn.textContent = '×';
      removeBtn.title = `Unpin "${pin.name}"`;
      removeBtn.setAttribute('aria-label', `Unpin folder ${pin.name}`);
      removeBtn.addEventListener('click', () => toggleDrivePin(pin, pin.path));

      chip.appendChild(jumpBtn);
      chip.appendChild(removeBtn);
      els.drivePinnedList.appendChild(chip);
    });
  }

  function toggleDrivePin(folderMeta, breadcrumbPath) {
    if (!folderMeta || !folderMeta.id || folderMeta.id === 'root') return;
    const idx = drivePinnedFolders.findIndex((p) => p.id === folderMeta.id);
    if (idx >= 0) {
      drivePinnedFolders.splice(idx, 1);
    } else {
      drivePinnedFolders.push({
        id: folderMeta.id,
        name: folderMeta.name,
        path: normalizeDrivePinPath(folderMeta.id, folderMeta.name, breadcrumbPath),
      });
    }
    saveDrivePinnedFolders();
    renderDrivePinnedFolders();
    updateDrivePinCurrentButton();
    syncDriveRowPinStates();
  }

  async function openPinnedDriveFolder(pin) {
    driveNav.searchQuery = '';
    els.driveSearchInput.value = '';
    driveNav.breadcrumbs = normalizeDrivePinPath(pin.id, pin.name, pin.path);
    await refreshDriveList();
  }

  function openDriveModal() {
    if (!window.DriveClient) return;
    els.driveModal.classList.remove('hidden');
    els.driveErrorMsg.classList.add('hidden');

    const savedId = window.DriveClient.getSavedClientId();
    if (!savedId) {
      showDriveSetup();
    } else {
      showDriveBrowser();
    }
  }

  function closeDriveModal() {
    els.driveModal.classList.add('hidden');
  }

  function showDriveSetup() {
    els.driveSetupView.classList.remove('hidden');
    els.driveBrowserView.classList.add('hidden');
    const origin = window.location.protocol === 'file:' ? 'http://localhost:8472' : window.location.origin;
    els.driveOriginBadge.textContent = origin;
    els.driveFileOriginWarn.classList.toggle('hidden', window.location.protocol !== 'file:');
    els.driveClientIdInput.value = window.DriveClient.getSavedClientId();
  }

  async function showDriveBrowser() {
    els.driveSetupView.classList.add('hidden');
    els.driveBrowserView.classList.remove('hidden');
    driveNav.breadcrumbs = [{ id: 'root', name: 'My Drive' }];
    driveNav.searchQuery = '';
    els.driveSearchInput.value = '';
    renderDrivePinnedFolders();
    updateDrivePinCurrentButton();
    await refreshDriveList();
  }

  function renderDriveBreadcrumbs() {
    els.driveBreadcrumbs.innerHTML = '';
    if (driveNav.searchQuery) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'drive-crumb-btn';
      btn.textContent = '← Back to My Drive';
      btn.addEventListener('click', () => {
        driveNav.searchQuery = '';
        els.driveSearchInput.value = '';
        driveNav.breadcrumbs = [{ id: 'root', name: 'My Drive' }];
        refreshDriveList();
      });
      els.driveBreadcrumbs.appendChild(btn);
      return;
    }

    driveNav.breadcrumbs.forEach((crumb, i) => {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.textContent = '›';
        sep.style.color = 'var(--text-muted)';
        els.driveBreadcrumbs.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'drive-crumb-btn';
      btn.textContent = crumb.name;
      btn.addEventListener('click', () => {
        driveNav.breadcrumbs = driveNav.breadcrumbs.slice(0, i + 1);
        refreshDriveList();
      });
      els.driveBreadcrumbs.appendChild(btn);
    });
  }

  function formatBytes(bytes) {
    if (!bytes) return '';
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function refreshDriveList() {
    renderDriveBreadcrumbs();
    renderDrivePinnedFolders();
    updateDrivePinCurrentButton();
    els.driveErrorMsg.classList.add('hidden');
    els.driveStatusMsg.classList.remove('hidden');
    els.driveStatusMsg.textContent = 'Loading files from Google Drive...';
    els.driveFileList.innerHTML = '';

    try {
      const currentFolder = driveNav.breadcrumbs[driveNav.breadcrumbs.length - 1];
      const files = await window.DriveClient.listFolderOrSearch(currentFolder.id, driveNav.searchQuery);
      els.driveStatusMsg.classList.add('hidden');

      if (!files.length) {
        els.driveFileList.innerHTML = '<div class="drive-status-msg">No folders or .npz recordings found here.</div>';
        return;
      }

      files.forEach((f) => {
        const isFolder = f.mimeType === 'application/vnd.google-apps.folder';
        const row = document.createElement('div');
        row.className = 'drive-file-row';
        row.setAttribute('role', 'listitem');

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'drive-file-open-btn';

        const main = document.createElement('span');
        main.className = 'drive-file-main';
        const icon = document.createElement('span');
        icon.textContent = isFolder ? '📁' : '📈';
        const name = document.createElement('span');
        name.className = 'drive-file-name';
        name.textContent = f.name;
        main.appendChild(icon);
        main.appendChild(name);

        const meta = document.createElement('span');
        meta.className = 'drive-file-meta';
        meta.textContent = isFolder ? 'Folder' : formatBytes(f.size);

        openBtn.appendChild(main);
        openBtn.appendChild(meta);

        openBtn.addEventListener('click', async () => {
          if (isFolder) {
            const wasSearching = Boolean(driveNav.searchQuery);
            driveNav.searchQuery = '';
            els.driveSearchInput.value = '';
            if (wasSearching) {
              driveNav.breadcrumbs = [
                { id: 'root', name: 'My Drive' },
                { id: f.id, name: f.name },
              ];
            } else {
              driveNav.breadcrumbs.push({ id: f.id, name: f.name });
            }
            await refreshDriveList();
          } else {
            await openDriveFile(f);
          }
        });

        row.appendChild(openBtn);

        if (isFolder) {
          const pinBtn = document.createElement('button');
          pinBtn.type = 'button';
          pinBtn.className = 'drive-pin-btn';
          pinBtn.setAttribute('data-folder-id', f.id);
          pinBtn.setAttribute('data-folder-name', f.name);
          applyDriveRowPinState(pinBtn, f.id, f.name);
          pinBtn.addEventListener('click', () => {
            const pinPath = driveNav.searchQuery
              ? [
                  { id: 'root', name: 'My Drive' },
                  { id: f.id, name: f.name },
                ]
              : [...driveNav.breadcrumbs, { id: f.id, name: f.name }];
            toggleDrivePin({ id: f.id, name: f.name }, pinPath);
          });
          row.appendChild(pinBtn);
        }

        els.driveFileList.appendChild(row);
      });
    } catch (err) {
      els.driveStatusMsg.classList.add('hidden');
      els.driveErrorMsg.textContent = err.message || 'Could not list Google Drive files.';
      els.driveErrorMsg.classList.remove('hidden');
    }
  }

  async function openDriveFile(fileMeta) {
    els.driveErrorMsg.classList.add('hidden');
    els.driveStatusMsg.classList.remove('hidden');
    els.driveStatusMsg.textContent = `Downloading ${fileMeta.name}...`;
    try {
      const buffer = await window.DriveClient.downloadFileBuffer(
        fileMeta.id,
        fileMeta.size,
        (loaded, total) => {
          const mb = (loaded / (1024 * 1024)).toFixed(1);
          const tot = total ? ` / ${(total / (1024 * 1024)).toFixed(1)} MB` : ' MB';
          els.driveStatusMsg.textContent = `Downloading ${fileMeta.name} (${mb}${tot})...`;
        }
      );
      closeDriveModal();
      await loadRecordingFromBuffer(buffer, fileMeta.name);
    } catch (err) {
      els.driveStatusMsg.classList.add('hidden');
      els.driveErrorMsg.textContent = err.message || 'Failed to download file from Google Drive.';
      els.driveErrorMsg.classList.remove('hidden');
    }
  }

  /* ------------------------------------------------------------------------
     Global Event Listeners
     ------------------------------------------------------------------------ */
  els.settingsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isClosed = els.settingsMenu.classList.contains('hidden');
    setSettingsMenuOpen(isClosed);
  });

  els.settingsCloseBtn.addEventListener('click', () => setSettingsMenuOpen(false));

  document.addEventListener('click', (e) => {
    if (!els.settingsMenu.classList.contains('hidden') && !e.target.closest('.settings-wrap')) {
      setSettingsMenuOpen(false);
    }
  });

  els.helpBtn.addEventListener('click', openHelpModal);
  els.helpCloseBtn.addEventListener('click', closeHelpModal);
  els.helpModal.addEventListener('click', (e) => {
    if (e.target === els.helpModal) closeHelpModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!els.helpModal.classList.contains('hidden')) {
      closeHelpModal();
    } else if (!els.driveModal.classList.contains('hidden')) {
      closeDriveModal();
    } else if (!els.settingsMenu.classList.contains('hidden')) {
      setSettingsMenuOpen(false);
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (!activeLayoutDrag || !els.layoutEditorList) return;
    const { row } = activeLayoutDrag;
    const siblings = Array.from(els.layoutEditorList.children).filter((el) => el !== row);
    let insertTarget = null;
    for (let i = 0; i < siblings.length; i++) {
      const rect = siblings[i].getBoundingClientRect();
      if (e.clientY < rect.top + rect.height / 2) {
        insertTarget = siblings[i];
        break;
      }
    }
    const currentNext = row.nextElementSibling;
    if (insertTarget !== currentNext) {
      els.layoutEditorList.insertBefore(row, insertTarget);
      state.layoutOrder = Array.from(els.layoutEditorList.children).map((el) => el.dataset.windowId);
      applyWindowLayout();
    }
  });

  window.addEventListener('pointerup', () => {
    if (!activeLayoutDrag) return;
    activeLayoutDrag.row.classList.remove('is-dragging');
    activeLayoutDrag = null;
  });

  els.resetLayoutBtn.addEventListener('click', () => {
    state.layoutOrder = LAYOUT_WINDOWS.map((w) => w.id);
    state.hiddenWindows.clear();
    buildLayoutEditorList();
    applyWindowLayout();
  });

  document.querySelectorAll('[data-theme-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyTheme(btn.dataset.themeOpt);
    });
  });

  els.uploadBtn.addEventListener('click', () => {
    els.fileInput.value = '';
    els.fileInput.click();
  });

  els.driveBtn.addEventListener('click', openDriveModal);
  els.driveCloseBtn.addEventListener('click', closeDriveModal);
  els.driveModal.addEventListener('click', (e) => {
    if (e.target === els.driveModal) closeDriveModal();
  });

  els.driveSaveConnectBtn.addEventListener('click', async () => {
    const id = els.driveClientIdInput.value.trim();
    if (!id) return;
    window.DriveClient.setSavedClientId(id);
    await showDriveBrowser();
  });

  els.driveChangeClientBtn.addEventListener('click', showDriveSetup);
  if (els.drivePinCurrentBtn) {
    els.drivePinCurrentBtn.addEventListener('click', () => {
      const currentFolder = driveNav.breadcrumbs[driveNav.breadcrumbs.length - 1];
      if (!currentFolder || currentFolder.id === 'root' || driveNav.searchQuery) return;
      toggleDrivePin(currentFolder, [...driveNav.breadcrumbs]);
    });
  }
  els.driveSignOutBtn.addEventListener('click', () => {
    window.DriveClient.signOut();
    els.driveFileList.innerHTML = '';
    els.driveStatusMsg.classList.remove('hidden');
    els.driveStatusMsg.textContent = 'Signed out. Click a folder or Search to sign back in.';
  });

  els.driveSearchBtn.addEventListener('click', () => {
    driveNav.searchQuery = els.driveSearchInput.value.trim();
    refreshDriveList();
  });

  els.driveSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      driveNav.searchQuery = els.driveSearchInput.value.trim();
      refreshDriveList();
    }
  });

  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      handleFile(e.target.files[0]);
    }
  });

  ['dragenter', 'dragover'].forEach((evt) => {
    els.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropZone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    els.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropZone.classList.remove('drag-over');
    });
  });

  els.dropZone.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleFile(file);
  });

  document.querySelectorAll('[data-signal-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.signalMode = btn.dataset.signalMode;
      syncControlStates();
      renderAll();
    });
  });

  document.querySelectorAll('[data-view-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewMode = btn.dataset.viewMode;
      syncControlStates();
      renderAll();
    });
  });

  document.querySelectorAll('[data-freq-max]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.freqMax = btn.dataset.freqMax === 'full' ? 'full' : Number(btn.dataset.freqMax);
      syncControlStates();
      renderAll();
    });
  });

  document.querySelectorAll('[data-layout-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextCompare = btn.dataset.layoutMode === 'compare';
      if (state.compareMode === nextCompare) return;
      state.compareMode = nextCompare;
      if (state.compareMode) {
        stopPlayback();
      }
      syncControlStates();
      resizeAllCanvases();
      renderAll();
    });
  });

  els.compareScaleIndBtn.addEventListener('click', () => {
    if (!state.recording) return;
    state.compareScaleMode = state.compareScaleMode === 'individual' ? 'none' : 'individual';
    syncControlStates();
    renderAll();
  });

  els.compareScaleAllBtn.addEventListener('click', () => {
    if (!state.recording) return;
    state.compareScaleMode = state.compareScaleMode === 'all' ? 'none' : 'all';
    syncControlStates();
    renderAll();
  });

  els.toggleAnnotationsBtn.addEventListener('click', () => {
    state.showAnnotations = !state.showAnnotations;
    state.annotationsMinimized = !state.showAnnotations;
    syncControlStates();
    renderAll();
  });

  if (typeof ResizeObserver !== 'undefined' && els.viewerToolbarWindow) {
    new ResizeObserver(() => {
      updateToolbarFit();
    }).observe(els.viewerToolbarWindow);
  }

  window.addEventListener('resize', () => {
    updateToolbarFit();
    resizeAllCanvases();
    renderAll();
  });

  document.querySelectorAll('[data-page-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setActivePage(btn.dataset.pageTarget);
    });
  });

  window.MDDrivenApp = {
    getTheme: () => state.theme,
    getAnnotationColors,
    setActivePage,
  };

  // Initialize saved theme & window layout on load
  state.layoutOrder = loadSavedLayoutOrder();
  state.hiddenWindows = loadSavedHiddenWindows();
  buildLayoutEditorList();
  applyWindowLayout();
  applyTheme(state.theme);
})();
