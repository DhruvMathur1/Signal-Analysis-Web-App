/**
 * Client-side .npz (ZIP of NumPy .npy arrays) archive builder for MDDriven recordings.
 * Produces archives matching the exact schema expected by NpzParser and numpy.load():
 *   sample_rate, channel_names, ch{i}_raw (<u2), ch{i}_dsp (<f4),
 *   events_start (<f8), events_end (<f8), events_label (<U*).
 */
(function (global) {
  'use strict';

  const textEncoder = new TextEncoder();

  // Precompute standard IEEE CRC-32 lookup table
  const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildNpyHeader(descr, shapeTuple) {
    let shapeStr;
    if (shapeTuple.length === 0) {
      shapeStr = '()';
    } else if (shapeTuple.length === 1) {
      shapeStr = `(${shapeTuple[0]},)`;
    } else {
      shapeStr = `(${shapeTuple.join(', ')})`;
    }
    const dict = `{'descr': '${descr}', 'fortran_order': False, 'shape': ${shapeStr}, }`;
    // NPY v1.0 prefix is 10 bytes; total (10 + headerLen) must be divisible by 64
    const unpadded = 10 + dict.length + 1;
    const pad = (64 - (unpadded % 64)) % 64;
    const headerAscii = dict + ' '.repeat(pad) + '\n';
    const headerBytes = textEncoder.encode(headerAscii);
    return { headerBytes, totalHeaderLen: 10 + headerBytes.length };
  }

  function assembleNpy(descr, shapeTuple, payloadBytes) {
    const { headerBytes, totalHeaderLen } = buildNpyHeader(descr, shapeTuple);
    const out = new Uint8Array(totalHeaderLen + payloadBytes.length);
    out[0] = 0x93;
    out[1] = 0x4e; // N
    out[2] = 0x55; // U
    out[3] = 0x4d; // M
    out[4] = 0x50; // P
    out[5] = 0x59; // Y
    out[6] = 1;    // major version
    out[7] = 0;    // minor version
    const dv = new DataView(out.buffer);
    dv.setUint16(8, headerBytes.length, true);
    out.set(headerBytes, 10);
    out.set(payloadBytes, totalHeaderLen);
    return out;
  }

  function encodeScalarFloat64Npy(value) {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, Number(value) || 0, true);
    return assembleNpy('<f8', [], new Uint8Array(buf));
  }

  function encodeFloat64ArrayNpy(values) {
    const count = values ? values.length : 0;
    const buf = new ArrayBuffer(count * 8);
    const dv = new DataView(buf);
    for (let i = 0; i < count; i++) {
      dv.setFloat64(i * 8, Number(values[i]) || 0, true);
    }
    return assembleNpy('<f8', [count], new Uint8Array(buf));
  }

  function encodeFloat32ArrayNpy(samples) {
    const count = samples ? samples.length : 0;
    const buf = new ArrayBuffer(count * 4);
    const dv = new DataView(buf);
    for (let i = 0; i < count; i++) {
      dv.setFloat32(i * 4, samples[i], true);
    }
    return assembleNpy('<f4', [count], new Uint8Array(buf));
  }

  /**
   * Maps normalized [-1, +1] float audio samples to 16-bit unsigned ADC counts centered at 32768.
   */
  function encodeNormalizedAsUint16AdcNpy(samples) {
    const count = samples ? samples.length : 0;
    const buf = new ArrayBuffer(count * 2);
    const dv = new DataView(buf);
    for (let i = 0; i < count; i++) {
      const clamped = Math.max(-1, Math.min(1, samples[i] || 0));
      const u16 = Math.max(0, Math.min(65535, Math.round(clamped * 32767) + 32768));
      dv.setUint16(i * 2, u16, true);
    }
    return assembleNpy('<u2', [count], new Uint8Array(buf));
  }

  function encodeUnicodeArrayNpy(strings) {
    const arr = Array.isArray(strings) ? strings.map((s) => String(s ?? '')) : [];
    const codePointArrays = arr.map((s) => Array.from(s, (ch) => ch.codePointAt(0) || 0));
    const maxLen = Math.max(1, ...codePointArrays.map((cps) => cps.length));
    const totalBytes = arr.length * maxLen * 4;
    const buf = new ArrayBuffer(totalBytes);
    const dv = new DataView(buf);

    for (let i = 0; i < codePointArrays.length; i++) {
      const cps = codePointArrays[i];
      const baseOffset = i * maxLen * 4;
      for (let j = 0; j < cps.length; j++) {
        dv.setUint32(baseOffset + j * 4, cps[j], true);
      }
    }
    return assembleNpy(`<U${maxLen}`, [arr.length], new Uint8Array(buf));
  }

  async function deflateRawIfSupported(bytes) {
    if (typeof CompressionStream === 'undefined' || bytes.length < 64) {
      return { method: 0, compressed: bytes };
    }
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      const writePromise = writer.write(bytes).then(() => writer.close());
      const reader = cs.readable.getReader();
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
      if (out.length < bytes.length) {
        return { method: 8, compressed: out };
      }
    } catch (_) {}
    return { method: 0, compressed: bytes };
  }

  function getDosDateTime(date) {
    const d = date || new Date();
    const year = Math.max(1980, d.getFullYear());
    const dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((d.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  async function buildZipArchive(entries, onProgress) {
    const report = typeof onProgress === 'function' ? onProgress : () => {};
    const { dosTime, dosDate } = getDosDateTime(new Date());
    const prepared = [];

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const rawBytes = entry.data;
      const nameBytes = textEncoder.encode(entry.name);
      const fileCrc = crc32(rawBytes);
      const { method, compressed } = await deflateRawIfSupported(rawBytes);
      prepared.push({
        nameBytes,
        method,
        crc: fileCrc,
        compSize: compressed.length,
        uncompSize: rawBytes.length,
        compressed,
      });
      report((i + 1) / entries.length);
    }

    let localTotal = 0;
    let cdTotal = 0;
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      localTotal += 30 + p.nameBytes.length + p.compSize;
      cdTotal += 46 + p.nameBytes.length;
    }

    const totalSize = localTotal + cdTotal + 22;
    const zipBytes = new Uint8Array(totalSize);
    const dv = new DataView(zipBytes.buffer);

    let offset = 0;
    const lfhOffsets = [];
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      lfhOffsets.push(offset);
      dv.setUint32(offset + 0, 0x04034b50, true);
      dv.setUint16(offset + 4, 20, true);
      dv.setUint16(offset + 6, 0x0800, true); // UTF-8 filename flag
      dv.setUint16(offset + 8, p.method, true);
      dv.setUint16(offset + 10, dosTime, true);
      dv.setUint16(offset + 12, dosDate, true);
      dv.setUint32(offset + 14, p.crc, true);
      dv.setUint32(offset + 18, p.compSize, true);
      dv.setUint32(offset + 22, p.uncompSize, true);
      dv.setUint16(offset + 26, p.nameBytes.length, true);
      dv.setUint16(offset + 28, 0, true);
      zipBytes.set(p.nameBytes, offset + 30);
      zipBytes.set(p.compressed, offset + 30 + p.nameBytes.length);
      offset += 30 + p.nameBytes.length + p.compSize;
    }

    const cdStart = offset;
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      dv.setUint32(offset + 0, 0x02014b50, true);
      dv.setUint16(offset + 4, 20, true);
      dv.setUint16(offset + 6, 20, true);
      dv.setUint16(offset + 8, 0x0800, true);
      dv.setUint16(offset + 10, p.method, true);
      dv.setUint16(offset + 12, dosTime, true);
      dv.setUint16(offset + 14, dosDate, true);
      dv.setUint32(offset + 16, p.crc, true);
      dv.setUint32(offset + 20, p.compSize, true);
      dv.setUint32(offset + 24, p.uncompSize, true);
      dv.setUint16(offset + 28, p.nameBytes.length, true);
      dv.setUint16(offset + 30, 0, true);
      dv.setUint16(offset + 32, 0, true);
      dv.setUint16(offset + 34, 0, true);
      dv.setUint16(offset + 36, 0, true);
      dv.setUint32(offset + 38, 0, true);
      dv.setUint32(offset + 42, lfhOffsets[i], true);
      zipBytes.set(p.nameBytes, offset + 46);
      offset += 46 + p.nameBytes.length;
    }

    // End of Central Directory
    dv.setUint32(offset + 0, 0x06054b50, true);
    dv.setUint16(offset + 4, 0, true);
    dv.setUint16(offset + 6, 0, true);
    dv.setUint16(offset + 8, prepared.length, true);
    dv.setUint16(offset + 10, prepared.length, true);
    dv.setUint32(offset + 12, cdTotal, true);
    dv.setUint32(offset + 16, cdStart, true);
    dv.setUint16(offset + 20, 0, true);

    return new Blob([zipBytes], { type: 'application/octet-stream' });
  }

  /**
   * Builds an .npz Blob containing sample_rate, channel_names, ch{i}_raw, ch{i}_dsp,
   * events_start, events_end, and events_label.
   */
  async function buildRecordingNpzBlob(options, onProgress) {
    const sampleRate = Number(options.sampleRate) || 44100;
    const rawChannels = Array.isArray(options.rawChannels) ? options.rawChannels : [];
    const dspChannels = Array.isArray(options.dspChannels) ? options.dspChannels : [];
    const channelNames =
      Array.isArray(options.channelNames) && options.channelNames.length === rawChannels.length
        ? options.channelNames
        : rawChannels.map((_, i) => `CH ${i}`);
    const annotations = Array.isArray(options.annotations) ? options.annotations : [];

    const entries = [
      { name: 'sample_rate.npy', data: encodeScalarFloat64Npy(sampleRate) },
      { name: 'channel_names.npy', data: encodeUnicodeArrayNpy(channelNames) },
    ];

    for (let i = 0; i < rawChannels.length; i++) {
      entries.push({
        name: `ch${i}_raw.npy`,
        data: encodeNormalizedAsUint16AdcNpy(rawChannels[i]),
      });
      entries.push({
        name: `ch${i}_dsp.npy`,
        data: encodeFloat32ArrayNpy(dspChannels[i] || rawChannels[i]),
      });
    }

    const starts = annotations.map((a) => Math.max(0, Number(a.start) || 0));
    const ends = annotations.map((a, i) => Math.max(starts[i], Number(a.end) || starts[i]));
    const labels = annotations.map((a) => String(a.label || 'Event').trim() || 'Event');

    entries.push({ name: 'events_start.npy', data: encodeFloat64ArrayNpy(starts) });
    entries.push({ name: 'events_end.npy', data: encodeFloat64ArrayNpy(ends) });
    entries.push({ name: 'events_label.npy', data: encodeUnicodeArrayNpy(labels) });

    const blob = await buildZipArchive(entries, onProgress);
    return {
      blob,
      byteLength: blob.size,
      entryNames: entries.map((e) => e.name),
    };
  }

  global.NpzWriter = {
    buildRecordingNpzBlob,
    encodeScalarFloat64Npy,
    encodeUnicodeArrayNpy,
    encodeNormalizedAsUint16AdcNpy,
    encodeFloat32ArrayNpy,
    encodeFloat64ArrayNpy,
  };
})(typeof window !== 'undefined' ? window : globalThis);
