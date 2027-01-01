/* api.js — fetch wrapper + WebSocket */

// Global fetch shim: automatically attach the session token to any same-origin
// /api request, so raw fetch() calls throughout the app stay authenticated
// without each call having to remember the header.
(function () {
  const _fetch = window.fetch.bind(window);
  window.fetch = function (input, init = {}) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.startsWith('/api') || url.includes('://localhost') || url.includes('127.0.0.1')) {
      init = { ...init };
      init.headers = new Headers(init.headers || {});
      if (!init.headers.has('X-Session-Token')) {
        init.headers.set('X-Session-Token', window.__SESSION_TOKEN__ || '');
      }
    }
    return _fetch(input, init).then(async res => {
      // The app was started again while this page stayed open: take its new token and try once more
      if (res.status !== 403 || !init.headers || typeof input !== 'string') return res;
      const { token } = await _fetch('/api/session-token').then(r => r.json()).catch(() => ({}));
      if (!token || token === init.headers.get('X-Session-Token')) return res;
      window.__SESSION_TOKEN__ = token;
      init.headers.set('X-Session-Token', token);
      return _fetch(input, init);
    });
  };
})();

const PAGE = Math.random().toString(36).slice(2) + Date.now().toString(36);
const API = (() => {
  const BASE = '/api';

  async function request(method, path, body) {
    let res;
    try {
      const opts = {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': window.__SESSION_TOKEN__ || ''
        }
      };
      if (body !== undefined) opts.body = JSON.stringify(body);
      res = await fetch(BASE + path, opts);
    } catch (e) {
      const err = new Error('The app does not answer. Is it running?');
      err.told = true;
      throw err;
    }

    // Only parse JSON if the response is actually JSON
    const ct = res.headers.get('content-type') || '';
    if (!res.ok && !ct.includes('application/json')) {
      const err = new Error(`HTTP ${res.status} ${res.statusText} — ${path}`);
      ErrorLog.push(path, err);
      throw err;
    }

    let data;
    try {
      data = await res.json();
    } catch (e) {
      const err = new Error(`Server returned non-JSON response for ${path} (HTTP ${res.status})`);
      ErrorLog.push(path, err);
      throw err;
    }

    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      // An answer that says what is wrong is told where it was asked, not in the error bar
      if (res.status >= 500) ErrorLog.push(path, err);
      err.status = res.status;
      err.told = true;
      throw err;
    }
    return data;
  }

  const of = (file, what) => `/results/${encodeURIComponent(file)}` + (what ? '/' + what : '');

  return {
    get: (p) => request('GET', p),
    post: (p, b) => request('POST', p, b),
    del: (p) => request('DELETE', p),
    patch: (p, b) => request('PATCH', p, b),

    // Convenience
    getConfig: () => API.get('/config'),
    // Save only the given sections, e.g. { folders } or { filters }
    patchConfig: (part) => API.patch('/config', part),
    pickFolder: () => API.get('/pick-folder'),

    getScans: () => API.get('/scans'),
    // now: the scan that is going on steps aside, and goes on afterwards
    startScan: (now) => API.post('/scans/start', { now }),
    scanInBackground: (on) => API.post('/scans/background', { on }),
    continueScan: (id) => API.post(`/scans/resume/${id}`, {}),
    // Scans that wait for their turn. what: 'start', '{id}/now', or 'order' with { ids }
    tellQueue: (what, body = {}) => API.post(`/queue/${what}`, body),
    unqueue: (id) => API.del(`/queue/${id}`),
    // what: 'pause', 'resume', 'abort' (what is found is saved, and it can go on later), 'so-far'
    tellScan: (id, what) => API.post(`/scans/${id}/${what}`),
    dismissScan: (id) => API.del(`/scans/${id}`),

    getResults: () => API.get('/results'),
    getResult: (fn) => API.get(of(fn)),
    // Deleted scans are kept for a while. files: results, ids: unfinished scans, keys: what was deleted
    deleteScans: (files, ids) => API.post('/deleted', { files, ids }),
    deletedScans: () => API.get('/deleted'),
    restoreScans: (keys) => API.post('/deleted/restore', { keys }),
    purgeScans: () => API.del('/deleted'),
    checkScans: () => API.get('/scan-check'),
    // rev: the version of the choices this page knows. by: this page. Another window can't be overwritten unseen
    saveChoices: (fn, choices, rev) => API.post(of(fn, 'choices'), { ...choices, rev, by: PAGE }),
    measure: (fn, paths) => API.post(of(fn, 'quality'), { paths }),
    saveView: (fn, view) => API.post(of(fn, 'view'), view),
    // lookMissing only tells which files are gone; findMissing also takes them out of the result
    lookMissing: (fn) => API.get(of(fn, 'missing')),
    findMissing: (fn) => API.post(of(fn, 'missing')),
    run: (fn, spec) => API.post(of(fn, 'run'), spec),
    rename: (fn, list) => API.post('/rename', { result: fn, list }),
    // open: the result on screen, which can be under an older name
    runs: (open) => API.get('/runs?open=' + encodeURIComponent(open || '')),
    undoRun: (id, open) => API.post(`/runs/${id}/undo`, { open }),
    exportUrl: (fn, fmt) => BASE + of(fn, 'export/' + fmt)
  };
})();

