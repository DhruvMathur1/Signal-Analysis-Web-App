/**
 * 4-Channel USB Audio Recorder Controller for MDDriven Respiratory Signal Analysis.
 * Handles Web Audio multi-channel capture (AudioWorklet with ScriptProcessor fallback),
 * adjustable Butterworth bandpass filtering, live & custom timestamped annotations,
 * stacked 4-channel waveform rendering, and .npz export via NpzWriter.
 */
(function (global) {
  'use strict';

  const NUM_CHANNELS = 4;
  const CHANNEL_LABELS = ['CH 0', 'CH 1', 'CH 2', 'CH 3'];
  const SENSOR_NAMES = ['Sensor A', 'Sensor B', 'Sensor C', 'Sensor D'];
  const PRESET_LABELS = [
    'Start Quiet Breathing',
    'Deep Breath',
    'Speech',
    'Cough',
    'Device Touch',
    'End',
  ];
  const LIVE_WINDOW_SEC = 10;

  const recState = {
    status: 'idle', // 'idle' | 'recording' | 'paused' | 'recorded'
    sampleRate: 44100,
    activeHwChannels: 0,
    totalSamples: 0,
    rawChunks: [[], [], [], []],
    dspChunks: [[], [], [], []],
    liveFilters: [],
    rawChannels: null,
    dspChannels: null,
    bpLowHz: 100,
    bpHighHz: 2000,
    bpOrder: 4,
    signalMode: 'overlay', // 'raw' | 'dsp' | 'overlay'
    annotations: [], // [{ id, start, end, label }]
    activeAnnotation: null, // { start, label }
    selectedAnnId: null,
    viewStartSec: 0,
    viewEndSec: 0,
    rafId: null,
    liveDrag: null,
    audioCtx: null,
    mediaStream: null,
    sourceNode: null,
    captureNode: null,
    silentGain: null,
    workletUrl: null,
  };

  let els = {};
  let channelRows = [];

  function cacheElements() {
    els = {
      recordPage: document.getElementById('recordPage'),
      statusBadge: document.getElementById('recStatusBadge'),
      hardwareMeta: document.getElementById('recHardwareMeta'),
      timer: document.getElementById('recTimer'),
      samplesMeta: document.getElementById('recSamplesMeta'),
      deviceSelect: document.getElementById('recDeviceSelect'),
      refreshDevicesBtn: document.getElementById('recRefreshDevicesBtn'),
      filenameInput: document.getElementById('recFilenameInput'),
      startBtn: document.getElementById('recStartBtn'),
      pauseBtn: document.getElementById('recPauseBtn'),
      stopBtn: document.getElementById('recStopBtn'),
      discardBtn: document.getElementById('recDiscardBtn'),
      downloadBtn: document.getElementById('recDownloadBtn'),
      errorMsg: document.getElementById('recErrorMsg'),
      bpSummary: document.getElementById('recBpSummary'),
      bpLowRange: document.getElementById('recBpLowRange'),
      bpLowInput: document.getElementById('recBpLowInput'),
      bpHighRange: document.getElementById('recBpHighRange'),
      bpHighInput: document.getElementById('recBpHighInput'),
      activeAnnStatus: document.getElementById('recActiveAnnStatus'),
      finishAnnBtn: document.getElementById('recFinishAnnBtn'),
      presetBtnsWrap: document.getElementById('recPresetBtns'),
      customAnnInput: document.getElementById('recCustomAnnInput'),
      customAnnBtn: document.getElementById('recCustomAnnBtn'),
      annCountMeta: document.getElementById('recAnnCountMeta'),
      annList: document.getElementById('recAnnList'),
      viewWindowMeta: document.getElementById('recViewWindowMeta'),
      resetZoomBtn: document.getElementById('recResetZoomBtn'),
      stackedChannels: document.getElementById('recStackedChannels'),
    };
  }

  function defaultFilename() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp =
      `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
      `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    return `MDDriven_Recording_${stamp}.npz`;
  }

  function formatDurationClock(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const mins = Math.floor(s / 60);
    const rem = s - mins * 60;
    return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
  }

  function formatSec(sec) {
    const s = Math.max(0, Number(sec) || 0);
    if (s >= 60) {
      const m = Math.floor(s / 60);
      const r = s - m * 60;
      return `${m}:${r.toFixed(1).padStart(4, '0')}`;
    }
    return `${s.toFixed(2)}s`;
  }

  function getAnnotationPaletteColor(label) {
    const idxMap = new Map();
    PRESET_LABELS.forEach((p, i) => idxMap.set(p.toLowerCase(), i));
    let colorIdx = idxMap.get(String(label || '').toLowerCase());
    if (colorIdx === undefined) {
      let hash = 0;
      const str = String(label || 'Event');
      for (let i = 0; i < str.length; i++) {
        hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
      }
      colorIdx = PRESET_LABELS.length + (hash % 12);
    }
    if (global.MDDrivenApp && typeof global.MDDrivenApp.getAnnotationColors === 'function') {
      return global.MDDrivenApp.getAnnotationColors(colorIdx);
    }
    return {
      solid: '#c28e2b',
      text: '#92400e',
      fill: 'rgba(194, 142, 43, 0.16)',
      stroke: 'rgba(194, 142, 43, 0.78)',
      pillBg: 'rgba(194, 142, 43, 0.16)',
    };
  }

  function getCssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function currentDurationSec() {
    return recState.sampleRate > 0 ? recState.totalSamples / recState.sampleRate : 0;
  }

  function showError(msg) {
    if (!els.errorMsg) return;
    if (!msg) {
      els.errorMsg.textContent = '';
      els.errorMsg.classList.add('hidden');
      return;
    }
    els.errorMsg.textContent = msg;
    els.errorMsg.classList.remove('hidden');
  }

  async function refreshAudioDevices() {
    if (!els.deviceSelect || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return;
    }
    try {
      const prev = els.deviceSelect.value;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = devices.filter((d) => d.kind === 'audioinput');
      els.deviceSelect.innerHTML = '';

      const autoOpt = document.createElement('option');
      autoOpt.value = '';
      autoOpt.textContent = audioInputs.length
        ? 'Default / System USB Audio Input'
        : 'Default Audio Input';
      els.deviceSelect.appendChild(autoOpt);

      audioInputs.forEach((dev, i) => {
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        opt.textContent = dev.label || `Audio Input ${i + 1}`;
        els.deviceSelect.appendChild(opt);
      });

      if (prev && audioInputs.some((d) => d.deviceId === prev)) {
        els.deviceSelect.value = prev;
      }
    } catch (_) {}
  }

  function createWorkletProcessorUrl() {
    const code = `
      class MultiChannelCaptureProcessor extends AudioWorkletProcessor {
        process(inputs) {
          const input = inputs[0];
          if (input && input.length > 0 && input[0].length > 0) {
            const frames = input[0].length;
            const chCount = Math.min(4, input.length);
            const payload = [];
            const transfers = [];
            for (let c = 0; c < chCount; c++) {
              const copy = new Float32Array(frames);
              copy.set(input[c]);
              payload.push(copy);
              transfers.push(copy.buffer);
            }
            this.port.postMessage({ channels: payload, activeChannels: chCount }, transfers);
          }
          return true;
        }
      }
      registerProcessor('mddriven-multichannel-capture', MultiChannelCaptureProcessor);
    `;
    const blob = new Blob([code], { type: 'application/javascript' });
    return URL.createObjectURL(blob);
  }

  function concatChunks(chunks, totalLen) {
    const out = new Float32Array(totalLen);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  function rebuildLiveFilters() {
    recState.liveFilters = [];
    for (let c = 0; c < NUM_CHANNELS; c++) {
      recState.liveFilters.push(
        global.SignalDsp.createButterworthBandpass(
          recState.sampleRate,
          recState.bpLowHz,
          recState.bpHighHz,
          recState.bpOrder
        )
      );
    }
  }

  function updateBandpassUiAndRefilter(refilterCompleted = true) {
    const nyquistLimit = Math.floor((recState.sampleRate || 44100) * 0.45);
    let lo = Math.max(5, Math.min(1500, Math.round(Number(recState.bpLowHz) || 100)));
    let hi = Math.min(nyquistLimit, Math.max(lo + 20, Math.round(Number(recState.bpHighHz) || 2000)));
    if (lo >= hi - 20) lo = Math.max(5, hi - 20);

    recState.bpLowHz = lo;
    recState.bpHighHz = hi;

    if (els.bpLowRange) els.bpLowRange.value = String(lo);
    if (els.bpLowInput) els.bpLowInput.value = String(lo);
    if (els.bpHighRange) {
      els.bpHighRange.max = String(Math.min(10000, nyquistLimit));
      els.bpHighRange.value = String(hi);
    }
    if (els.bpHighInput) {
      els.bpHighInput.max = String(Math.min(10000, nyquistLimit));
      els.bpHighInput.value = String(hi);
    }
    if (els.bpSummary) {
      els.bpSummary.textContent = `${lo} – ${hi.toLocaleString()} Hz · ${recState.bpOrder}th Order`;
    }
    document.querySelectorAll('[data-bp-order]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.bpOrder) === recState.bpOrder);
    });

    if (recState.status === 'recording' || recState.status === 'paused') {
      recState.liveFilters.forEach((f) =>
        f.updateParams(recState.sampleRate, lo, hi, recState.bpOrder)
      );
    }

    if (refilterCompleted && recState.rawChannels && recState.totalSamples > 0) {
      recState.dspChannels = recState.rawChannels.map((raw) =>
        global.SignalDsp.applyButterworthBandpass(
          raw,
          recState.sampleRate,
          lo,
          hi,
          recState.bpOrder
        )
      );
      renderAllStackedChannels();
    }
  }

  function handleIncomingAudioFrame(channelArrays, activeCount) {
    if (recState.status !== 'recording') return;
    if (!channelArrays || !channelArrays.length) return;
    const frames = channelArrays[0].length;
    if (frames <= 0) return;

    recState.activeHwChannels = Math.max(recState.activeHwChannels, Math.min(NUM_CHANNELS, activeCount || channelArrays.length));

    for (let c = 0; c < NUM_CHANNELS; c++) {
      let rawChunk;
      if (c < channelArrays.length && channelArrays[c]) {
        rawChunk = channelArrays[c];
      } else {
        rawChunk = new Float32Array(frames);
      }
      recState.rawChunks[c].push(rawChunk);
      const filter = recState.liveFilters[c];
      const dspChunk = filter ? filter.process(rawChunk) : rawChunk.slice();
      recState.dspChunks[c].push(dspChunk);

      let peak = 0;
      for (let i = 0; i < rawChunk.length; i += 4) {
        const a = Math.abs(rawChunk[i]);
        if (a > peak) peak = a;
      }
      if (channelRows[c] && channelRows[c].levelFill) {
        const pct = Math.min(100, Math.round(peak * 180));
        channelRows[c].levelFill.style.width = `${pct}%`;
      }
    }

    recState.totalSamples += frames;
    updateHardwareAndStatusText();
  }

  function cleanupAudioGraph() {
    if (recState.captureNode) {
      try {
        recState.captureNode.disconnect();
      } catch (_) {}
      if (recState.captureNode.port) {
        recState.captureNode.port.onmessage = null;
      }
      recState.captureNode.onaudioprocess = null;
      recState.captureNode = null;
    }
    if (recState.sourceNode) {
      try {
        recState.sourceNode.disconnect();
      } catch (_) {}
      recState.sourceNode = null;
    }
    if (recState.silentGain) {
      try {
        recState.silentGain.disconnect();
      } catch (_) {}
      recState.silentGain = null;
    }
    if (recState.mediaStream) {
      recState.mediaStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (_) {}
      });
      recState.mediaStream = null;
    }
    if (recState.audioCtx) {
      try {
        recState.audioCtx.close();
      } catch (_) {}
      recState.audioCtx = null;
    }
    if (recState.workletUrl) {
      URL.revokeObjectURL(recState.workletUrl);
      recState.workletUrl = null;
    }
    channelRows.forEach((r) => {
      if (r.levelFill) r.levelFill.style.width = '0%';
    });
  }

  async function startRecording() {
    showError('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showError('Your browser does not support Web Audio microphone capture (getUserMedia).');
      return;
    }

    // Reset previous buffers on fresh start
    cleanupAudioGraph();
    recState.rawChunks = [[], [], [], []];
    recState.dspChunks = [[], [], [], []];
    recState.rawChannels = null;
    recState.dspChannels = null;
    recState.totalSamples = 0;
    recState.activeHwChannels = 0;
    recState.annotations = [];
    recState.activeAnnotation = null;
    recState.selectedAnnId = null;
    recState.viewStartSec = 0;
    recState.viewEndSec = 0;

    if (els.filenameInput && !els.filenameInput.value.trim()) {
      els.filenameInput.value = defaultFilename();
    }

    const selectedDeviceId = els.deviceSelect ? els.deviceSelect.value : '';
    const audioConstraints = {
      channelCount: { ideal: NUM_CHANNELS },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    if (selectedDeviceId) {
      audioConstraints.deviceId = { exact: selectedDeviceId };
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    } catch (err) {
      showError(
        err && err.message
          ? `Could not access audio input: ${err.message}`
          : 'Microphone / USB audio permission was denied or unavailable.'
      );
      syncRecorderControls();
      return;
    }

    recState.mediaStream = stream;
    await refreshAudioDevices();

    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    const ctx = new AudioCtx();
    recState.audioCtx = ctx;
    recState.sampleRate = ctx.sampleRate || 44100;
    rebuildLiveFilters();
    updateBandpassUiAndRefilter(false);

    const source = ctx.createMediaStreamSource(stream);
    try {
      source.channelCountMode = 'explicit';
      source.channelInterpretation = 'discrete';
    } catch (_) {}
    recState.sourceNode = source;

    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(ctx.destination);
    recState.silentGain = silentGain;

    let workletReady = false;
    if (ctx.audioWorklet && typeof URL.createObjectURL === 'function') {
      try {
        recState.workletUrl = createWorkletProcessorUrl();
        await ctx.audioWorklet.addModule(recState.workletUrl);
        const workletNode = new AudioWorkletNode(ctx, 'mddriven-multichannel-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: NUM_CHANNELS,
          channelCountMode: 'explicit',
          channelInterpretation: 'discrete',
        });
        workletNode.port.onmessage = (ev) => {
          if (ev.data && ev.data.channels) {
            handleIncomingAudioFrame(ev.data.channels, ev.data.activeChannels);
          }
        };
        source.connect(workletNode);
        workletNode.connect(silentGain);
        recState.captureNode = workletNode;
        workletReady = true;
      } catch (_) {
        if (recState.workletUrl) {
          URL.revokeObjectURL(recState.workletUrl);
          recState.workletUrl = null;
        }
      }
    }

    if (!workletReady) {
      const proc = ctx.createScriptProcessor(4096, NUM_CHANNELS, NUM_CHANNELS);
      proc.onaudioprocess = (ev) => {
        const buf = ev.inputBuffer;
        const chCount = Math.min(NUM_CHANNELS, buf.numberOfChannels);
        const copies = [];
        for (let c = 0; c < chCount; c++) {
          copies.push(new Float32Array(buf.getChannelData(c)));
        }
        handleIncomingAudioFrame(copies, chCount);
      };
      source.connect(proc);
      proc.connect(silentGain);
      recState.captureNode = proc;
    }

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    recState.status = 'recording';
    renderAnnotationsList();
    renderPresets();
    syncRecorderControls();
    startRenderLoop();
  }

  async function togglePauseResume() {
    if (recState.status === 'recording') {
      recState.status = 'paused';
      if (recState.audioCtx && recState.audioCtx.state === 'running') {
        try {
          await recState.audioCtx.suspend();
        } catch (_) {}
      }
      stopRenderLoop();
      updateSnapshotForPausedView();
      syncRecorderControls();
      renderAllStackedChannels();
    } else if (recState.status === 'paused') {
      if (recState.audioCtx && recState.audioCtx.state === 'suspended') {
        try {
          await recState.audioCtx.resume();
        } catch (_) {}
      }
      recState.status = 'recording';
      syncRecorderControls();
      startRenderLoop();
    }
  }

  function updateSnapshotForPausedView() {
    if (recState.totalSamples <= 0) return;
    recState.rawChannels = recState.rawChunks.map((chunks) => concatChunks(chunks, recState.totalSamples));
    recState.dspChannels = recState.rawChannels.map((raw) =>
      global.SignalDsp.applyButterworthBandpass(
        raw,
        recState.sampleRate,
        recState.bpLowHz,
        recState.bpHighHz,
        recState.bpOrder
      )
    );
  }

  function finalizeActiveAnnotation(atSec) {
    if (!recState.activeAnnotation) return;
    const end = Math.max(recState.activeAnnotation.start + 0.05, Number(atSec) || 0);
    recState.annotations.push({
      id: Date.now() + Math.random(),
      start: recState.activeAnnotation.start,
      end,
      label: recState.activeAnnotation.label,
    });
    recState.activeAnnotation = null;
  }

  function stopRecording() {
    if (recState.status !== 'recording' && recState.status !== 'paused') return;
    stopRenderLoop();
    const endSec = currentDurationSec();
    finalizeActiveAnnotation(endSec);

    cleanupAudioGraph();

    if (recState.totalSamples > 0) {
      recState.rawChannels = recState.rawChunks.map((chunks) => concatChunks(chunks, recState.totalSamples));
      recState.dspChannels = recState.rawChannels.map((raw) =>
        global.SignalDsp.applyButterworthBandpass(
          raw,
          recState.sampleRate,
          recState.bpLowHz,
          recState.bpHighHz,
          recState.bpOrder
        )
      );
      recState.status = 'recorded';
      recState.viewStartSec = 0;
      recState.viewEndSec = currentDurationSec();
    } else {
      recState.status = 'idle';
      recState.viewStartSec = 0;
      recState.viewEndSec = 0;
    }

    renderAnnotationsList();
    renderPresets();
    syncRecorderControls();
    resizeAllStackedCanvases();
    renderAllStackedChannels();
  }

  function clearRecording() {
    stopRenderLoop();
    cleanupAudioGraph();
    recState.status = 'idle';
    recState.totalSamples = 0;
    recState.activeHwChannels = 0;
    recState.rawChunks = [[], [], [], []];
    recState.dspChunks = [[], [], [], []];
    recState.rawChannels = null;
    recState.dspChannels = null;
    recState.annotations = [];
    recState.activeAnnotation = null;
    recState.selectedAnnId = null;
    recState.viewStartSec = 0;
    recState.viewEndSec = 0;
    if (els.filenameInput) els.filenameInput.value = defaultFilename();
    showError('');
    renderAnnotationsList();
    renderPresets();
    syncRecorderControls();
    renderAllStackedChannels();
  }

  function triggerLiveAnnotation(labelRaw) {
    const label = String(labelRaw || '').trim();
    if (!label) return;
    const isActiveRec = recState.status === 'recording' || recState.status === 'paused';
    const isRecorded = recState.status === 'recorded' && currentDurationSec() > 0;
    if (!isActiveRec && !isRecorded) return;

    const nowSec = currentDurationSec();

    if (isActiveRec) {
      if (recState.activeAnnotation && recState.activeAnnotation.label === label) {
        finalizeActiveAnnotation(nowSec);
      } else {
        if (recState.activeAnnotation) {
          finalizeActiveAnnotation(nowSec);
        }
        recState.activeAnnotation = { start: nowSec, label };
      }
    } else {
      // Allow adding an annotation spanning the active view window (or trailing 2s) once stopped
      const spanStart = recState.viewEndSec > recState.viewStartSec ? recState.viewStartSec : Math.max(0, nowSec - 2);
      const spanEnd = recState.viewEndSec > spanStart ? recState.viewEndSec : nowSec;
      recState.annotations.push({
        id: Date.now() + Math.random(),
        start: spanStart,
        end: spanEnd,
        label,
      });
    }

    renderAnnotationsList();
    renderPresets();
    syncRecorderControls();
    renderAllStackedChannels();
  }

  function startRenderLoop() {
    stopRenderLoop();
    const tick = () => {
      if (recState.status !== 'recording') return;
      renderAllStackedChannels();
      recState.rafId = requestAnimationFrame(tick);
    };
    recState.rafId = requestAnimationFrame(tick);
  }

  function stopRenderLoop() {
    if (recState.rafId) {
      cancelAnimationFrame(recState.rafId);
      recState.rafId = null;
    }
  }

  function updateHardwareAndStatusText() {
    const dur = currentDurationSec();
    if (els.timer) {
      els.timer.textContent = formatDurationClock(dur);
    }
    if (els.samplesMeta) {
      els.samplesMeta.textContent = `${recState.totalSamples.toLocaleString()} samples`;
    }
    if (els.hardwareMeta) {
      if (recState.activeHwChannels > 0) {
        const srKhz = (recState.sampleRate / 1000).toFixed(1);
        const padNote =
          recState.activeHwChannels < NUM_CHANNELS
            ? ` (${recState.activeHwChannels} HW ch active; remaining zero-padded)`
            : ' (4 USB channels active)';
        els.hardwareMeta.textContent = `${NUM_CHANNELS} Channels · ${srKhz} kHz${padNote}`;
      } else {
        els.hardwareMeta.textContent = 'Select your 4-channel USB audio device and press Start';
      }
    }
  }

  function syncRecorderControls() {
    const isRec = recState.status === 'recording';
    const isPaused = recState.status === 'paused';
    const isLive = isRec || isPaused;
    const isRecorded = recState.status === 'recorded' && recState.totalSamples > 0;

    if (els.statusBadge) {
      els.statusBadge.dataset.status = recState.status;
      els.statusBadge.textContent =
        isRec ? 'Recording' : isPaused ? 'Paused' : isRecorded ? 'Recorded' : 'Ready';
    }

    if (els.deviceSelect) els.deviceSelect.disabled = isLive;
    if (els.refreshDevicesBtn) els.refreshDevicesBtn.disabled = isLive;

    if (els.startBtn) {
      els.startBtn.disabled = isLive;
      els.startBtn.classList.toggle('is-live', isRec);
    }
    if (els.pauseBtn) {
      els.pauseBtn.disabled = !isLive;
      els.pauseBtn.textContent = isPaused ? 'Resume' : 'Pause';
    }
    if (els.stopBtn) els.stopBtn.disabled = !isLive;
    if (els.discardBtn) els.discardBtn.disabled = isLive || recState.totalSamples === 0;
    if (els.downloadBtn) els.downloadBtn.disabled = !isRecorded;

    document.querySelectorAll('[data-rec-signal]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.recSignal === recState.signalMode);
    });

    if (els.finishAnnBtn) {
      els.finishAnnBtn.classList.toggle('hidden', !recState.activeAnnotation);
    }
    if (els.activeAnnStatus) {
      if (recState.activeAnnotation) {
        els.activeAnnStatus.textContent = `Marking "${recState.activeAnnotation.label}" from ${recState.activeAnnotation.start.toFixed(1)}s — click again or Stop to end`;
      } else if (isLive) {
        els.activeAnnStatus.textContent = 'Recording active — tap a preset or add a custom label to mark an event';
      } else if (isRecorded) {
        els.activeAnnStatus.textContent = 'Recording complete — click a preset to tag the selected window, or download .npz';
      } else {
        els.activeAnnStatus.textContent = 'Start recording to capture live timestamped annotations';
      }
    }

    if (els.resetZoomBtn) {
      const zoomed =
        isRecorded &&
        (recState.viewStartSec > 0.01 || recState.viewEndSec < currentDurationSec() - 0.01);
      els.resetZoomBtn.classList.toggle('hidden', !zoomed);
    }

    updateHardwareAndStatusText();
  }

  function renderPresets() {
    if (!els.presetBtnsWrap) return;
    els.presetBtnsWrap.innerHTML = '';
    const disabled = recState.status === 'idle';

    PRESET_LABELS.forEach((label) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rec-preset-btn';
      btn.disabled = disabled;
      const isActive = recState.activeAnnotation && recState.activeAnnotation.label === label;
      const color = getAnnotationPaletteColor(label);

      btn.style.setProperty('--ann-color', color.text);
      btn.style.setProperty('--ann-bg', color.pillBg);
      btn.style.setProperty('--ann-border', color.stroke);
      btn.style.setProperty('--ann-solid', color.solid);
      btn.classList.toggle('active', Boolean(isActive));

      const dot = document.createElement('span');
      dot.className = 'ann-dot';
      dot.style.background = isActive ? '#ffffff' : color.solid;

      const txt = document.createElement('span');
      txt.textContent = label;

      btn.appendChild(dot);
      btn.appendChild(txt);
      btn.addEventListener('click', () => triggerLiveAnnotation(label));
      els.presetBtnsWrap.appendChild(btn);
    });

    if (els.customAnnBtn) els.customAnnBtn.disabled = disabled;
    if (els.customAnnInput) els.customAnnInput.disabled = disabled;
  }

  function renderAnnotationsList() {
    if (!els.annList) return;
    els.annList.innerHTML = '';
    const count = recState.annotations.length + (recState.activeAnnotation ? 1 : 0);
    if (els.annCountMeta) {
      els.annCountMeta.textContent = `${recState.annotations.length} saved`;
    }

    if (count === 0) {
      els.annList.innerHTML = '<span class="rec-ann-empty">No annotations recorded yet.</span>';
      return;
    }

    recState.annotations.forEach((ann, idx) => {
      const color = getAnnotationPaletteColor(ann.label);
      const pill = document.createElement('div');
      pill.className = `rec-ann-pill${recState.selectedAnnId === ann.id ? ' active' : ''}`;
      pill.style.setProperty('--ann-color', color.text);
      pill.style.setProperty('--ann-bg', color.pillBg);
      pill.style.setProperty('--ann-border', color.stroke);
      pill.style.setProperty('--ann-solid', color.solid);

      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'rec-ann-jump';
      const dot = document.createElement('span');
      dot.className = 'ann-dot';
      dot.style.background = recState.selectedAnnId === ann.id ? '#ffffff' : color.solid;
      const text = document.createElement('span');
      text.textContent = `${ann.label}  ${ann.start.toFixed(2)}s – ${ann.end.toFixed(2)}s`;
      jumpBtn.appendChild(dot);
      jumpBtn.appendChild(text);
      jumpBtn.addEventListener('click', () => {
        recState.selectedAnnId = recState.selectedAnnId === ann.id ? null : ann.id;
        if (recState.status === 'recorded' && recState.selectedAnnId === ann.id) {
          const pad = Math.max(0.25, (ann.end - ann.start) * 0.15);
          recState.viewStartSec = Math.max(0, ann.start - pad);
          recState.viewEndSec = Math.min(currentDurationSec(), ann.end + pad);
        }
        renderAnnotationsList();
        syncRecorderControls();
        renderAllStackedChannels();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'rec-ann-del';
      delBtn.textContent = '×';
      delBtn.title = `Remove "${ann.label}"`;
      delBtn.setAttribute('aria-label', `Remove annotation ${ann.label}`);
      delBtn.addEventListener('click', () => {
        recState.annotations.splice(idx, 1);
        if (recState.selectedAnnId === ann.id) recState.selectedAnnId = null;
        renderAnnotationsList();
        renderAllStackedChannels();
      });

      pill.appendChild(jumpBtn);
      pill.appendChild(delBtn);
      els.annList.appendChild(pill);
    });

    if (recState.activeAnnotation) {
      const act = recState.activeAnnotation;
      const color = getAnnotationPaletteColor(act.label);
      const pill = document.createElement('div');
      pill.className = 'rec-ann-pill is-live-active';
      pill.style.setProperty('--ann-color', color.text);
      pill.style.setProperty('--ann-bg', color.pillBg);
      pill.style.setProperty('--ann-border', color.stroke);
      pill.style.setProperty('--ann-solid', color.solid);
      const span = document.createElement('span');
      span.className = 'rec-ann-jump';
      span.textContent = `● ${act.label}  ${act.start.toFixed(2)}s – recording…`;
      pill.appendChild(span);
      els.annList.appendChild(pill);
    }
  }

  function buildStackedChannelsDom() {
    if (!els.stackedChannels) return;
    els.stackedChannels.innerHTML = '';
    channelRows = [];

    for (let ch = 0; ch < NUM_CHANNELS; ch++) {
      const row = document.createElement('div');
      row.className = 'rec-channel-row';

      const head = document.createElement('div');
      head.className = 'rec-channel-head';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'rec-channel-title-group';
      const badge = document.createElement('span');
      badge.className = 'channel-id-pill';
      badge.textContent = CHANNEL_LABELS[ch];
      const name = document.createElement('span');
      name.className = 'channel-name';
      name.textContent = SENSOR_NAMES[ch];
      titleGroup.appendChild(badge);
      titleGroup.appendChild(name);

      const meterWrap = document.createElement('div');
      meterWrap.className = 'rec-level-meter';
      meterWrap.title = `${CHANNEL_LABELS[ch]} input level`;
      const meterFill = document.createElement('div');
      meterFill.className = 'rec-level-fill';
      meterWrap.appendChild(meterFill);

      head.appendChild(titleGroup);
      head.appendChild(meterWrap);

      const canvasWrap = document.createElement('div');
      canvasWrap.className = 'rec-canvas-wrap';
      const canvas = document.createElement('canvas');
      canvas.className = 'rec-channel-canvas';
      canvas.height = 128;
      canvasWrap.appendChild(canvas);

      row.appendChild(head);
      row.appendChild(canvasWrap);
      els.stackedChannels.appendChild(row);

      attachCanvasInteractions(canvas);
      channelRows.push({ row, canvas, canvasWrap, levelFill: meterFill });
    }
  }

  function attachCanvasInteractions(canvas) {
    canvas.addEventListener('pointerdown', (e) => {
      if (recState.status !== 'recorded' || e.button !== 0) return;
      const rect = canvas.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      recState.liveDrag = { startFrac: frac, endFrac: frac, active: false };
      canvas.setPointerCapture(e.pointerId);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!recState.liveDrag) return;
      const rect = canvas.getBoundingClientRect();
      recState.liveDrag.endFrac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      if (Math.abs(recState.liveDrag.endFrac - recState.liveDrag.startFrac) > 0.015) {
        recState.liveDrag.active = true;
      }
      renderAllStackedChannels();
    });

    canvas.addEventListener('pointerup', () => {
      if (!recState.liveDrag) return;
      const drag = recState.liveDrag;
      recState.liveDrag = null;
      if (drag.active && recState.status === 'recorded') {
        const span = recState.viewEndSec - recState.viewStartSec;
        const a = Math.min(drag.startFrac, drag.endFrac);
        const b = Math.max(drag.startFrac, drag.endFrac);
        const nextStart = recState.viewStartSec + a * span;
        const nextEnd = recState.viewStartSec + b * span;
        if (nextEnd - nextStart >= 0.05) {
          recState.viewStartSec = nextStart;
          recState.viewEndSec = nextEnd;
        }
        syncRecorderControls();
      }
      renderAllStackedChannels();
    });

    canvas.addEventListener('dblclick', () => {
      if (recState.status !== 'recorded') return;
      recState.viewStartSec = 0;
      recState.viewEndSec = currentDurationSec();
      syncRecorderControls();
      renderAllStackedChannels();
    });
  }

  function resizeAllStackedCanvases() {
    const dpr = window.devicePixelRatio || 1;
    channelRows.forEach((item) => {
      const rect = item.canvasWrap.getBoundingClientRect();
      const w = Math.max(240, Math.floor(rect.width));
      const h = 128;
      item.canvas.width = Math.floor(w * dpr);
      item.canvas.height = Math.floor(h * dpr);
      item.canvas.style.width = `${w}px`;
      item.canvas.style.height = `${h}px`;
    });
  }

  function getWindowSliceFromChunks(chunks, startIdx, endIdx) {
    const len = Math.max(0, endIdx - startIdx);
    const out = new Float32Array(len);
    if (!chunks || chunks.length === 0 || len === 0) return out;
    let pos = 0;
    let writePtr = 0;
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const chunkStart = pos;
      const chunkEnd = pos + c.length;
      pos = chunkEnd;
      if (chunkEnd <= startIdx) continue;
      if (chunkStart >= endIdx) break;
      const copyFrom = Math.max(0, startIdx - chunkStart);
      const copyTo = Math.min(c.length, endIdx - chunkStart);
      const slice = c.subarray(copyFrom, copyTo);
      out.set(slice, writePtr);
      writePtr += slice.length;
    }
    return out;
  }

  function drawTraceEnvelope(ctx, samples, padLeft, plotW, midY, halfH, scaleAbs, color, lineWidth) {
    if (!samples || samples.length === 0) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    const len = samples.length;
    for (let px = 0; px < plotW; px++) {
      const idxA = Math.floor((px / plotW) * len);
      const idxB = Math.max(idxA + 1, Math.floor(((px + 1) / plotW) * len));
      const end = Math.min(len, idxB);
      let mn = Infinity;
      let mx = -Infinity;
      const step = end - idxA > 200 ? Math.floor((end - idxA) / 100) : 1;
      for (let i = idxA; i < end; i += step) {
        const v = samples[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      if (mn === Infinity) {
        mn = 0;
        mx = 0;
      }
      const x = padLeft + px + 0.5;
      const yTop = midY - Math.max(-1, Math.min(1, mx / scaleAbs)) * halfH;
      const yBot = midY - Math.max(-1, Math.min(1, mn / scaleAbs)) * halfH;
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, Math.abs(yBot - yTop) < 1 ? yTop + 1 : yBot);
    }
    ctx.stroke();
  }

  function renderAllStackedChannels() {
    if (!channelRows.length || (els.recordPage && els.recordPage.classList.contains('hidden'))) {
      return;
    }

    const totalDur = currentDurationSec();
    let vStart = 0;
    let vEnd = LIVE_WINDOW_SEC;
    if (recState.status === 'recording' || recState.status === 'paused') {
      vEnd = Math.max(LIVE_WINDOW_SEC, totalDur);
      vStart = Math.max(0, vEnd - LIVE_WINDOW_SEC);
    } else if (recState.status === 'recorded') {
      vStart = Math.max(0, recState.viewStartSec);
      vEnd = recState.viewEndSec > vStart ? recState.viewEndSec : Math.max(1, totalDur);
    }

    if (els.viewWindowMeta) {
      if (recState.status === 'recording') {
        els.viewWindowMeta.textContent = `Live window · ${formatSec(vStart)} – ${formatSec(totalDur)}`;
      } else if (recState.status === 'paused') {
        els.viewWindowMeta.textContent = `Paused · ${formatSec(totalDur)} recorded`;
      } else if (recState.status === 'recorded') {
        els.viewWindowMeta.textContent = `Viewing ${formatSec(vStart)} – ${formatSec(vEnd)} of ${formatSec(totalDur)}`;
      } else {
        els.viewWindowMeta.textContent = 'Ready to record 4 stacked channels';
      }
    }

    const bgCanvas = getCssVar('--bg-canvas') || '#f8fafc';
    const gridLine = getCssVar('--grid-line') || 'rgba(148, 163, 184, 0.2)';
    const zeroLine = getCssVar('--zero-line') || 'rgba(148, 163, 184, 0.45)';
    const textMuted = getCssVar('--text-muted') || '#64748b';
    const rawColor =
      recState.signalMode === 'overlay'
        ? getCssVar('--signal-raw-overlay')
        : getCssVar('--signal-raw');
    const dspColor =
      recState.signalMode === 'overlay'
        ? getCssVar('--signal-dsp-overlay')
        : getCssVar('--signal-dsp');
    const selFill = getCssVar('--selection-fill') || 'rgba(20, 150, 154, 0.16)';
    const selStroke = getCssVar('--selection-stroke') || 'rgba(20, 150, 154, 0.72)';

    const startSample = Math.max(0, Math.floor(vStart * recState.sampleRate));
    const endSample = Math.min(recState.totalSamples, Math.ceil(vEnd * recState.sampleRate));

    const dpr = window.devicePixelRatio || 1;
    const allAnnotations = recState.activeAnnotation
      ? [...recState.annotations, { ...recState.activeAnnotation, end: Math.max(recState.activeAnnotation.start, totalDur), id: '__live__' }]
      : recState.annotations;

    for (let ch = 0; ch < NUM_CHANNELS; ch++) {
      const row = channelRows[ch];
      const canvas = row.canvas;
      if (canvas.width === 0) resizeAllStackedCanvases();
      const ctx = canvas.getContext('2d');
      const W = canvas.width / dpr;
      const H = canvas.height / dpr;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = bgCanvas;
      ctx.fillRect(0, 0, W, H);

      const padLeft = 10;
      const padRight = 10;
      const padTop = 10;
      const padBottom = ch === NUM_CHANNELS - 1 ? 22 : 10;
      const plotW = Math.max(40, W - padLeft - padRight);
      const plotH = Math.max(40, H - padTop - padBottom);
      const midY = padTop + plotH / 2;
      const halfH = plotH * 0.44;
      const viewSpan = Math.max(0.05, vEnd - vStart);

      // Horizontal zero & gridlines
      ctx.strokeStyle = gridLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, midY - halfH * 0.65);
      ctx.lineTo(padLeft + plotW, midY - halfH * 0.65);
      ctx.moveTo(padLeft, midY + halfH * 0.65);
      ctx.lineTo(padLeft + plotW, midY + halfH * 0.65);
      ctx.stroke();

      ctx.strokeStyle = zeroLine;
      ctx.beginPath();
      ctx.moveTo(padLeft, midY);
      ctx.lineTo(padLeft + plotW, midY);
      ctx.stroke();

      // Shaded annotation bands
      allAnnotations.forEach((ann) => {
        if (ann.end < vStart || ann.start > vEnd) return;
        const x1 = padLeft + Math.max(0, (ann.start - vStart) / viewSpan) * plotW;
        const x2 = padLeft + Math.min(1, (ann.end - vStart) / viewSpan) * plotW;
        const bw = Math.max(2, x2 - x1);
        const col = getAnnotationPaletteColor(ann.label);
        ctx.fillStyle = col.fill;
        ctx.fillRect(x1, padTop, bw, plotH);

        ctx.strokeStyle = col.stroke;
        ctx.lineWidth = recState.selectedAnnId === ann.id ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(x1, padTop);
        ctx.lineTo(x1, padTop + plotH);
        ctx.moveTo(x1 + bw, padTop);
        ctx.lineTo(x1 + bw, padTop + plotH);
        ctx.stroke();

        if (ch === 0 && bw > 24) {
          ctx.fillStyle = col.text;
          ctx.font = '600 10px Inter, sans-serif';
          ctx.fillText(ann.label, x1 + 5, padTop + 12, bw - 8);
        }
      });

      // Extract signal slices
      let rawSlice = null;
      let dspSlice = null;
      if (recState.totalSamples > 0 && endSample > startSample) {
        if (recState.rawChannels && recState.status !== 'recording') {
          rawSlice = recState.rawChannels[ch].subarray(startSample, endSample);
          dspSlice = recState.dspChannels ? recState.dspChannels[ch].subarray(startSample, endSample) : rawSlice;
        } else {
          rawSlice = getWindowSliceFromChunks(recState.rawChunks[ch], startSample, endSample);
          dspSlice = getWindowSliceFromChunks(recState.dspChunks[ch], startSample, endSample);
        }
      }

      if (rawSlice && rawSlice.length > 0) {
        let peak = 0.02;
        const checkSlice = (arr) => {
          const step = arr.length > 4000 ? Math.floor(arr.length / 2000) : 1;
          for (let i = 0; i < arr.length; i += step) {
            const a = Math.abs(arr[i]);
            if (a > peak) peak = a;
          }
        };
        if (recState.signalMode !== 'dsp') checkSlice(rawSlice);
        if (recState.signalMode !== 'raw' && dspSlice) checkSlice(dspSlice);

        if (recState.signalMode === 'raw') {
          drawTraceEnvelope(ctx, rawSlice, padLeft, plotW, midY, halfH, peak, rawColor, 1.25);
        } else if (recState.signalMode === 'dsp') {
          drawTraceEnvelope(ctx, dspSlice, padLeft, plotW, midY, halfH, peak, dspColor, 1.25);
        } else {
          drawTraceEnvelope(ctx, rawSlice, padLeft, plotW, midY, halfH, peak, rawColor, 1.15);
          drawTraceEnvelope(ctx, dspSlice, padLeft, plotW, midY, halfH, peak, dspColor, 1.25);
        }
      }

      // Active drag-to-zoom highlight
      if (recState.liveDrag && recState.liveDrag.active) {
        const x1 = padLeft + Math.min(recState.liveDrag.startFrac, recState.liveDrag.endFrac) * plotW;
        const x2 = padLeft + Math.max(recState.liveDrag.startFrac, recState.liveDrag.endFrac) * plotW;
        ctx.fillStyle = selFill;
        ctx.fillRect(x1, padTop, x2 - x1, plotH);
        ctx.strokeStyle = selStroke;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x1, padTop, x2 - x1, plotH);
      }

      // Bottom time axis labels on last channel
      if (ch === NUM_CHANNELS - 1) {
        ctx.fillStyle = textMuted;
        ctx.font = '500 11px Inter, sans-serif';
        const ticks = 5;
        for (let t = 0; t <= ticks; t++) {
          const frac = t / ticks;
          const timeSec = vStart + frac * viewSpan;
          const x = padLeft + frac * plotW;
          ctx.textAlign = t === 0 ? 'left' : t === ticks ? 'right' : 'center';
          ctx.fillText(formatSec(timeSec), x, H - 5);
        }
      }

      ctx.restore();
    }
  }

  async function downloadRecordedNpz() {
    if (!recState.rawChannels || recState.totalSamples <= 0 || !global.NpzWriter) return;
    showError('');
    const prevText = els.downloadBtn ? els.downloadBtn.textContent : '';
    if (els.downloadBtn) {
      els.downloadBtn.disabled = true;
      els.downloadBtn.textContent = 'Building .npz...';
    }
    try {
      const result = await global.NpzWriter.buildRecordingNpzBlob({
        sampleRate: recState.sampleRate,
        channelNames: CHANNEL_LABELS.slice(),
        rawChannels: recState.rawChannels,
        dspChannels: recState.dspChannels || recState.rawChannels,
        annotations: recState.annotations,
      });

      let fileName = (els.filenameInput && els.filenameInput.value.trim()) || defaultFilename();
      if (!fileName.toLowerCase().endsWith('.npz')) fileName += '.npz';

      const url = URL.createObjectURL(result.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err) {
      showError(err && err.message ? err.message : 'Failed to export .npz archive.');
    } finally {
      if (els.downloadBtn) {
        els.downloadBtn.disabled = recState.totalSamples <= 0;
        els.downloadBtn.textContent = prevText || 'Download .npz';
      }
    }
  }

  function bindEvents() {
    if (els.refreshDevicesBtn) {
      els.refreshDevicesBtn.addEventListener('click', refreshAudioDevices);
    }
    if (els.startBtn) els.startBtn.addEventListener('click', startRecording);
    if (els.pauseBtn) els.pauseBtn.addEventListener('click', togglePauseResume);
    if (els.stopBtn) els.stopBtn.addEventListener('click', stopRecording);
    if (els.discardBtn) els.discardBtn.addEventListener('click', clearRecording);
    if (els.downloadBtn) els.downloadBtn.addEventListener('click', downloadRecordedNpz);

    if (els.finishAnnBtn) {
      els.finishAnnBtn.addEventListener('click', () => {
        finalizeActiveAnnotation(currentDurationSec());
        renderAnnotationsList();
        renderPresets();
        syncRecorderControls();
        renderAllStackedChannels();
      });
    }

    const submitCustomAnnotation = () => {
      if (!els.customAnnInput) return;
      const val = els.customAnnInput.value.trim();
      if (!val) return;
      triggerLiveAnnotation(val);
      els.customAnnInput.value = '';
    };
    if (els.customAnnBtn) els.customAnnBtn.addEventListener('click', submitCustomAnnotation);
    if (els.customAnnInput) {
      els.customAnnInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitCustomAnnotation();
        }
      });
    }

    const bindCutoffControl = (rangeEl, numEl, isLow) => {
      const applyVal = (raw) => {
        if (isLow) recState.bpLowHz = Number(raw);
        else recState.bpHighHz = Number(raw);
        updateBandpassUiAndRefilter(true);
      };
      if (rangeEl) rangeEl.addEventListener('input', (e) => applyVal(e.target.value));
      if (numEl) numEl.addEventListener('change', (e) => applyVal(e.target.value));
    };
    bindCutoffControl(els.bpLowRange, els.bpLowInput, true);
    bindCutoffControl(els.bpHighRange, els.bpHighInput, false);

    document.querySelectorAll('[data-bp-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        recState.bpOrder = Number(btn.dataset.bpOrder) || 4;
        updateBandpassUiAndRefilter(true);
      });
    });

    document.querySelectorAll('[data-rec-signal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        recState.signalMode = btn.dataset.recSignal || 'overlay';
        syncRecorderControls();
        renderAllStackedChannels();
      });
    });

    if (els.resetZoomBtn) {
      els.resetZoomBtn.addEventListener('click', () => {
        if (recState.status !== 'recorded') return;
        recState.viewStartSec = 0;
        recState.viewEndSec = currentDurationSec();
        syncRecorderControls();
        renderAllStackedChannels();
      });
    }

    global.addEventListener('mddriven:themechange', () => {
      renderPresets();
      renderAnnotationsList();
      renderAllStackedChannels();
    });

    global.addEventListener('resize', () => {
      if (els.recordPage && !els.recordPage.classList.contains('hidden')) {
        resizeAllStackedCanvases();
        renderAllStackedChannels();
      }
    });

    if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
      navigator.mediaDevices.addEventListener('devicechange', refreshAudioDevices);
    }
  }

  function init() {
    cacheElements();
    if (!els.recordPage) return;
    if (els.filenameInput) els.filenameInput.value = defaultFilename();
    buildStackedChannelsDom();
    bindEvents();
    renderPresets();
    renderAnnotationsList();
    updateBandpassUiAndRefilter(false);
    syncRecorderControls();
    refreshAudioDevices();
  }

  function onPageShown() {
    refreshAudioDevices();
    resizeAllStackedCanvases();
    renderAllStackedChannels();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  global.RecorderController = {
    onPageShown,
    renderAllStackedChannels,
    getState: () => recState,
  };
})(typeof window !== 'undefined' ? window : globalThis);
