/**
 * Sequential profile update queue — prevents concurrent updates from overwriting each other.
 */

import { tracedFollowUp, openTrace } from './traceSession.js';
import {
  getLearnerProfile, saveLearnerProfile, saveLearnerProfileSummary,
} from '../../js/storage.js';
import * as orchestrator from '../../js/orchestrator.js';
import { syncIfUnsaved } from './syncDebounce.js';

let _profileUpdateQueue = Promise.resolve();

// The learner's own notes about themselves (Settings → Learner Profile → Add
// Feedback), kept verbatim. The profile agents read them and must keep the
// profile consistent with them, but can't change or drop them: mergeProfile
// always keeps the stored list. Newest last.
export const MAX_LEARNER_NOTES = 10;
export const MAX_LEARNER_NOTE_LENGTH = 500;

/** The profile with one more learner note (trimmed, capped). Pure. */
export function withLearnerNote(profile, text, at = Date.now()) {
  const note = String(text || '').trim().slice(0, MAX_LEARNER_NOTE_LENGTH);
  if (!note) return profile;
  const notes = [...(Array.isArray(profile?.learnerNotes) ? profile.learnerNotes : []), { text: note, at }];
  return { ...profile, learnerNotes: notes.slice(-MAX_LEARNER_NOTES) };
}

/** The profile without the note at `index`. Pure. */
export function withoutLearnerNote(profile, index) {
  const notes = Array.isArray(profile?.learnerNotes) ? profile.learnerNotes : [];
  return { ...profile, learnerNotes: notes.filter((_, i) => i !== index) };
}

export function queueProfileUpdate(fn, { background = true } = {}) {
  const update = _profileUpdateQueue.then(fn);
  // Later updates must run even if this one fails. Settings handles its own
  // error so it can tell the learner that their note is already saved.
  _profileUpdateQueue = update.catch(e => {
    if (background) console.error('[plato] Profile update failed:', e?.message || e, e?.stack);
  });
  return background ? _profileUpdateQueue : update;
}

function defaultProfile() {
  return {
    name: '', goal: '',
    masteredLessons: [], activeLessons: [],
    strengths: [], weaknesses: [],
    preferences: {},
    createdAt: Date.now(), updatedAt: Date.now(),
  };
}

const UNSAFE_PREF_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function asPlainPrefs(prefs) {
  return prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
}

function samePreferenceValue(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.hasOwn(b, k) && samePreferenceValue(a[k], b[k]));
}

function hasStaleDeletion(latest, snapshot, returned, source) {
  if (source !== 'learner-removed' || !snapshot) return false;
  const latestPrefs = asPlainPrefs(latest?.preferences);
  const snapshotPrefs = asPlainPrefs(snapshot?.preferences);
  const returnedPrefs = returned?.preferences && typeof returned.preferences === 'object' && !Array.isArray(returned.preferences)
    ? returned.preferences
    : null;
  if (!returnedPrefs) return false;
  return Object.entries(returnedPrefs).some(([key, value]) => (
    !UNSAFE_PREF_KEYS.has(key)
    && value === null
    && Object.hasOwn(latestPrefs, key)
    && (!Object.hasOwn(snapshotPrefs, key) || !samePreferenceValue(latestPrefs[key], snapshotPrefs[key]))
  ));
}

export function mergeProfile(existing, returned, { source, snapshot } = {}) {
  const merged = { ...existing };
  for (const key of ['name', 'goal']) {
    if (returned[key]) merged[key] = returned[key];
  }
  for (const key of ['masteredLessons', 'activeLessons']) {
    const combined = [...(existing[key] || []), ...(returned[key] || [])];
    merged[key] = [...new Set(combined)];
  }
  for (const key of ['strengths', 'weaknesses']) {
    merged[key] = (returned[key]?.length > 0) ? returned[key] : (existing[key] || []);
  }
  const existingPrefs = asPlainPrefs(existing?.preferences);
  const returnedPrefs = returned?.preferences && typeof returned.preferences === 'object' && !Array.isArray(returned.preferences)
    ? returned.preferences
    : null;
  const snapshotPrefs = snapshot ? asPlainPrefs(snapshot.preferences) : existingPrefs;
  const preferences = { ...existingPrefs };
  if (returnedPrefs) {
    for (const [key, value] of Object.entries(returnedPrefs)) {
      if (UNSAFE_PREF_KEYS.has(key) || value === undefined) continue;
      if (value === null) {
        // Explicit JSON null retracts an existing preference only during note
        // removal, and only if its stored value still matches the snapshot sent
        // to the updater (preserving newer in-flight updates).
        if (
          source === 'learner-removed'
          && Object.hasOwn(preferences, key)
          && Object.hasOwn(snapshotPrefs, key)
          && samePreferenceValue(preferences[key], snapshotPrefs[key])
        ) {
          delete preferences[key];
        }
        // Keep deletion markers out of storage for every source.
        continue;
      }
      // An echo from an older snapshot must also respect a key that a
      // subsequent write deleted.
      if (
        snapshot
        && Object.hasOwn(snapshotPrefs, key)
        && !samePreferenceValue(preferences[key], snapshotPrefs[key])
        && samePreferenceValue(value, snapshotPrefs[key])
      ) {
        continue;
      }
      preferences[key] = value;
    }
  }
  merged.preferences = preferences;
  // The learner's own notes are theirs: an agent's copy is ignored.
  if (Array.isArray(existing.learnerNotes)) merged.learnerNotes = existing.learnerNotes;
  else delete merged.learnerNotes;
  merged.createdAt = existing.createdAt || returned.createdAt;
  merged.updatedAt = returned.updatedAt || Date.now();
  return merged;
}

