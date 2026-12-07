/**
 * Client-side .npz (ZIP of .npy arrays) parser for MDDriven Respiratory Signal Analysis.
 * Supports stored (method 0) and deflate-compressed (method 8) ZIP entries using native
 * DecompressionStream('deflate-raw'), plus NumPy .npy v1.0/v2.0/v3.0 headers.
 */
(function (global) {
  'use strict';

  const EOCD_SIG = 0x06054b50;
  const CD_SIG = 0x02014b50;
  const LFH_SIG = 0x04034b50;
  const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
  const ZIP64_EOCD_SIG = 0x06064b50;

  const textDecoderAscii = new TextDecoder('latin1');
  const textDecoderUtf8 = new TextDecoder('utf-8');
  const textDecoderUtf32Le = typeof TextDecoder !== 'undefined' ? (() => {
    try { return new TextDecoder('utf-32le'); } catch (_) { return null; }
  })() : null;

  function decodeUtf32Le(bytes) {
    if (textDecoderUtf32Le) {
      return textDecoderUtf32Le.decode(bytes).replace(/\0+$/g, '');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let out = '';
    for (let i = 0; i + 3 < bytes.byteLength; i += 4) {
      const cp = view.getUint32(i, true);
      if (cp === 0) break;
      out += String.fromCodePoint(cp);
    }
    return out;
  }

  function findEocd(view) {
    const minOffset = Math.max(0, view.byteLength - 65557);
    for (let i = view.byteLength - 22; i >= minOffset; i--) {
      if (view.getUint32(i, true) === EOCD_SIG) {
        const commentLen = view.getUint16(i + 20, true);
        if (i + 22 + commentLen === view.byteLength) {
          return i;
        }
      }
    }
    throw new Error('Invalid .npz file: ZIP End of Central Directory not found.');
  }

  function parseZipEntries(buffer) {
    const view = new DataView(buffer);
    const u8 = new Uint8Array(buffer);
    const eocdOffset = findEocd(view);

    let totalEntries = view.getUint16(eocdOffset + 10, true);
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    let cdSize = view.getUint32(eocdOffset + 12, true);

    // Handle ZIP64 if values are saturated
    if (cdOffset === 0xffffffff || totalEntries === 0xffff || cdSize === 0xffffffff) {
      const locOffset = eocdOffset - 20;
      if (locOffset >= 0 && view.getUint32(locOffset, true) === ZIP64_EOCD_LOCATOR_SIG) {
        const z64Offset = Number(view.getBigUint64(locOffset + 8, true));
        if (view.getUint32(z64Offset, true) === ZIP64_EOCD_SIG) {
          totalEntries = Number(view.getBigUint64(z64Offset + 32, true));
          cdSize = Number(view.getBigUint64(z64Offset + 40, true));
          cdOffset = Number(view.getBigUint64(z64Offset + 48, true));
        }
      }
    }

    const entries = [];
    let ptr = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
      if (view.getUint32(ptr, true) !== CD_SIG) {
        throw new Error('Corrupt ZIP central directory.');
      }
      const method = view.getUint16(ptr + 10, true);
      let compSize = view.getUint32(ptr + 20, true);
      let uncompSize = view.getUint32(ptr + 24, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      let lfhOffset = view.getUint32(ptr + 42, true);

      const name = textDecoderUtf8.decode(u8.subarray(ptr + 46, ptr + 46 + nameLen));

      // Check ZIP64 extra field if needed
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || lfhOffset === 0xffffffff) {
        let ep = ptr + 46 + nameLen;
        const epEnd = ep + extraLen;
        while (ep + 4 <= epEnd) {
          const tag = view.getUint16(ep, true);
          const sz = view.getUint16(ep + 2, true);
          if (tag === 0x0001) {
            let fPtr = ep + 4;
            if (uncompSize === 0xffffffff) { uncompSize = Number(view.getBigUint64(fPtr, true)); fPtr += 8; }
            if (compSize === 0xffffffff) { compSize = Number(view.getBigUint64(fPtr, true)); fPtr += 8; }
            if (lfhOffset === 0xffffffff) { lfhOffset = Number(view.getBigUint64(fPtr, true)); }
            break;
          }
          ep += 4 + sz;
        }
      }

      entries.push({ name, method, compSize, uncompSize, lfhOffset });
      ptr += 46 + nameLen + extraLen + commentLen;
    }

    return entries;
  }

  async function extractEntryBytes(buffer, entry) {
    const view = new DataView(buffer);
    const u8 = new Uint8Array(buffer);
    const off = entry.lfhOffset;
    if (view.getUint32(off, true) !== LFH_SIG) {
      throw new Error(`Invalid local file header for ${entry.name}`);
    }
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const dataStart = off + 30 + nameLen + extraLen;
    const compressedSlice = u8.subarray(dataStart, dataStart + entry.compSize);

    if (entry.method === 0) {
      return compressedSlice.slice();
    }
    if (entry.method === 8) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('This browser does not support DecompressionStream for compressed .npz files.');
      }
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const writePromise = writer.write(compressedSlice).then(() => writer.close());
      const reader = ds.readable.getReader();

      const chunks = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
      await writePromise;

      const out = new Uint8Array(total);
      let pos = 0;
      for (let i = 0; i < chunks.length; i++) {
        out.set(chunks[i], pos);
        pos += chunks[i].byteLength;
      }
      return out;
    }
    throw new Error(`Unsupported ZIP compression method (${entry.method}) for ${entry.name}`);
  }

  function parseNpyHeaderDict(headerStr) {
    const descrMatch = headerStr.match(/'descr'\s*:\s*'([^']+)'/);
    const fortranMatch = headerStr.match(/'fortran_order'\s*:\s*(True|False)/);
    const shapeMatch = headerStr.match(/'shape'\s*:\s*\(([^)]*)\)/);
    if (!descrMatch || !shapeMatch) {
      throw new Error(`Unable to parse NumPy header: ${headerStr}`);
    }
    const descr = descrMatch[1];
    const fortranOrder = fortranMatch ? fortranMatch[1] === 'True' : false;
    const shapeParts = shapeMatch[1]
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((s) => parseInt(s, 10));
    return { descr, fortranOrder, shape: shapeParts };
  }

  function parseNpy(bytes) {
    // Magic: \x93NUMPY
    if (
      bytes[0] !== 0x93 ||
      bytes[1] !== 0x4e ||
      bytes[2] !== 0x55 ||
      bytes[3] !== 0x4d ||
      bytes[4] !== 0x50 ||
      bytes[5] !== 0x59
    ) {
      throw new Error('Entry is not a valid .npy file.');
    }
    const major = bytes[6];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let headerLen;
    let headerStart;
    if (major === 1) {
      headerLen = view.getUint16(8, true);
      headerStart = 10;
    } else if (major === 2 || major === 3) {
      headerLen = view.getUint32(8, true);
      headerStart = 12;
    } else {
      throw new Error(`Unsupported .npy version ${major}`);
    }

    const headerStr = textDecoderAscii.decode(bytes.subarray(headerStart, headerStart + headerLen)).trim();
    const meta = parseNpyHeaderDict(headerStr);
    const dataOffset = headerStart + headerLen;
    const payload = bytes.subarray(dataOffset);
    const count = meta.shape.length === 0 ? 1 : meta.shape.reduce((a, b) => a * b, 1);

    const descr = meta.descr;
    const endian = descr[0]; // '<', '>', '|'
    const typeCode = descr.slice(1);
    const littleEndian = endian !== '>';

    let data;
    if (typeCode === 'f4') {
      if (littleEndian && (payload.byteOffset % 4 === 0)) {
        data = new Float32Array(payload.buffer, payload.byteOffset, count);
      } else {
        data = new Float32Array(count);
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        for (let i = 0; i < count; i++) data[i] = dv.getFloat32(i * 4, littleEndian);
      }
    } else if (typeCode === 'f8') {
      if (littleEndian && (payload.byteOffset % 8 === 0)) {
        data = new Float64Array(payload.buffer, payload.byteOffset, count);
      } else {
        data = new Float64Array(count);
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        for (let i = 0; i < count; i++) data[i] = dv.getFloat64(i * 8, littleEndian);
      }
    } else if (typeCode === 'u2') {
      if (littleEndian && (payload.byteOffset % 2 === 0)) {
        data = new Uint16Array(payload.buffer, payload.byteOffset, count);
      } else {
        data = new Uint16Array(count);
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        for (let i = 0; i < count; i++) data[i] = dv.getUint16(i * 2, littleEndian);
      }
    } else if (typeCode === 'i2') {
      if (littleEndian && (payload.byteOffset % 2 === 0)) {
        data = new Int16Array(payload.buffer, payload.byteOffset, count);
      } else {
        data = new Int16Array(count);
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        for (let i = 0; i < count; i++) data[i] = dv.getInt16(i * 2, littleEndian);
      }
    } else if (typeCode === 'i4') {
      if (littleEndian && (payload.byteOffset % 4 === 0)) {
        data = new Int32Array(payload.buffer, payload.byteOffset, count);
      } else {
        data = new Int32Array(count);
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        for (let i = 0; i < count; i++) data[i] = dv.getInt32(i * 4, littleEndian);
      }
    } else if (typeCode === 'u1' || typeCode === 'b1') {
      data = new Uint8Array(payload.buffer, payload.byteOffset, count);
    } else if (typeCode.startsWith('U')) {
      const chars = parseInt(typeCode.slice(1), 10);
      const stride = chars * 4;
      data = [];
      for (let i = 0; i < count; i++) {
        const slice = payload.subarray(i * stride, (i + 1) * stride);
        data.push(decodeUtf32Le(slice));
      }
    } else if (typeCode.startsWith('S')) {
      const chars = parseInt(typeCode.slice(1), 10);
      data = [];
      for (let i = 0; i < count; i++) {
        const slice = payload.subarray(i * chars, (i + 1) * chars);
        data.push(textDecoderAscii.decode(slice).replace(/\0+$/g, ''));
      }
    } else {
      data = payload;
    }

    return {
      descr: meta.descr,
      shape: meta.shape,
      data,
    };
  }

  /**
   * Parses an .npz ArrayBuffer into structured respiratory recording data.
   * Calls onProgress(fraction, message) periodically so UI stays responsive.
   */
  async function parseNpzRecording(buffer, fileName, onProgress) {
    const report = typeof onProgress === 'function' ? onProgress : () => {};
    report(0.05, 'Reading archive directory...');
    const entries = parseZipEntries(buffer);
    const npyEntries = entries.filter((e) => e.name.endsWith('.npy'));
    if (npyEntries.length === 0) {
      throw new Error('No .npy arrays found inside this .npz archive.');
    }

    const arrays = {};
    for (let i = 0; i < npyEntries.length; i++) {
      const entry = npyEntries[i];
      const key = entry.name.replace(/\.npy$/i, '');
      report(0.1 + 0.75 * (i / npyEntries.length), `Extracting ${key}...`);
      const bytes = await extractEntryBytes(buffer, entry);
      arrays[key] = parseNpy(bytes);
    }

    report(0.9, 'Organizing channels and annotations...');

    const sampleRateArr = arrays.sample_rate;
    const sampleRate = sampleRateArr && sampleRateArr.data && sampleRateArr.data.length > 0
      ? Number(sampleRateArr.data[0])
      : 44000;

    const channelNamesRaw = arrays.channel_names ? Array.from(arrays.channel_names.data) : null;

    // Discover channels (ch0_raw / ch0_dsp, or flexible matching up to N channels)
    const channelIndices = new Set();
    for (const key of Object.keys(arrays)) {
      const m = key.match(/^ch(\d+)_(raw|dsp)$/i);
      if (m) channelIndices.add(parseInt(m[1], 10));
    }
    const sortedIndices = Array.from(channelIndices).sort((a, b) => a - b);

    const channels = sortedIndices.map((idx, pos) => {
      const rawEntry = arrays[`ch${idx}_raw`] || null;
      const dspEntry = arrays[`ch${idx}_dsp`] || null;
      const label = (channelNamesRaw && channelNamesRaw[pos]) ? String(channelNamesRaw[pos]) : `CH ${idx}`;
      return {
        index: idx,
        name: label,
        raw: rawEntry ? rawEntry.data : null,
        rawDescr: rawEntry ? rawEntry.descr : null,
        dsp: dspEntry ? dspEntry.data : null,
        dspDescr: dspEntry ? dspEntry.descr : null,
      };
    });

    const sampleCount = channels.reduce((maxLen, ch) => {
      const rLen = ch.raw ? ch.raw.length : 0;
      const dLen = ch.dsp ? ch.dsp.length : 0;
      return Math.max(maxLen, rLen, dLen);
    }, 0);
    const duration = sampleRate > 0 ? sampleCount / sampleRate : 0;

    // Annotations: events_start, events_end, events_label
    const starts = arrays.events_start ? Array.from(arrays.events_start.data) : [];
    const ends = arrays.events_end ? Array.from(arrays.events_end.data) : [];
    const labels = arrays.events_label ? Array.from(arrays.events_label.data) : [];
    const eventCount = Math.max(starts.length, ends.length, labels.length);
    const annotations = [];
    for (let i = 0; i < eventCount; i++) {
      const start = starts[i] !== undefined ? Number(starts[i]) : 0;
      const end = ends[i] !== undefined ? Number(ends[i]) : start;
      const label = labels[i] !== undefined && String(labels[i]).trim() !== ''
        ? String(labels[i]).trim()
        : `Event ${i + 1}`;
      annotations.push({
        id: i,
        start: Math.max(0, start),
        end: Math.max(start, end),
        label,
      });
    }

    // Collect any extra keys for metadata inspection
    const knownKeys = new Set(['sample_rate', 'channel_names', 'events_start', 'events_end', 'events_label']);
    for (const idx of sortedIndices) {
      knownKeys.add(`ch${idx}_raw`);
      knownKeys.add(`ch${idx}_dsp`);
    }
    const extraMetadata = [];
    for (const [key, val] of Object.entries(arrays)) {
      if (!knownKeys.has(key)) {
        let preview = '';
        if (Array.isArray(val.data)) {
          preview = val.data.slice(0, 5).join(', ') + (val.data.length > 5 ? '…' : '');
        } else if (val.data && val.data.length !== undefined) {
          const slice = Array.from(val.data.subarray(0, 5)).map((v) => Number(v).toFixed(3));
          preview = slice.join(', ') + (val.data.length > 5 ? '…' : '');
        }
        extraMetadata.push({
          key,
          shape: val.shape.length ? `(${val.shape.join(', ')})` : 'scalar',
          descr: val.descr,
          preview,
        });
      }
    }

    report(1, 'Ready');

    return {
      fileName,
      sampleRate,
      sampleCount,
      duration,
      channels,
      annotations,
      extraMetadata,
      arrayKeys: Object.keys(arrays),
    };
  }

  global.NpzParser = {
    parseNpzRecording,
    parseZipEntries,
    parseNpy,
  };
})(typeof window !== 'undefined' ? window : globalThis);
