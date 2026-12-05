/**
 * Storage layer backed by server API (via sync endpoints).
 * All data is server-side. An in-memory cache avoids redundant fetches within a session.
 * Auth tokens use localStorage. Pasted images are stored one-per-record
 * as `screenshot:*` sync data, referenced by key from conversation messages.
 */

import { traceScopeKey } from './traceScope.js';
import { authenticatedFetch } from './auth.js';

const _cache = new Map();
const _versions = new Map();
// Keep the exact payload and expected version while a write is in flight or
// waiting for a network retry.
const _writes = new Map();
const _lastSave = new Map();
let _session = 0;
let _refreshing = null;

export function clearCache() {
  _cache.clear();
  _versions.clear();
  _writes.clear();
  _lastSave.clear();
  _session++;
  _refreshing = null;
}

export function _populateCache(syncKey, data, version) {
  _cache.set(syncKey, data);
  _versions.set(syncKey, version);
}

/** A foreground refresh may overlap a turn's saves and their retries. */
export async function refreshSyncCache() {
  // While this snapshot is in flight, leave every locally changing key to
  // its writer. A logout or newer refresh supersedes the entire snapshot.
  const touched = new Set();
  for (const [key, write] of _writes) if (write.inFlight) touched.add(key);
  _refreshing = touched;
  try {
    const res = await authenticatedFetch('/v1/sync');
    if (!res.ok) return;
    const items = await res.json();
    if (_refreshing !== touched) return;
    const remote = new Map(items.map(item => [item.dataKey, item]));
    for (const key of new Set([..._cache.keys(), ...remote.keys()])) {
      if (touched.has(key)) continue;
      const item = remote.get(key);
      const write = _writes.get(key);
      // A previously failed save may still be retried under its original
      // precondition. Drop an obsolete replacement once a newer row arrives.
      if (write && (write.merge || write.version === (item?.version ?? 0))) continue;
      if (!_cache.has(key) && _lastSave.get(key)?.code === 'version_conflict') continue;
      if (item && item.version < (_versions.get(key) || 0)) continue;
      _writes.delete(key);
      if (item) _populateCache(key, item.data, item.version);
      else { _cache.delete(key); _versions.delete(key); }
    }
  } finally {
    if (_refreshing === touched) _refreshing = null;
  }
}

async function fetchSyncData(syncKey) {
  if (_cache.has(syncKey)) return _cache.get(syncKey);
  const session = _session;
  try {
    const consistent = _lastSave.get(syncKey)?.code === 'version_conflict';
    const res = await authenticatedFetch(`/v1/sync/${encodeURIComponent(syncKey)}${consistent ? '?consistent=1' : ''}`);
    if (!res.ok) return null;
    const item = await res.json();
    if (session !== _session) return null;
    if (!_cache.has(syncKey)) _populateCache(syncKey, item.data, item.version);
    return _cache.get(syncKey);
  } catch {
    return null;
  }
}

export function lastSaveResult(syncKey) { return _lastSave.get(syncKey) || null; }

// DynamoDB map attributes may arrive in a different order on a read.
function sameJson(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}

async function sendWrite(path, data, version) {
  return authenticatedFetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data, version, conditional: true }),
  });
}

// Only an operation with a defined merge can be retried against somebody
// else's revision. A whole-record replacement has no such merge.
async function attemptWrite(syncKey, write) {
  const path = `/v1/sync/${encodeURIComponent(syncKey)}`;
  const conflict = { ok: false, status: 409, conflict: true, code: 'version_conflict' };
  try {
    let res = await sendWrite(path, write.data, write.version);
    if (res.status === 409) {
      // Never pair the rejected payload with a newly fetched version. Identical
      // data can already be durable if the original response was lost.
      const current = await authenticatedFetch(`${path}?consistent=1`);
      if (!current.ok) return conflict;
      const item = await current.json();
      if (!item.version || write.session !== _session) return conflict;
      if (sameJson(item.data, write.data)) {
        return { ok: true, status: current.status, conflict: true, resolution: write.resolution || 'already_saved', version: item.version };
      }
      const merged = write.merge?.(item.data);
      if (merged == null) return conflict;
      write.data = merged;
      write.version = item.version;
      write.resolution = 'merged';
      if (sameJson(merged, item.data)) {
        return { ok: true, status: current.status, conflict: true, resolution: 'merged', version: item.version };
      }
      res = await sendWrite(path, merged, item.version);
      if (res.status === 409) return conflict;
    }
    if (res.ok) {
      const result = await res.json();
      return { ok: true, status: res.status, version: result.version, ...(write.resolution && { conflict: true, resolution: write.resolution }) };
    }
    console.error(`[storage] sync write rejected for "${syncKey}": HTTP ${res.status}`);
    return { ok: false, status: res.status, code: (await res.json().catch(() => ({})))?.code || null };
  } catch (err) {
    console.error('[storage] sync write failed for %s:', syncKey, err);
    return { ok: false, status: null, code: 'network' };
  }
}

