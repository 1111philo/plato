/**
 * Debounced sync — accumulates keys and flushes cache to server after 500ms.
 * Fire-and-forget, never blocks UI.
 *
 * The save* helpers in storage.js already PUT directly and return whether the
 * write landed. Re-sending a record that just saved doubled every write
 * (#451 scale review H2), so callers use `syncIfUnsaved`: a background retry
 * only when the direct write didn't reach the server.
 */

import { retrySyncData } from '../../js/storage.js';

const _pendingSyncKeys = new Set();
let _syncTimer = null;

/** Retry `syncKeys` in the background only if the direct save didn't land. */
export function syncIfUnsaved(saved, ...syncKeys) {
  if (saved !== true) syncInBackground(...syncKeys);
}

export function syncInBackground(...syncKeys) {
  for (const key of syncKeys) _pendingSyncKeys.add(key);
  if (_syncTimer) return;
  _syncTimer = setTimeout(() => {
    const keys = [..._pendingSyncKeys];
    _pendingSyncKeys.clear();
    _syncTimer = null;
    Promise.resolve().then(async () => {
      for (const key of keys) {
        try {
          await retrySyncData(key);
        } catch { /* silent */ }
      }
    });
  }, 500);
}
