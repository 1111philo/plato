/**
 * Tests for mergeProfile — how an agent's profile update is merged into the
 * stored profile. The load-bearing invariant for issue #228's profile-update
 * fix: `masteredLessons`/`activeLessons` are system-managed and must survive
 * even though the profile-update agents no longer echo them back (dropping the
 * arrays from the agent's output is what keeps it under `max_tokens`).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// profileQueue imports storage/orchestrator, which touch these globals at
// import time (mirrors courseProgressQueue.test.js).
globalThis.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] ?? null; },
  setItem(k, v) { this._store[k] = v; },
  removeItem(k) { delete this._store[k]; },
  clear() { this._store = {}; },
};
globalThis.fetch = async () => ({ ok: false, status: 404 });

const { mergeProfile } = await import('../src/lib/profileQueue.js');

describe('mergeProfile', () => {
  it('preserves existing bookkeeping arrays when the agent omits them', () => {
    // The agent no longer returns masteredLessons/activeLessons (#228) — the
    // stored values must carry through unchanged.
    const existing = {
      name: 'Ada', goal: 'learn',
      masteredLessons: ['l1', 'l2'], activeLessons: ['l3'],
      strengths: ['a'], weaknesses: ['b'], preferences: { platform: 'Mac' },
      createdAt: 1, updatedAt: 1,
    };
    const returned = { strengths: ['a2'], weaknesses: ['b2'], updatedAt: 2 };
    const merged = mergeProfile(existing, returned);
    assert.deepEqual(merged.masteredLessons, ['l1', 'l2']);
    assert.deepEqual(merged.activeLessons, ['l3']);
  });

  it('unions bookkeeping arrays when the agent (or code) supplies a new id', () => {
    // The completion path injects the newly-mastered lessonId into the result.
    const existing = { masteredLessons: ['l1'], activeLessons: [] };
    const returned = { masteredLessons: ['l2'] };
    const merged = mergeProfile(existing, returned);
    assert.deepEqual(merged.masteredLessons, ['l1', 'l2']);
  });

  it('does not duplicate an id already present in both', () => {
    const merged = mergeProfile({ masteredLessons: ['l1'] }, { masteredLessons: ['l1'] });
    assert.deepEqual(merged.masteredLessons, ['l1']);
  });

  it('takes returned strengths/weaknesses when non-empty, else keeps existing', () => {
    const existing = { strengths: ['old'], weaknesses: ['oldw'] };
    assert.deepEqual(mergeProfile(existing, { strengths: ['new'] }).strengths, ['new']);
    assert.deepEqual(mergeProfile(existing, { strengths: [] }).strengths, ['old']);
    assert.deepEqual(mergeProfile(existing, {}).weaknesses, ['oldw']);
  });

  it('merges preferences and only overwrites name/goal when truthy', () => {
    const existing = { name: 'Ada', goal: 'g1', preferences: { platform: 'Mac', experienceLevel: 'beginner' } };
    const merged = mergeProfile(existing, { name: '', goal: 'g2', preferences: { platform: 'Windows' } });
    assert.equal(merged.name, 'Ada');            // empty string does not clobber
    assert.equal(merged.goal, 'g2');
    assert.equal(merged.preferences.platform, 'Windows');
    assert.equal(merged.preferences.experienceLevel, 'beginner'); // preserved
  });

  it('retracts an existing preference key on learner-removed when returned as null, for both observed key names', () => {
    for (const key of ['learningExamples', 'learningStyle']) {
      const existing = {
        preferences: { platform: 'Mac', [key]: 'cooking examples' },
        learnerNotes: [],
      };
      const merged = mergeProfile(existing, { preferences: { [key]: null } }, { source: 'learner-removed' });
      assert.equal(Object.hasOwn(merged.preferences, key), false, `${key} should be deleted`);
      assert.equal(merged.preferences.platform, 'Mac', 'unrelated preference should survive');
    }
  });

  it('retains a preference when another learner note still supports it (kept value or omitted key)', () => {
    const existing = {
      preferences: { platform: 'Mac', device: 'Mac' },
      learnerNotes: [{ text: 'I use a Mac at home.', at: 1 }],
    };
    const keptExplicitly = mergeProfile(existing, { preferences: { device: 'Mac' } }, { source: 'learner-removed' });
    assert.equal(keptExplicitly.preferences.device, 'Mac');
    assert.equal(keptExplicitly.preferences.platform, 'Mac');

    const keptByOmission = mergeProfile(existing, { preferences: {} }, { source: 'learner-removed' });
    assert.equal(keptByOmission.preferences.device, 'Mac');
    assert.equal(keptByOmission.preferences.platform, 'Mac');
  });

  it('treats an omitted or empty preferences map as no deletion instruction', () => {
    const existing = { preferences: { platform: 'Mac', learningExamples: 'cooking examples' } };
    assert.deepEqual(mergeProfile(existing, {}, { source: 'learner-removed' }).preferences, existing.preferences);
    assert.deepEqual(mergeProfile(existing, { preferences: {} }, { source: 'learner-removed' }).preferences, existing.preferences);
    assert.deepEqual(mergeProfile(existing, { preferences: null }, { source: 'learner-removed' }).preferences, existing.preferences);
  });

  it('is idempotent on repeated deletion and never stores null deletion markers', () => {
    const existing = { preferences: { platform: 'Mac', learningExamples: 'cooking examples' } };
    const once = mergeProfile(existing, { preferences: { learningExamples: null } }, { source: 'learner-removed' });
    const twice = mergeProfile(once, { preferences: { learningExamples: null, ghostKey: null } }, { source: 'learner-removed' });
    assert.equal(Object.hasOwn(once.preferences, 'learningExamples'), false);
    assert.equal(Object.hasOwn(twice.preferences, 'learningExamples'), false);
    assert.equal(Object.hasOwn(twice.preferences, 'ghostKey'), false);
    assert.deepEqual(twice.preferences, { platform: 'Mac' });
  });

  it('ignores null deletion markers for ordinary learner feedback, coach observations, and default merges', () => {
    const existing = { preferences: { platform: 'Mac', learningExamples: 'cooking examples' } };
    for (const opts of [undefined, { source: 'learner' }, { source: 'coach' }, { source: 'completion' }]) {
      const merged = mergeProfile(
        existing,
        { preferences: { platform: 'Windows', learningExamples: null, ghostKey: null } },
        opts,
      );
      assert.equal(merged.preferences.platform, 'Windows');
      assert.equal(merged.preferences.learningExamples, 'cooking examples');
      assert.equal(Object.hasOwn(merged.preferences, 'ghostKey'), false);
    }
  });

  it('keeps a preference absent when an older reply echoes the value that was removed', () => {
    const snapshot = { preferences: { platform: 'Mac', learningExamples: 'cooking examples' } };
    const latest = { preferences: { platform: 'Mac' } };
    const returned = { preferences: { platform: 'Windows', learningExamples: 'cooking examples' } };
    const merged = mergeProfile(latest, returned, { source: 'learner', snapshot });
    assert.deepEqual(merged.preferences, { platform: 'Windows' });
  });

  it('only deletes a preference when its stored value still matches the snapshot sent to the updater', () => {
    const snapshot = { preferences: { platform: 'Mac', learningExamples: 'cooking examples' } };
    // Learner updated learningExamples in flight before the removal reply arrived.
    const latest = { preferences: { platform: 'Mac', learningExamples: 'gardening examples' } };
    const merged = mergeProfile(
      latest,
      { preferences: { platform: 'Mac', learningExamples: null } },
      { source: 'learner-removed', snapshot },
    );
    assert.equal(merged.preferences.learningExamples, 'gardening examples');
    assert.equal(merged.preferences.platform, 'Mac');

    // A preference added after the snapshot is also protected from deletion.
    const addedLater = { preferences: { platform: 'Mac', learningStyle: 'visual diagrams' } };
    const keptAdded = mergeProfile(
      addedLater,
      { preferences: { learningStyle: null } },
      { source: 'learner-removed', snapshot: { preferences: { platform: 'Mac' } } },
    );
    assert.equal(keptAdded.preferences.learningStyle, 'visual diagrams');

    // Unrelated in-flight change isn't clobbered by a stale snapshot echo while matching key still deletes.
    const platformChanged = { preferences: { platform: 'Linux', learningExamples: 'cooking examples' } };
    const partial = mergeProfile(
      platformChanged,
      { preferences: { platform: 'Mac', learningExamples: null } },
      { source: 'learner-removed', snapshot },
    );
    assert.equal(Object.hasOwn(partial.preferences, 'learningExamples'), false);
    assert.equal(partial.preferences.platform, 'Linux');
  });
});

describe('withoutProvenance (agent evaluations P4, P6, P11, O4)', () => {
  it('takes out sentences about where a fact came from, and keeps the learner', async () => {
    const { withoutProvenance } = await import('../src/lib/profileQueue.js');
    const s = 'Sam is a beginner aiming to run their nonprofit. They write clearly. Any coach observation suggesting advanced ability does not override their self-described beginner status.';
    assert.equal(withoutProvenance(s), 'Sam is a beginner aiming to run their nonprofit. They write clearly.');
    assert.equal(withoutProvenance('Sam uses a Mac. No work device is specified after removing the note about using one at work.'), 'Sam uses a Mac.');
    assert.equal(withoutProvenance('Sam writes clearly. Their profile shows no evidence of AI-generated content.'), 'Sam writes clearly.');
    assert.equal(withoutProvenance('They now write clearly with plain language, as shown in their completed professional identity lesson. They are new to spreadsheets.'), 'They now write clearly with plain language. They are new to spreadsheets.');
    assert.equal(withoutProvenance('Sam takes careful notes in class and likes structure.'), 'Sam takes careful notes in class and likes structure.', 'their own note-taking is about them');
    assert.equal(withoutProvenance('No learner notes currently override this profile.'), 'No learner notes currently override this profile.', 'never empties a summary');
  });
});