function runWrite(syncKey, write, previous) {
  write.inFlight = true;
  _refreshing?.add(syncKey);
  write.promise = (async () => {
    // Two saves in one tab can overlap. Only advance to a preceding local
    // write's revision if its exact payload landed without a remote merge.
    if (previous) {
      const prior = await previous.promise;
      if (write.followsPrevious && prior.ok) {
        if (!prior.conflict) {
          write.version = prior.version;
        } else {
          // This edit may have been composed on the optimistic predecessor
          // before its conflict was resolved. Reapply only its known change.
          const merged = write.merge?.(previous.data, previous.input);
          if (merged != null) {
            write.data = merged;
            write.version = prior.version;
            write.resolution = 'merged';
          }
        }
      }
    }
    if (write.session !== _session) return { ok: false, code: 'session_changed' };
    const result = await attemptWrite(syncKey, write);
    write.inFlight = false;
    if (write.session !== _session) return { ok: false, code: 'session_changed' };
    if (_writes.get(syncKey) === write) {
      _lastSave.set(syncKey, result);
      if (result.ok) {
        _populateCache(syncKey, write.data, result.version);
        _writes.delete(syncKey);
      } else if (result.conflict) {
        // The next reader must get the current record and version together.
        _cache.delete(syncKey);
        _versions.delete(syncKey);
        _writes.delete(syncKey);
        console.error(`[storage] sync write conflict for "${syncKey}"`);
      }
    }
    return result;
  })();
  return write.promise;
}

/** Write through immediately and report whether the save reached the server. */
async function putSyncDataDetailed(syncKey, data, { merge, expectedVersion } = {}) {
  const previous = _writes.get(syncKey);
  const write = {
    input: data, data: structuredClone(data), version: expectedVersion ?? _versions.get(syncKey) ?? 0,
    followsPrevious: expectedVersion === undefined, merge, session: _session,
  };
  _cache.set(syncKey, data);
  _writes.set(syncKey, write);
  return runWrite(syncKey, write, previous);
}

export async function putSyncData(syncKey, data, options) {
  return (await putSyncDataDetailed(syncKey, data, options)).ok;
}

/** One background retry of a failed save, using its original precondition. */
export async function retrySyncData(syncKey) {
  const write = _writes.get(syncKey);
  if (!write) return;
  const result = await write.promise;
  if (!result.ok && _writes.get(syncKey) === write) await runWrite(syncKey, write);
}

async function deleteSyncData(syncKey) {
  _refreshing?.add(syncKey);
  const session = _session;
  const previousSave = _lastSave.get(syncKey);
  const pending = _writes.get(syncKey)?.promise;
  _writes.delete(syncKey);
  _cache.delete(syncKey);
  _versions.delete(syncKey);
  try {
    await pending;
    if (session !== _session) return;
    await authenticatedFetch(`/v1/sync/${encodeURIComponent(syncKey)}`, { method: 'DELETE' });
    if (session === _session) {
      _refreshing?.add(syncKey);
      if (!_writes.has(syncKey) && _lastSave.get(syncKey) === previousSave) {
        _cache.delete(syncKey);
        _versions.delete(syncKey);
      }
    }
  } catch { /* best effort */ }
}

export async function getPreferences() {
  const data = await fetchSyncData('preferences');
  return data || { name: '' };
}

export async function savePreferences(prefs) {
  return putSyncData('preferences', prefs);
}

export async function getLearnerProfile() {
  return fetchSyncData('profile');
}

export async function saveLearnerProfile(profile) {
  return putSyncData('profile', profile);
}

export async function getLearnerProfileSummary() {
  const data = await fetchSyncData('profileSummary');
  return data || '';
}

export async function saveLearnerProfileSummary(summary) {
  return putSyncData('profileSummary', summary);
}

export async function getLessonKB(lessonId) {
  return fetchSyncData(`lessonKB:${lessonId}`);
}

async function syncSnapshot(key) {
  await fetchSyncData(key);
  return { data: _cache.get(key) ?? null, version: _versions.get(key) || 0 };
}

export function getLessonKBSnapshot(lessonId) {
  return syncSnapshot(`lessonKB:${lessonId}`);
}

