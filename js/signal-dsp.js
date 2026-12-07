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
      minDb: maxDb - 75, // 75 dB dynamic display range
    };
  }

  /**
   * 256-entry RGB lookup tables for calm, high-legibility clinical spectrograms
   */
  function buildColormapLut(theme) {
    const lut = new Uint8ClampedArray(256 * 3);
    // Anchors: [t, r, g, b]
    const anchors = theme === 'dark'
      ? [
          [0.00, 14, 21, 29],     // deep obsidian slate
          [0.25, 19, 58, 82],     // calm abyssal blue
          [0.52, 22, 138, 148],   // MDDriven cyan-teal
          [0.78, 128, 196, 94],   // MDDriven mint-lime
          [1.00, 244, 210, 114],  // warm gold highlight
        ]
      : [
          [0.00, 246, 248, 251],  // crisp alabaster
          [0.22, 204, 232, 240],  // soft ice sky
          [0.48, 43, 148, 152],   // MDDriven clinical teal
          [0.76, 30, 86, 124],    // deep navy-slate
          [1.00, 196, 134, 34],   // rich burnished gold
        ];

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

  global.SignalDsp = {
    computeSignalStatsAndMipmap,
    computeSegmentStats,
    sampleEnvelope,
    computeSpectrogram,
    buildColormapLut,
  };
})(typeof window !== 'undefined' ? window : globalThis);
