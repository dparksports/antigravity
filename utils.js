// ── utils.js ── Shared utilities for the Storyboard Engine ──

export function uuid() {
  return crypto.randomUUID?.() ?? 
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
}

export function debounce(fn, ms = 1000) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function throttle(fn, ms = 100) {
  let last = 0;
  return (...args) => {
    const now = Date.now();
    if (now - last >= ms) { last = now; fn(...args); }
  };
}

export function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

export function formatTimestamp(date = new Date()) {
  return date.toISOString();
}

export function relativeTime(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

// ── DurableCache: Write-Behind Storage (v1.2 P0) ──
// Prevents the localStorage 5MB QuotaExceededError AND the Async Infection trap.
// 1. BOOT PHASE: await cache.init() loads all keys from IndexedDB into sync RAM.
// 2. RUNTIME: saveToStorage/loadFromStorage are synchronous (60fps UI).
// 3. BACKGROUND: Debounced localforage.setItem() persists to disk without blocking.

const STORAGE_PREFIX = 'antigravity_';

// In-memory synchronous cache (hot path)
const _ramCache = new Map();
const _dirtyKeys = new Set();
let _flushTimer = null;
let _localForageReady = false;

/**
 * Boot the DurableCache. Must be called once during MODES.BOOTING.
 * Loads all antigravity_* keys from IndexedDB into synchronous RAM.
 */
export async function initDurableCache() {
  if (typeof localforage === 'undefined') {
    // localForage not loaded — fall back to localStorage
    console.warn('localForage not available, falling back to localStorage');
    return;
  }

  try {
    await localforage.config({
      name: 'antigravity',
      storeName: 'engine_state',
      description: 'Antigravity Storyboard Engine persistent state',
    });

    // Load all keys into RAM
    const keys = await localforage.keys();
    for (const key of keys) {
      try {
        const value = await localforage.getItem(key);
        _ramCache.set(key, value);
      } catch (e) {
        console.warn(`DurableCache: Failed to load key "${key}"`, e);
      }
    }

    _localForageReady = true;
    console.log(`DurableCache: Loaded ${keys.length} keys from IndexedDB into RAM`);
  } catch (e) {
    console.warn('DurableCache: IndexedDB init failed, using localStorage fallback', e);
  }
}

export function saveToStorage(key, value) {
  const prefixedKey = STORAGE_PREFIX + key;
  // Always write to sync RAM (hot path — 0ms)
  _ramCache.set(prefixedKey, value);

  if (_localForageReady) {
    // Mark dirty and schedule debounced flush to disk
    _dirtyKeys.add(prefixedKey);
    _scheduleDiskFlush();
  } else {
    // Fallback: direct localStorage (legacy behavior)
    try {
      localStorage.setItem(prefixedKey, JSON.stringify(value));
    } catch (e) {
      console.warn('Storage write failed:', e);
    }
  }
}

export function loadFromStorage(key) {
  const prefixedKey = STORAGE_PREFIX + key;

  // Always read from sync RAM (hot path — 0ms)
  if (_ramCache.has(prefixedKey)) {
    return _ramCache.get(prefixedKey);
  }

  // Fallback: try localStorage for backwards-compat migration
  try {
    const raw = localStorage.getItem(prefixedKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      _ramCache.set(prefixedKey, parsed); // Promote to RAM
      return parsed;
    }
  } catch (e) {
    console.warn('Storage read failed:', e);
  }
  return null;
}

export function removeFromStorage(key) {
  const prefixedKey = STORAGE_PREFIX + key;
  _ramCache.delete(prefixedKey);
  if (_localForageReady) {
    localforage.removeItem(prefixedKey).catch(() => {});
  }
  try { localStorage.removeItem(prefixedKey); } catch (e) { /* noop */ }
}

// ── Background Disk Flush (debounced, fire-and-forget) ──

function _scheduleDiskFlush() {
  if (_flushTimer) return; // Already scheduled
  _flushTimer = setTimeout(_flushToDisk, 500); // 500ms debounce
}

async function _flushToDisk() {
  _flushTimer = null;
  const keysToFlush = [..._dirtyKeys];
  _dirtyKeys.clear();

  for (const key of keysToFlush) {
    try {
      const value = _ramCache.get(key);
      if (value === null || value === undefined) {
        await localforage.removeItem(key);
      } else {
        await localforage.setItem(key, value);
      }
    } catch (e) {
      console.warn(`DurableCache: Flush failed for "${key}"`, e);
    }
  }
}

// ── Color utilities ──
export function hexToRgba(hex, alpha = 1) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function lerpColor(a, b, t) {
  const ar = parseInt(a.slice(1, 3), 16), ag = parseInt(a.slice(3, 5), 16), ab = parseInt(a.slice(5, 7), 16);
  const br = parseInt(b.slice(1, 3), 16), bg = parseInt(b.slice(3, 5), 16), bb = parseInt(b.slice(5, 7), 16);
  const rr = Math.round(ar + (br - ar) * t);
  const rg = Math.round(ag + (bg - ag) * t);
  const rb = Math.round(ab + (bb - ab) * t);
  return `#${rr.toString(16).padStart(2, '0')}${rg.toString(16).padStart(2, '0')}${rb.toString(16).padStart(2, '0')}`;
}

// ── Toast notifications ──
export function showToast(message, type = 'info', duration = 3000) {
  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.textContent = message;
  
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
  }
  
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('toast--visible'));
  
  setTimeout(() => {
    toast.classList.remove('toast--visible');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// ── Deep clone ──
export function deepClone(obj) {
  return structuredClone ? structuredClone(obj) : JSON.parse(JSON.stringify(obj));
}

// ── Topological sort ──
export function topologicalSort(nodes, edges) {
  const inDegree = {};
  const adj = {};
  nodes.forEach(n => { inDegree[n.id] = 0; adj[n.id] = []; });
  edges.forEach(e => {
    adj[e.source]?.push(e.target);
    if (inDegree[e.target] !== undefined) inDegree[e.target]++;
  });
  
  const queue = nodes.filter(n => inDegree[n.id] === 0).map(n => n.id);
  const sorted = [];
  
  while (queue.length) {
    const id = queue.shift();
    sorted.push(id);
    for (const neighbor of adj[id]) {
      inDegree[neighbor]--;
      if (inDegree[neighbor] === 0) queue.push(neighbor);
    }
  }
  
  return sorted;
}

// ── File download ──
export function downloadFile(content, filename, mimeType = 'application/json') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ── Clipboard ──
export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied to clipboard', 'success');
  } catch (e) {
    // Fallback
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast('Copied to clipboard', 'success');
  }
}

// ── Sleep / delay ──
export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Random helpers for Chronicler simulation ──
export function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function randomChoice(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function chance(probability = 0.5) {
  return Math.random() < probability;
}