// A summary sentence about where a fact came from, not about the learner:
// "Any coach observation … does not override their self-described beginner
// status", "No learner notes currently override this profile". The prompts
// forbid these, and the agents still wrote them about 1 in 6 times (agent
// evaluations P4, P6, P11, O4; the same on main). The learner reads the
// summary, so plato's code takes those sentences out, and any about AI use
// or copying ("with no evidence of AI-generated content", P11).
const PROVENANCE = /\b(?:ignored|overrid\w*|according to|was told|observations?|ai[- ]generated|chatgpt|copied|plagiar\w*|the coach (?:noted|noticed|said)|(?:learner|their|the|a|any|this|that|system|admin|coach) notes?\b|(?:removed|removing|deleted) (?:the |a |their )?note)/i;

/** The summary without sentences about its sources. Pure; never empty when the input wasn't. */
export function withoutProvenance(summary) {
  // A clause saying which lesson showed it comes off; the fact stays ("…write
  // clearly, as shown in their completed professional identity lesson": O2).
  const text = String(summary || '').trim().replace(/,?\s*as (?:shown|demonstrated|seen|evidenced|evident) (?:in|by|from)[^.;!?]*(?=[.;!?])/gi, '');
  const sentences = text.match(/[^.!?]+[.!?]+["”’)]*|[^.!?]+$/g) || [];
  const kept = sentences.filter((x) => !PROVENANCE.test(x)).map((x) => x.trim());
  return kept.length ? kept.join(' ') : text;
}

async function saveProfileResult(existing, result, trace, { source } = {}) {
  if (!result?.profile) {
    // null: the note was screened out (learnerNoteFilter), which is expected.
    if (result !== null) console.error('[plato] Profile update agent returned no profile:', result);
    trace?.step('profileUnchanged', { why: result === null ? 'the note was screened out, so the agent was not asked' : 'the agent returned no profile' });
    return null;
  }
  // Re-read the latest stored profile so concurrent updates (for example, a note
  // added while a background removal is in flight) aren't overwritten, and pass
  // the pre-call snapshot so deletions only apply to values that haven't changed.
  const latest = (await getLearnerProfile()) || existing;
  const merged = mergeProfile(latest, result.profile, { source, snapshot: existing });
  const savedProfile = await saveLearnerProfile(merged);
  syncIfUnsaved(savedProfile, 'profile');
  const staleDeletion = hasStaleDeletion(latest, existing, result.profile, source);
  let savedSummary = null;
  const cleanedSummary = result.summary && !staleDeletion ? withoutProvenance(result.summary) : null;
  if (cleanedSummary) { savedSummary = await saveLearnerProfileSummary(cleanedSummary); syncIfUnsaved(savedSummary, 'profileSummary'); }
  // The learner's own notes and the lesson lists are kept by code whatever the agent returned (mergeProfile).
  trace?.step('profileSaved', { call: trace.lastCall(), before: latest, returned: result.profile, after: merged, summary: cleanedSummary || null, saved: { profile: savedProfile, summary: savedSummary } });
  return { profile: merged, summary: cleanedSummary };
}

// -- The learner's own notes (Settings → Learner Profile) ---------------------
//
// Each is its own Trace turn in the `profile` scope when Trace mode is on
// (#595): what the person did, the agent call, and what was saved.

/**
 * Add Feedback: keep the learner's words verbatim first (later updates can't
 * drop them), then let the profile agent revise the profile. Throws if the
 * agent call fails; the note itself is already saved by then.
 */
export async function addLearnerNote(text) {
  const feedback = String(text ?? '').trim();
  if (!feedback) return;
  const trace = await openTrace('profile', 'profile');
  try {
    const profile = withLearnerNote(await ensureProfileExists(), feedback);
    const added = profile.learnerNotes.at(-1);
    const saved = await saveLearnerProfile(profile);
    syncIfUnsaved(saved, 'profile');
    trace?.step('noteChange', { action: 'added', text: feedback, saved: saved === true });
    // A pending removal or completion may change both the profile and its
    // summary. Give the agent the state after that update has finished.
    await queueProfileUpdate(async () => {
      const current = await ensureProfileExists();
      if (!current.learnerNotes?.some(note => note.at === added.at && note.text === added.text)) {
        trace?.step('profileUnchanged', { why: 'the note was no longer saved when the profile update began' });
        return;
      }
      const result = await orchestrator.updateProfileFromFeedback(current, feedback, {
        lessonName: 'Settings', activityType: 'feedback', activityGoal: 'User-provided profile feedback',
      }, 'learner', trace ? { trace } : undefined);
      await saveProfileResult(current, result, trace, { source: 'learner' });
    }, { background: false });
  } catch (e) {
    trace?.fail(e);
    throw e;
  } finally {
    trace?.flush();
  }
}

/**
 * Remove the note at `index`. The note goes at once; the profile agent then
 * revises the profile in the background so it stops following that note.
 * Returns `{ notes, done }` (`done` settles when the background update has),
 * or null when there is no such note. `onSummary` hears a rewritten summary.
 */
export async function removeLearnerNote(index, { onSummary } = {}) {
  const profile = await ensureProfileExists();
  const removed = profile.learnerNotes?.[index];
  if (!removed) return null;
  const next = withoutLearnerNote(profile, index);
  const saved = await saveLearnerProfile(next);
  syncIfUnsaved(saved, 'profile');
  const done = queueProfileUpdate(async () => {
    const trace = await openTrace('profile', 'profile');
    try {
      trace?.step('noteChange', { action: 'removed', text: removed.text, saved: saved === true });
      const current = await ensureProfileExists();
      const result = await orchestrator.updateProfileFromFeedback(current, removed.text, {
        lessonName: 'Settings', activityType: 'feedback', activityGoal: 'User removed a profile note',
      }, 'learner-removed', trace ? { trace } : undefined);
      const savedResult = await saveProfileResult(current, result, trace, { source: 'learner-removed' });
      if (savedResult?.summary) onSummary?.(savedResult.summary);
    } catch (e) {
      trace?.fail(e);
      throw e;
    } finally {
      trace?.flush();
    }
  });
  return { notes: next.learnerNotes, done };
}

export async function ensureProfileExists(name = '') {
  let profile = await getLearnerProfile();
  if (!profile) {
    profile = defaultProfile();
    profile.name = name;
    await saveLearnerProfile(profile);
    await saveLearnerProfileSummary('New learner — profile will be built as they learn.');
  }
  return profile;
}

/**
 * Incremental profile update after assessment (code, no LLM call).
 */
export function updateProfileInBackground(lessonId, assessmentResult) {
  queueProfileUpdate(async () => {
    const profile = await ensureProfileExists();
    const updated = orchestrator.incrementalProfileUpdate(profile, lessonId, assessmentResult);
    syncIfUnsaved(await saveLearnerProfile(updated), 'profile');
  });
}

/**
 * Deep profile update on lesson completion (LLM call).
 */
export function updateProfileOnCompletionInBackground(lessonKB, lesson) {
  queueProfileUpdate(() => tracedFollowUp(lesson.lessonId, 'learner-profile-owner', 'the lesson was completed', async (trace) => {
    const profile = await ensureProfileExists();
    const result = await orchestrator.updateProfileOnCompletion(
      profile, lessonKB, lesson.name, lesson.lessonId, lessonKB.activitiesCompleted, trace ? { trace } : undefined
    );
    // masteredLessons is system-managed (no longer echoed by the agent —
    // see orchestrator.profileForAgent). Record the completion in code so
    // mergeProfile unions it into the stored profile.
    if (result?.profile) {
      result.profile.masteredLessons = [...new Set([...(result.profile.masteredLessons || []), lesson.lessonId])];
    }
    await saveProfileResult(profile, result, trace, { source: 'completion' });
  }));
}

/**
 * Profile update from a coach observation (LLM call).
 */
export function updateProfileFromObservation(lessonKB, observation) {
  // Traced under the lesson it came from, when the lesson is known.
  const run = async (trace) => {
    const profile = await ensureProfileExists();
    const result = await orchestrator.updateProfileFromFeedback(profile, observation, {
      lessonName: lessonKB.name || 'Lesson', activityType: 'coaching', activityGoal: 'Coach observation',
    }, 'coach', trace ? { trace } : undefined);
    await saveProfileResult(profile, result, trace, { source: 'coach' });
  };
  queueProfileUpdate(() => (lessonKB?.lessonId ? tracedFollowUp(lessonKB.lessonId, 'learner-profile-update', 'the coach noted something about the learner', run) : run(undefined)));
}