// A coach turn needs the outcome of its own write, even if another save is queued.
export function saveLessonKBAtVersion(lessonId, kb, expectedVersion) {
  return putSyncDataDetailed(`lessonKB:${lessonId}`, kb, { expectedVersion });
}

export async function saveLessonKB(lessonId, kb) {
  return putSyncData(`lessonKB:${lessonId}`, kb);
}

export async function deleteLessonKB(lessonId) {
  await deleteSyncData(`lessonKB:${lessonId}`);
}

// -- Course progress ----------------------------------------------------------
// Per-learner, per-course distilled summary of progress across a course's
// lessons. Regenerated in the background on each completion; injected into the
// coach context for every other lesson in the course. See courseProgressQueue.

export async function getCourseProgress(courseId) {
  return fetchSyncData(`courseProgress:${courseId}`);
}

/** Capture the unit note and revision together before asking the model. */
export function getCourseProgressSnapshot(courseId) {
  return syncSnapshot(`courseProgress:${courseId}`);
}

export async function saveCourseProgress(courseId, progress, expectedVersion) {
  // A concurrent completion was summarized against a different lesson.
  // Keep that newer note and add only the monotonic completion IDs.
  function merge(current) {
    if (!current || !Array.isArray(progress.completedLessonIds)) return null;
    const priorIds = Array.isArray(current.completedLessonIds) ? current.completedLessonIds : [];
    return {
      ...current,
      completedLessonIds: [...new Set([...priorIds, ...progress.completedLessonIds])],
    };
  }
  return putSyncData(`courseProgress:${courseId}`, progress, { merge, expectedVersion });
}

export async function getActivityKB(activityId) {
  // Activity KBs are stored as part of the lesson's activityKBs collection.
  // Individual lookups scan the cache.
  for (const [key, data] of _cache.entries()) {
    if (!key.startsWith('activityKBs:')) continue;
    if (Array.isArray(data)) {
      const found = data.find(kb => kb.activityId === activityId);
      if (found) return found;
    }
  }
  return null;
}

export async function saveActivityKB(activityId, lessonId, kb) {
  const key = `activityKBs:${lessonId}`;
  let all = await fetchSyncData(key);
  if (!Array.isArray(all)) all = [];
  const idx = all.findIndex(k => k.activityId === activityId);
  const entry = { activityId, lessonId, ...kb };
  if (idx >= 0) all[idx] = entry; else all.push(entry);
  await putSyncData(key, all);
}

export async function getActivityKBsForLesson(lessonId) {
  const data = await fetchSyncData(`activityKBs:${lessonId}`);
  return Array.isArray(data) ? data : [];
}

export async function deleteActivityKBsForLesson(lessonId) {
  await deleteSyncData(`activityKBs:${lessonId}`);
}

export async function getActivities(lessonId) {
  const data = await fetchSyncData(`activities:${lessonId}`);
  return Array.isArray(data) ? data : [];
}

export async function saveActivity(activity) {
  const lessonId = activity.lessonId;
  const key = `activities:${lessonId}`;
  let all = await fetchSyncData(key);
  if (!Array.isArray(all)) all = [];
  const idx = all.findIndex(a => a.id === activity.id);
  if (idx >= 0) all[idx] = activity; else all.push(activity);
  await putSyncData(key, all);
}

export async function deleteActivitiesForLesson(lessonId) {
  await deleteSyncData(`activities:${lessonId}`);
}

export async function getDrafts(lessonId) {
  const data = await fetchSyncData(`drafts:${lessonId}`);
  return Array.isArray(data) ? data : [];
}

export async function getDraftsForActivity(activityId) {
  for (const [key, data] of _cache.entries()) {
    if (!key.startsWith('drafts:')) continue;
    if (Array.isArray(data)) {
      const matched = data.filter(d => d.activityId === activityId);
      if (matched.length > 0) return matched;
    }
  }
  return [];
}

export async function saveDraft(draft) {
  const lessonId = draft.lessonId;
  const key = `drafts:${lessonId}`;
  let all = await fetchSyncData(key);
  if (!Array.isArray(all)) all = [];
  const idx = all.findIndex(d => d.id === draft.id);
  if (idx >= 0) all[idx] = draft; else all.push(draft);
  await putSyncData(key, all);
}

export async function deleteDraftsForLesson(lessonId) {
  await deleteSyncData(`drafts:${lessonId}`);
}

export async function getLessonMessages(lessonId) {
  const data = await fetchSyncData(`messages:${lessonId}`);
  return Array.isArray(data) ? data : [];
}

