/**
 * Signal processing & visualization math utilities for MDDriven Respiratory Signal Analysis.
 * - Precomputed min/max mipmaps for instant 60fps waveform rendering on millions of samples
 * - Fast radix-2 Cooley-Tukey FFT & STFT spectrogram generator with Hann windowing
 */
(function (global) {
  'use strict';

  const BLOCK_SIZE = 256;

  function computeSignalStatsAndMipmap(samples) {
    if (!samples || samples.length === 0) {
      return {
        min: 0,
        max: 0,
        mean: 0,
        peakAbsCentered: 1,
        blockSize: BLOCK_SIZE,
        blockMins: new Float32Array(0),
        blockMaxs: new Float32Array(0),
      };
    }

    const n = samples.length;
    const numBlocks = Math.ceil(n / BLOCK_SIZE);
    const blockMins = new Float32Array(numBlocks);
    const blockMaxs = new Float32Array(numBlocks);

    let globalMin = Infinity;
    let globalMax = -Infinity;
    let sum = 0;

    for (let b = 0; b < numBlocks; b++) {
      const start = b * BLOCK_SIZE;
      const end = Math.min(n, start + BLOCK_SIZE);
      let bMin = Infinity;
      let bMax = -Infinity;
      for (let i = start; i < end; i++) {
        const v = samples[i];
        if (v < bMin) bMin = v;
        if (v > bMax) bMax = v;
        sum += v;
      }
      blockMins[b] = bMin;
      blockMaxs[b] = bMax;
      if (bMin < globalMin) globalMin = bMin;
      if (bMax > globalMax) globalMax = bMax;
    }

    const mean = sum / n;
    const peakAbsCentered = Math.max(
      Math.abs(globalMax - mean),
      Math.abs(globalMin - mean),
      1e-6
    );

    return {
      min: globalMin,
      max: globalMax,
      mean,
      peakAbsCentered,
      blockSize: BLOCK_SIZE,
      blockMins,
      blockMaxs,
    };
  }

  /**
   * Fast local statistics over [startIdx, endIdx) for dynamic segment scaling.
   */
  function computeSegmentStats(samples, globalStats, startIdx, endIdx) {
    if (!samples || samples.length === 0) {
      return { min: 0, max: 0, mean: 0, peakAbsCentered: 1 };
    }
    const n = samples.length;
    const s0 = Math.max(0, Math.min(n - 1, startIdx));
    const s1 = Math.max(s0 + 1, Math.min(n, endIdx));
    const span = s1 - s0;

    let mn = Infinity;
    let mx = -Infinity;
    let sum = 0;
    let count = 0;

    if (globalStats && globalStats.blockMins.length > 0 && span > globalStats.blockSize * 12) {
      const bs = globalStats.blockSize;
      const bStart = Math.floor(s0 / bs);
      const bEnd = Math.min(globalStats.blockMins.length - 1, Math.floor((s1 - 1) / bs));
      for (let b = bStart; b <= bEnd; b++) {
        if (globalStats.blockMins[b] < mn) mn = globalStats.blockMins[b];
        if (globalStats.blockMaxs[b] > mx) mx = globalStats.blockMaxs[b];
      }
      const step = Math.max(1, Math.floor(span / 4096));
      for (let i = s0; i < s1; i += step) {
        sum += samples[i];
        count++;
      }
    } else {
      for (let i = s0; i < s1; i++) {
        const v = samples[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        sum += v;
      }
      count = span;
    }

    const mean = count > 0 ? sum / count : 0;
    const peakAbsCentered = Math.max(Math.abs(mx - mean), Math.abs(mn - mean), 1e-6);

    return {
      min: mn,
      max: mx,
      mean,
      peakAbsCentered,
    };
  }

  /**
   * Queries [min, max] envelope across [startIdx, endIdx) for each pixel column.
   * Uses mipmap blocks when samplesPerCol >= BLOCK_SIZE * 2 for O(width) rendering.
   */
  function sampleEnvelope(samples, stats, startIdx, endIdx, widthPx, outMins, outMaxs) {
    const n = samples.length;
    const s0 = Math.max(0, Math.min(n - 1, startIdx));
    const s1 = Math.max(s0 + 1, Math.min(n, endIdx));
    const span = s1 - s0;
    const samplesPerPx = span / widthPx;
    const useBlocks = stats && stats.blockMins.length > 0 && samplesPerPx >= stats.blockSize * 1.5;

    for (let px = 0; px < widthPx; px++) {
      const idxA = Math.floor(s0 + (px / widthPx) * span);
      const idxB = Math.max(idxA + 1, Math.floor(s0 + ((px + 1) / widthPx) * span));
      const clampedB = Math.min(n, idxB);

      let mn = Infinity;
      let mx = -Infinity;

      if (useBlocks) {
        const bStart = Math.floor(idxA / stats.blockSize);
        const bEnd = Math.min(stats.blockMins.length - 1, Math.floor((clampedB - 1) / stats.blockSize));
        for (let b = bStart; b <= bEnd; b++) {
          const bMin = stats.blockMins[b];
          const bMax = stats.blockMaxs[b];
          if (bMin < mn) mn = bMin;
          if (bMax > mx) mx = bMax;
        }
      } else {
        // Direct scan; if still moderately wide, stride smartly while keeping accuracy
        const count = clampedB - idxA;
        const step = count > 600 ? Math.floor(count / 300) : 1;
        for (let i = idxA; i < clampedB; i += step) {
          const v = samples[i];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
      }

      outMins[px] = mn;
      outMaxs[px] = mx;
    }
  }

  // Cached FFT twiddle tables & Hann windows by fftSize
  const fftCache = new Map();

  function getFftTables(fftSize) {
    if (fftCache.has(fftSize)) return fftCache.get(fftSize);
    const half = fftSize >> 1;
    const cosTable = new Float32Array(half);
    const sinTable = new Float32Array(half);
    for (let i = 0; i < half; i++) {
      const angle = (-2 * Math.PI * i) / fftSize;
      cosTable[i] = Math.cos(angle);
      sinTable[i] = Math.sin(angle);
    }
    const hann = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
    }
    const bitRev = new Uint32Array(fftSize);
    const bits = Math.round(Math.log2(fftSize));
    for (let i = 0; i < fftSize; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      bitRev[i] = r;
    }
    const entry = { cosTable, sinTable, hann, bitRev };
    fftCache.set(fftSize, entry);
    return entry;
  }

  function fftInPlace(re, im, tables) {
    const n = re.length;
    const { cosTable, sinTable, bitRev } = tables;

    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (j > i) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }

    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        let k = 0;
        for (let j = i; j < i + half; j++) {
          const l = j + half;
          const cos = cosTable[k];
          const sin = sinTable[k];
          const tRe = re[l] * cos - im[l] * sin;
          const tIm = re[l] * sin + im[l] * cos;
          re[l] = re[j] - tRe;
          im[l] = im[j] - tIm;
          re[j] += tRe;
          im[j] += tIm;
          k += step;
        }
      }
    }
  }

  /**
   * Computes a dB magnitude spectrogram matrix for [startSample, endSample).
   * Returns { cols, bins, sampleRate, fftSize, dbData: Float32Array(cols * bins), maxDb, minDb }.
   * Layout: dbData[col * bins + bin], bin 0 = DC, bin bins-1 = Nyquist.
   */
  function computeSpectrogram(samples, sampleRate, startSample, endSample, targetCols, fftSize) {
    const n = samples.length;
    const s0 = Math.max(0, startSample);
    const s1 = Math.min(n, endSample);
    const span = Math.max(fftSize, s1 - s0);
    const cols = Math.max(32, Math.min(targetCols, 480));
    const bins = (fftSize >> 1) + 1;
    const tables = getFftTables(fftSize);
    const hann = tables.hann;

    const re = new Float32Array(fftSize);
    const im = new Float32Array(fftSize);
    const dbData = new Float32Array(cols * bins);

    let maxDb = -160;
    const normFactor = 2.0 / fftSize;

    for (let c = 0; c < cols; c++) {
      const center = s0 + ((c + 0.5) / cols) * span;
      let winStart = Math.round(center - fftSize / 2);
      if (winStart < 0) winStart = 0;
      if (winStart + fftSize > n) winStart = Math.max(0, n - fftSize);

      // Remove local window DC mean so raw uint16 ADC offset does not swamp low bins
      let localSum = 0;
      const validLen = Math.min(fftSize, n - winStart);
      for (let i = 0; i < validLen; i++) {
        localSum += samples[winStart + i];
      }
      const localMean = validLen > 0 ? localSum / validLen : 0;

      for (let i = 0; i < fftSize; i++) {
        const val = i < validLen ? (samples[winStart + i] - localMean) : 0;
        re[i] = val * hann[i];
        im[i] = 0;
      }

      fftInPlace(re, im, tables);

      const colOffset = c * bins;
      for (let b = 0; b < bins; b++) {
        const mag = Math.hypot(re[b], im[b]) * normFactor;
        const db = 20 * Math.log10(mag + 1e-9);
        dbData[colOffset + b] = db;
        if (b > 1 && db > maxDb) maxDb = db;
      }
    }

    return {
      cols,
      bins,
      sampleRate,
      fftSize,
      dbData,
      maxDb,
      minDb: maxDb - 54, // 54 dB dynamic display range for crisp acoustic contrast
    };
  }

  /**
   * 256-entry RGB lookup tables for high-contrast clinical spectrograms
   */
  function buildColormapLut(theme) {
    const lut = new Uint8ClampedArray(256 * 3);
    // Anchors: [t, r, g, b]
    const THEME_ANCHORS = {
      dark: [
        [0.00, 6, 10, 18],      // deep obsidian floor
        [0.20, 18, 34, 78],     // deep indigo-blue
        [0.42, 16, 122, 148],   // vivid cyan-teal
        [0.64, 68, 196, 122],   // bright emerald-mint
        [0.83, 245, 166, 35],   // vivid amber-gold
        [1.00, 255, 244, 194],  // luminous ivory-gold peak
      ],
      'high-contrast': [
        [0.00, 0, 0, 0],        // pure pitch black
        [0.22, 24, 68, 214],    // deep electric cobalt
        [0.48, 0, 245, 212],    // vivid cyan-mint
        [0.76, 184, 255, 0],    // bright neon lime
        [1.00, 255, 255, 255],  // pure white peak
      ],
      pastel: [
        [0.00, 249, 241, 228],  // warm pastel buttercream floor
        [0.24, 134, 212, 198],  // pastel eucalyptus mint
        [0.50, 124, 158, 232],  // pastel periwinkle blue
        [0.76, 224, 114, 166],  // pastel blossom rose
        [1.00, 248, 184, 114],  // pastel apricot peach peak
      ],
      earth: [
        [0.00, 23, 27, 25],     // pine-slate charcoal floor
        [0.24, 62, 90, 112],    // muted slate river blue
        [0.50, 92, 136, 98],    // forest moss green
        [0.76, 188, 118, 78],   // warm terracotta clay
        [1.00, 236, 218, 186],  // warm sandstone parchment peak
      ],
      light: [
        [0.00, 250, 251, 253],  // clean alabaster background
        [0.18, 186, 224, 232],  // crisp ice cyan
        [0.40, 18, 138, 144],   // rich MDDriven clinical teal
        [0.64, 24, 62, 122],    // deep cobalt navy
        [0.84, 186, 42, 66],    // vivid crimson-rose
        [1.00, 235, 148, 16],   // bright burnished amber peak
      ],
    };
    const anchors = THEME_ANCHORS[theme] || THEME_ANCHORS.light;

    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let a = anchors[0];
      let b = anchors[anchors.length - 1];
      for (let k = 0; k < anchors.length - 1; k++) {
        if (t >= anchors[k][0] && t <= anchors[k + 1][0]) {
          a = anchors[k];
          b = anchors[k + 1];
          break;
        }
      }
      const span = Math.max(1e-6, b[0] - a[0]);
      const u = (t - a[0]) / span;
      lut[i * 3 + 0] = Math.round(a[1] + (b[1] - a[1]) * u);
      lut[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * u);
      lut[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * u);
    }
    return lut;
  }

  /**
   * Computes basic time-domain signal statistics over [startIdx, endIdx).
   * - For raw uint16 ADC signals, centered metrics (RMS, std, ZCR, crest) subtract the segment mean.
   * - For zero-mean DSP float signals, RMS is computed directly around 0.
   */
  function computeDetailedStats(samples, startIdx, endIdx, sampleRate, isZeroMean = true) {
    if (!samples || samples.length === 0) {
      return null;
    }
    const n = samples.length;
    const s0 = Math.max(0, Math.min(n - 1, startIdx));
    const s1 = Math.max(s0 + 1, Math.min(n, endIdx));
    const span = s1 - s0;
    const sr = sampleRate > 0 ? sampleRate : 44000;
    const durationSec = span / sr;

    // Step smartly only on huge >1.5M-sample spans to stay <3ms
    const step = span > 1500000 ? Math.floor(span / 750000) : 1;

    let mn = Infinity;
    let mx = -Infinity;
    let sum = 0;
    let count = 0;

    for (let i = s0; i < s1; i += step) {
      const v = samples[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      sum += v;
      count++;
    }

    const mean = count > 0 ? sum / count : 0;
    const refCenter = isZeroMean ? 0 : mean;

    let sumSq = 0;
    let sumSqCentered = 0;
    let peakAbs = 0;
    let zeroCrossings = 0;
    let prevSign = 0;

    for (let i = s0; i < s1; i += step) {
      const v = samples[i];
      const centered = v - mean;
      const refVal = v - refCenter;
      sumSq += refVal * refVal;
      sumSqCentered += centered * centered;
      const absRef = Math.abs(refVal);
      if (absRef > peakAbs) peakAbs = absRef;

      const sign = centered > 0 ? 1 : (centered < 0 ? -1 : 0);
      if (sign !== 0) {
        if (prevSign !== 0 && sign !== prevSign) {
          zeroCrossings++;
        }
        prevSign = sign;
      }
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const std = count > 0 ? Math.sqrt(sumSqCentered / count) : 0;
    const peakToPeak = mx - mn;
    const crestFactor = rms > 1e-9 ? peakAbs / rms : 0;
    const zcrHz = durationSec > 1e-6 ? zeroCrossings / (2 * durationSec) * step : 0;

    return {
      sampleCount: span,
      durationSec,
      mean,
      rms,
      std,
      min: mn,
      max: mx,
      peakAbs,
      peakToPeak,
      crestFactor,
      zcrHz,
    };
  }

  /**
   * Checks whether [rangeStartSec, rangeEndSec] is completely covered by annotations.
   * Returns { hasUnannotated, coveredSec, totalSec, unannotatedSec, coveredPct, intersectingLabels }.
   */
  function checkAnnotationCoverage(annotations, rangeStartSec, rangeEndSec) {
    const start = Math.max(0, rangeStartSec);
    const end = Math.max(start, rangeEndSec);
    const totalSec = end - start;
    if (totalSec <= 1e-6) {
      return {
        hasUnannotated: true,
        coveredSec: 0,
        totalSec: 0,
        unannotatedSec: 0,
        coveredPct: 0,
        intersectingLabels: [],
      };
    }

    if (!annotations || annotations.length === 0) {
      return {
        hasUnannotated: true,
        coveredSec: 0,
        totalSec,
        unannotatedSec: totalSec,
        coveredPct: 0,
        intersectingLabels: [],
      };
    }

    const intervals = [];
    const labelsSet = new Set();
    for (let i = 0; i < annotations.length; i++) {
      const a = annotations[i];
      const s = Math.max(start, a.start);
      const e = Math.min(end, a.end);
      if (e > s + 1e-4) {
        intervals.push([s, e]);
        labelsSet.add(a.label);
      }
    }

    if (intervals.length === 0) {
      return {
        hasUnannotated: true,
        coveredSec: 0,
        totalSec,
        unannotatedSec: totalSec,
        coveredPct: 0,
        intersectingLabels: [],
      };
    }

    intervals.sort((a, b) => a[0] - b[0]);
    const merged = [intervals[0].slice()];
    for (let i = 1; i < intervals.length; i++) {
      const cur = intervals[i];
      const last = merged[merged.length - 1];
      if (cur[0] <= last[1] + 0.005) {
        if (cur[1] > last[1]) last[1] = cur[1];
      } else {
        merged.push(cur.slice());
      }
    }

    let coveredSec = 0;
    for (let i = 0; i < merged.length; i++) {
      coveredSec += merged[i][1] - merged[i][0];
    }
    coveredSec = Math.min(totalSec, coveredSec);
    const unannotatedSec = Math.max(0, totalSec - coveredSec);
    const hasUnannotated = unannotatedSec > 0.02; // 20ms rounding tolerance
    const coveredPct = Math.min(100, (coveredSec / totalSec) * 100);

    return {
      hasUnannotated,
      coveredSec,
      totalSec,
      unannotatedSec,
      coveredPct,
      intersectingLabels: Array.from(labelsSet),
    };
  }

  /**
   * Designs cascaded 2nd-order biquad sections for an Nth-order Butterworth bandpass filter
   * (high-pass at lowHz followed by low-pass at highHz).
   */
  function designButterworthBandpassSections(sampleRate, lowHz, highHz, order = 4) {
    const fs = Number(sampleRate) > 0 ? Number(sampleRate) : 44000;
    const clampedOrder = [2, 4, 6].includes(Number(order)) ? Number(order) : 4;
    const nyquistLimit = fs * 0.45;
    let hi = Math.min(nyquistLimit, Math.max(20, Number(highHz) || 2000));
    let lo = Math.max(2, Math.min(hi - 10, Number(lowHz) || 100));
    if (hi <= lo + 10) hi = Math.min(nyquistLimit, lo + 10);

    const sections = [];
    const numStages = clampedOrder / 2;

    const addStages = (cutoffHz, isHighPass) => {
      const k = Math.tan((Math.PI * cutoffHz) / fs);
      const k2 = k * k;
      for (let i = 0; i < numStages; i++) {
        const theta = (Math.PI * (2 * i + 1)) / (2 * clampedOrder);
        const q = 1 / (2 * Math.cos(theta));
        const norm = 1 / (1 + k / q + k2);
        if (isHighPass) {
          sections.push({
            b0: norm,
            b1: -2 * norm,
            b2: norm,
            a1: 2 * (k2 - 1) * norm,
            a2: (1 - k / q + k2) * norm,
          });
        } else {
          const b0 = k2 * norm;
          sections.push({
            b0,
            b1: 2 * b0,
            b2: b0,
            a1: 2 * (k2 - 1) * norm,
            a2: (1 - k / q + k2) * norm,
          });
        }
      }
    };

    addStages(lo, true);
    addStages(hi, false);
    return { sampleRate: fs, lowHz: lo, highHz: hi, order: clampedOrder, sections };
  }

  /**
   * Creates a stateful streaming Butterworth bandpass filter for real-time audio chunks.
   */
  function createButterworthBandpass(sampleRate, lowHz = 100, highHz = 2000, order = 4) {
    let spec = designButterworthBandpassSections(sampleRate, lowHz, highHz, order);
    let z1 = new Float64Array(spec.sections.length);
    let z2 = new Float64Array(spec.sections.length);

    function reset() {
      z1.fill(0);
      z2.fill(0);
    }

    function updateParams(nextFs, nextLo, nextHi, nextOrder) {
      spec = designButterworthBandpassSections(nextFs, nextLo, nextHi, nextOrder);
      z1 = new Float64Array(spec.sections.length);
      z2 = new Float64Array(spec.sections.length);
    }

    function process(samples, outArray) {
      const n = samples ? samples.length : 0;
      const out = outArray && outArray.length >= n ? outArray : new Float32Array(n);
      const secs = spec.sections;
      const sCount = secs.length;

      for (let i = 0; i < n; i++) {
        let x = samples[i];
        for (let s = 0; s < sCount; s++) {
          const c = secs[s];
          const y = c.b0 * x + z1[s];
          z1[s] = c.b1 * x - c.a1 * y + z2[s];
          z2[s] = c.b2 * x - c.a2 * y;
          x = y;
        }
        out[i] = x;
      }
      return out;
    }

    return {
      getParams: () => ({ ...spec }),
      reset,
      updateParams,
      process,
    };
  }

  /**
   * Filters a complete signal buffer using an adjustable Butterworth bandpass filter.
   */
  function applyButterworthBandpass(samples, sampleRate, lowHz = 100, highHz = 2000, order = 4) {
    if (!samples || samples.length === 0) return new Float32Array(0);
    const filter = createButterworthBandpass(sampleRate, lowHz, highHz, order);
    return filter.process(samples);
  }

  global.SignalDsp = {
    computeSignalStatsAndMipmap,
    computeSegmentStats,
    computeDetailedStats,
    checkAnnotationCoverage,
    sampleEnvelope,
    computeSpectrogram,
    buildColormapLut,
    designButterworthBandpassSections,
    createButterworthBandpass,
    applyButterworthBandpass,
  };
})(typeof window !== 'undefined' ? window : globalThis);