// ─── WebSocket ────────────────────────────────────────────────────────────────
const WS = (() => {
  let ws = null;
  const handlers = {};
  let up = false;
  const tell = msg => (handlers[msg.type] || []).forEach(fn => fn(msg));

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        const h = handlers[msg.type];
        if (h) h.forEach(fn => fn(msg));
        const any = handlers['*'];
        if (any) any.forEach(fn => fn(msg));
      } catch {}
    };
    // 'down': the app itself stopped answering. When it is back, 'init' says what there is.
    ws.onopen  = () => { up = true; };
    ws.onclose = () => { if (up) { up = false; tell({ type: 'down' }); } setTimeout(connect, 2000); };
    ws.onerror = () => {};
  }

  return {
    connect,
    on: (type, fn) => {
      if (!handlers[type]) handlers[type] = [];
      handlers[type].push(fn);
    },
    off: (type, fn) => {
      if (!handlers[type]) return;
      handlers[type] = handlers[type].filter(h => h !== fn);
    }
  };
})();

// ─── Error log ────────────────────────────────────────────────────────────────
const ErrorLog = (() => {
  const entries = [];

  function push(context, err) {
    const entry = {
      ts: new Date().toISOString(),
      context,
      message: err.message,
      stack: err.stack || '',
      browser: navigator.userAgent
    };
    entries.push(entry);
    showBar(entry);
  }

  function showBar(entry) {
    const bar = document.getElementById('error-bar');
    const msg = document.getElementById('error-msg');
    if (!bar || !msg) return;
    msg.textContent = `Error: ${entry.message}`;
    bar.hidden = false;
  }

  function getAll() { return [...entries]; }

  return { push, getAll };
})();

// Wire up error bar buttons
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('dismiss-error')?.addEventListener('click', () => {
    document.getElementById('error-bar').hidden = true;
  });

  document.getElementById('copy-error-log')?.addEventListener('click', () => {
    const text = ErrorLog.getAll().map(e =>
      `[${e.ts}] ${e.context}: ${e.message}\n${e.stack}`
    ).join('\n\n');
    navigator.clipboard?.writeText(text).catch(() => {
      const w = window.open('', '_blank');
      w.document.write('<pre>' + text + '</pre>');
    });
  });

  // Global error catcher
  window.addEventListener('error', (e) => {
    if (/ResizeObserver/.test(e.message)) return;
    ErrorLog.push('window', e.error || new Error(e.message));
  });
  window.addEventListener('unhandledrejection', (e) => {
    if (e.reason?.told) return toast(e.reason.message, null, null, 8000);
    ErrorLog.push('promise', e.reason instanceof Error ? e.reason : new Error(String(e.reason)));
  });
});