export function getLessonMessagesSnapshot(lessonId) {
  return syncSnapshot(`messages:${lessonId}`);
}

export async function saveLessonMessages(lessonId, msgs) {
  const key = `messages:${lessonId}`;
  if (!_cache.has(key)) await getLessonMessages(lessonId);
  // Another local append may have landed while the initial read was pending.
  let all = Array.isArray(_cache.get(key)) ? _cache.get(key) : [];
  const withTimestamps = msgs.map(m => ({ ...m, timestamp: m.timestamp || Date.now() }));
  const combined = fitMessages([...all, ...withTimestamps]);
  // Past the budget even after trimming: the server would refuse it (413) on
  // this and every later turn. Don't send it; say why instead.
  if (byteSize(combined) > MESSAGES_BUDGET) {
    _cache.set(key, combined);
    return 'too_long';
  }
  function merge(current, previousInput) {
    // When queued behind a known append, the optimistic prefix can become
    // [first, remote, A] instead of [first, A]. Subsequent remote conflicts
    // must also check the resolved prefix. An unrelated history still fails.
    if (previousInput === all) all = current;
    // Only append onto the same conversation. If another client replaced
    // or reset its history there is no safe automatic ordering.
    if (!Array.isArray(current) || current.length < all.length) return null;
    if (!all.every((message, i) => sameJson(message, current[i]))) return null;
    const extra = current.slice(all.length);
    const alreadyAppended = extra.some((_, i) => withTimestamps.every((message, j) => sameJson(message, extra[i + j])));
    if (alreadyAppended) return current;
    const merged = fitMessages([...current, ...withTimestamps]);
    return byteSize(merged) <= MESSAGES_BUDGET ? merged : null;
  }
  return putSyncData(key, combined, { merge });
}

// The conversation is one DynamoDB item (400 KB cap; the server refuses over
// 380 KB). Replies saved before 2026-11-25 carry `metadata.agents` (the
// removed "Behind this response" detail, ~1 KB each), the part we can drop:
// oldest replies first, until the record fits. The conversation text itself
// is never trimmed.
export const MESSAGES_BUDGET = 340 * 1024;
const byteSize = (m) => new TextEncoder().encode(JSON.stringify(m)).length;
export function fitMessages(msgs, budget = MESSAGES_BUDGET) {
  const size = byteSize;
  if (size(msgs) <= budget) return msgs;
  const out = msgs.slice();
  for (let i = 0; i < out.length && size(out) > budget; i++) {
    if (!out[i]?.metadata?.agents) continue;
    const { agents: _agents, ...rest } = out[i].metadata;
    out[i] = { ...out[i], metadata: Object.keys(rest).length ? rest : null };
  }
  return out;
}

/**
 * True when the cached conversation is over the budget even after trimming:
 * the text alone is too long, so every later save will be refused too.
 */
export function conversationTooLong(lessonId) {
  const all = _cache.get(`messages:${lessonId}`);
  return Array.isArray(all) && byteSize(all) > MESSAGES_BUDGET;
}

/**
 * Overwrite the full conversation record. Unlike saveLessonMessages (which
 * appends), this replaces — used by the legacy-image migration in
 * lessonEngine to rewrite a record with images extracted into their own
 * `screenshot:*` records. Returns putSyncData's durability boolean.
 */
export async function replaceLessonMessages(lessonId, msgs, expectedVersion) {
  return putSyncData(`messages:${lessonId}`, msgs, { expectedVersion });
}

export async function clearLessonMessages(lessonId) {
  await deleteSyncData(`messages:${lessonId}`);
}

export async function saveUserLesson(lessonId, markdown) {
  await putSyncData(`lessons:${lessonId}`, { lessonId, markdown, createdAt: Date.now() });
}

export async function getUserLessons() {
  const lessons = [];
  for (const [key, data] of _cache.entries()) {
    if (key.startsWith('lessons:') && data) {
      lessons.push(data);
    }
  }
  return lessons;
}

export async function getUserLessonMarkdown(lessonId) {
  const data = await fetchSyncData(`lessons:${lessonId}`);
  return data?.markdown || null;
}

export async function deleteUserLesson(lessonId) {
  await deleteSyncData(`lessons:${lessonId}`);
}

const AUTH_STORAGE_KEY = 'plato_auth';

export async function getAuthTokens() {
  try {
    const stored = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    return parsed.accessToken ? parsed : null;
  } catch {
    return null;
  }
}

