/**
 * Google Drive Browser & Downloader for MDDriven Respiratory Signal Analysis.
 * Uses Google Identity Services (OAuth 2.0 implicit token flow, drive.readonly)
 * and Google Drive REST API v3 so users can browse folders and open .npz files directly.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY_CLIENT_ID = 'mddriven_gdrive_client_id';
  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

  let gisLoadPromise = null;
  let tokenClient = null;
  let activeClientId = localStorage.getItem(STORAGE_KEY_CLIENT_ID) || (global.MDDRIVEN_CONFIG && global.MDDRIVEN_CONFIG.googleClientId) || '';
  let accessToken = null;
  let tokenExpiresAt = 0;

  function getSavedClientId() {
    return activeClientId;
  }

  function setSavedClientId(id) {
    activeClientId = (id || '').trim();
    if (activeClientId) {
      localStorage.setItem(STORAGE_KEY_CLIENT_ID, activeClientId);
    } else {
      localStorage.removeItem(STORAGE_KEY_CLIENT_ID);
    }
    tokenClient = null;
    accessToken = null;
    tokenExpiresAt = 0;
  }

  function isSignedIn() {
    return Boolean(accessToken && Date.now() < tokenExpiresAt - 15000);
  }

  function loadGisScript() {
    if (global.google && global.google.accounts && global.google.accounts.oauth2) {
      return Promise.resolve();
    }
    if (gisLoadPromise) return gisLoadPromise;

    gisLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        gisLoadPromise = null;
        reject(new Error('Could not load Google Sign-In script. Check your internet connection.'));
      };
      document.head.appendChild(script);
    });
    return gisLoadPromise;
  }

  async function requestAccessToken(forcePrompt = false) {
    if (!activeClientId) {
      throw new Error('Google OAuth Client ID is not configured.');
    }
    if (global.location.protocol === 'file:') {
      throw new Error('Google Drive sign-in requires running the app over http://localhost or https:// (not file://).');
    }

    if (!forcePrompt && isSignedIn()) {
      return accessToken;
    }

    await loadGisScript();

    return new Promise((resolve, reject) => {
      try {
        tokenClient = global.google.accounts.oauth2.initTokenClient({
          client_id: activeClientId,
          scope: DRIVE_SCOPE,
          callback: (resp) => {
            if (resp.error) {
              reject(new Error(resp.error_description || resp.error || 'Google sign-in failed.'));
              return;
            }
            accessToken = resp.access_token;
            const expiresInSec = Number(resp.expires_in) || 3600;
            tokenExpiresAt = Date.now() + expiresInSec * 1000;
            resolve(accessToken);
          },
          error_callback: (err) => {
            reject(new Error(err && err.message ? err.message : 'Google sign-in popup was closed or blocked.'));
          },
        });
        tokenClient.requestAccessToken({ prompt: forcePrompt ? 'select_account' : '' });
      } catch (e) {
        reject(e);
      }
    });
  }

  function signOut() {
    if (accessToken && global.google && global.google.accounts && global.google.accounts.oauth2) {
      try {
        global.google.accounts.oauth2.revoke(accessToken);
      } catch (_) {}
    }
    accessToken = null;
    tokenExpiresAt = 0;
  }

  async function driveFetchJson(url) {
    const token = await requestAccessToken(false);
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (resp.status === 401) {
      accessToken = null;
      const freshToken = await requestAccessToken(true);
      const retry = await fetch(url, {
        headers: { Authorization: `Bearer ${freshToken}` },
      });
      if (!retry.ok) {
        throw new Error(`Google Drive API error (${retry.status})`);
      }
      return retry.json();
    }
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`Google Drive API error (${resp.status}): ${errBody.slice(0, 180)}`);
    }
    return resp.json();
  }

  /**
   * Lists folders and .npz files inside folderId, or searches across Drive when searchQuery is non-empty.
   */
  async function listFolderOrSearch(folderId = 'root', searchQuery = '') {
    const trimmed = (searchQuery || '').trim();
    let q;
    if (trimmed) {
      const escaped = trimmed.replace(/'/g, "\\'");
      q = `trashed = false and (mimeType = 'application/vnd.google-apps.folder' or name contains '.npz') and name contains '${escaped}'`;
    } else {
      const safeFolder = folderId.replace(/'/g, "\\'");
      q = `'${safeFolder}' in parents and trashed = false and (mimeType = 'application/vnd.google-apps.folder' or name contains '.npz')`;
    }

    const params = new URLSearchParams({
      q,
      pageSize: '100',
      orderBy: 'folder,name_natural',
      fields: 'files(id,name,mimeType,size,modifiedTime)',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });

    const data = await driveFetchJson(`https://www.googleapis.com/drive/v3/files?${params.toString()}`);
    const files = (data.files || []).filter((f) => {
      return f.mimeType === 'application/vnd.google-apps.folder' || f.name.toLowerCase().endsWith('.npz');
    });
    return files;
  }

  /**
   * Downloads a Drive file as an ArrayBuffer with streaming progress callback(loadedBytes, totalBytes).
   */
  async function downloadFileBuffer(fileId, totalSizeHint, onProgress) {
    const token = await requestAccessToken(false);
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) {
      throw new Error(`Failed to download file from Google Drive (${resp.status}).`);
    }

    const headerLen = Number(resp.headers.get('content-length')) || Number(totalSizeHint) || 0;
    if (!resp.body || !resp.body.getReader) {
      const buf = await resp.arrayBuffer();
      if (onProgress) onProgress(buf.byteLength, buf.byteLength);
      return buf;
    }

    const reader = resp.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      if (onProgress) onProgress(loaded, headerLen);
    }

    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return merged.buffer;
  }

  global.DriveClient = {
    getSavedClientId,
    setSavedClientId,
    isSignedIn,
    requestAccessToken,
    signOut,
    listFolderOrSearch,
    downloadFileBuffer,
  };
})(typeof window !== 'undefined' ? window : globalThis);