export async function saveAuthTokens({ accessToken, refreshToken }) {
  try {
    const existing = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || '{}');
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
      ...existing, accessToken, refreshToken,
    }));
  } catch { /* storage full or disabled */ }
}

export async function clearAuth() {
  localStorage.removeItem(AUTH_STORAGE_KEY);
  clearCache();
}

export async function getAuthUser() {
  try {
    const stored = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!stored) return null;
    return JSON.parse(stored).user || null;
  } catch {
    return null;
  }
}

export async function saveAuthUser(user) {
  try {
    const existing = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || '{}');
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ ...existing, user }));
  } catch { /* storage full or disabled */ }
}

export async function getOnboardingComplete() {
  // With login required, onboarding is always considered complete
  return true;
}

export async function saveOnboardingComplete() {
  // No-op — login replaces onboarding
}

// -- Delete functions (used by sync.js and lesson reset) ----------------------

export async function deleteProfile() {
  await deleteSyncData('profile');
}

export async function deleteProfileSummary() {
  await deleteSyncData('profileSummary');
}

export async function deletePreferences() {
  await deleteSyncData('preferences');
}

export async function deleteLessonProgress(lessonId) {
  // Pasted images live in their own `screenshot:*` records, referenced by key
  // from the conversation's messages. Delete them too so a lesson reset
  // doesn't orphan image records in sync-data.
  try {
    const msgs = await getLessonMessages(lessonId);
    const keys = msgs.flatMap((m) =>
      Array.isArray(m.metadata?.imageKeys) ? m.metadata.imageKeys : []);
    await Promise.all([...new Set(keys)].map((k) => deleteScreenshot(k)));
  } catch { /* best effort — orphaned screenshot records are harmless */ }
  await deleteDraftsForLesson(lessonId);
  await deleteActivitiesForLesson(lessonId);
  await deleteActivityKBsForLesson(lessonId);
  await deleteLessonKB(lessonId);
  await clearLessonMessages(lessonId);
  // The lesson's Trace goes with it (best effort).
  await deleteTrace(lessonId).catch(() => {});
}

// -- Trace records -------------------------------------------------------------
//
// Trace mode (lib/lessonTrace.js) keeps its own `trace:<scope>:<t|b|p>:<id>`
// records. They never enter the cache: a conversation's trace can be over a
// megabyte, and it is only read when someone opens it. Each is written once,
// so no version is tracked.

/** Write one Trace record. Never throws; `{ ok, status }`. */
export async function putTraceRecord(key, data) {
  try {
    const res = await authenticatedFetch(`/v1/sync/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data, version: 0 }),
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: null };
  }
}

/**
 * Every Trace record in a scope (or one kind: 't', 'b', 'p'), oldest first.
 * A server from before Trace mode ignores `prefix` and returns everything, so
 * the reply is filtered here.
 */
export async function listTraceRecords(scope, kind = '') {
  const prefix = `trace:${traceScopeKey(scope)}:${kind ? kind + ':' : ''}`;
  try {
    const res = await authenticatedFetch(`/v1/sync?prefix=${encodeURIComponent(prefix)}`);
    if (!res.ok) return [];
    const items = await res.json();
    return (Array.isArray(items) ? items : [])
      .filter((i) => typeof i?.dataKey === 'string' && i.dataKey.startsWith(prefix))
      .sort((a, b) => (a.dataKey < b.dataKey ? -1 : 1));
  } catch {
    return [];
  }
}

/**
 * Delete a scope's Trace, one key at a time. Never by prefix on
 * DELETE /v1/sync: an older server would ignore the prefix and delete all of
 * the learner's data.
 */
export async function deleteTrace(scope) {
  const items = await listTraceRecords(scope);
  await Promise.all(items.map((i) => authenticatedFetch(`/v1/sync/${encodeURIComponent(i.dataKey)}`, { method: 'DELETE' }).catch(() => {})));
}

// -- Screenshots --------------------------------------------------------------
//
// Each pasted image is its own `screenshot:<key>` sync-data record. They are
// deliberately NOT embedded in the `messages:<lessonId>` record: a single
// base64 screenshot can be hundreds of KB, and inlining them blew the
// conversation record past DynamoDB's 400 KB item limit — the write then
// failed silently and the learner's conversation vanished on the next sync
// (issues #191, #193). One image per record keeps every record small.

export async function saveScreenshot(key, dataUrl) {
  return putSyncData(`screenshot:${key}`, dataUrl);
}

export async function getScreenshot(key) {
  return fetchSyncData(`screenshot:${key}`);
}

export async function deleteScreenshot(key) {
  await deleteSyncData(`screenshot:${key}`);
}
