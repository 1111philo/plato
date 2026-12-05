/**
 * The Trace view's wording (#595): real recorded lessons, described.
 * Every step must come out as a plain sentence with who decided it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { store, LESSON, reset, signIn, settle } from './helpers/fake-plato.js';

const { clearCache, savePreferences } = await import('../js/storage.js');
const { startLesson, sendMessage } = await import('../src/lib/lessonEngine.js');
const { describeTrace, traceToText, technologyFor } = await import('../src/lib/traceView.js');
const { STEPS, STAGES } = await import('../src/lib/transparency.js');

const ID = LESSON.lessonId;
async function record(messages) {
  reset(); clearCache(); signIn();
  await savePreferences({ name: '', traceScopes: [ID] });
  await startLesson(ID, LESSON, () => {});
  for (const text of messages) { try { await sendMessage(ID, LESSON, text, null, [], () => {}); } catch { /* a failed turn is part of the script */ } }
  await settle();
  return describeTrace([...store.keys()].filter((k) => k.startsWith(`trace:${ID}:`)).map((dataKey) => ({ dataKey, data: store.get(dataKey) })));
}

describe('describeTrace', () => {
  it('every step of a full lesson reads as a sentence, with who decided and the exact text behind it', async () => {
    const view = await record(['My first answer.', 'MOCK_NOTAGS A second thought.', 'MOCK_COMPLETE MOCK_UNBACKED done?', 'MOCK_COMPLETE I applied it to my garden plan.']);
    const seen = new Set();
    for (const turn of view.exchanges) {
      assert.ok(turn.title && turn.verdict.text && turn.verdict.sourceLabel && turn.verdict.short);
      // Grouped in the stages a person reads, in their fixed order.
      const order = turn.stages.map((st) => Object.keys(STAGES).indexOf(st.id));
      assert.deepEqual(order, [...order].sort((a, b) => a - b));
      for (const st of turn.stages) assert.ok(st.title && (st.steps.length || st.followups));
      for (const s of turn.steps) {
        seen.add(s.type);
        assert.ok(s.title, `${s.type} has no title`);
        assert.ok(s.summary && !/undefined|\[object Object\]|NaN/.test(s.summary), `${s.type}: "${s.summary}"`);
        assert.ok(['model', 'instructions', 'code', 'person'].includes(s.source));
        for (const d of s.details) assert.ok(d.label && typeof d.text === 'string' && !/\[object Object\]/.test(d.text), `${s.type} detail ${d.label}`);
      }
    }
    // The script reaches most of what a lesson can do.
    for (const t of ['lesson', 'planned', 'validation', 'plugins', 'input', 'state', 'tail', 'context', 'call', 'parsed', 'tagRepair', 'gradingPlan', 'verdict', 'verdictApplied', 'heldRewrite', 'claimCheck', 'applied', 'save', 'event', 'followUp', 'profileSaved']) {
      assert.ok(seen.has(t), `the script never recorded "${t}"`);
    }
    assert.ok([...seen].every((t) => STEPS[t]));
  });

  it('one exchange per turn, titled from what the learner wrote, with the background agents it set off inside it', async () => {
    const view = await record(['My first answer.']);
    assert.deepEqual(view.exchanges.map((t) => [t.n, t.kind]), [[1, 'start'], [2, 'turn']]);
    assert.equal(view.exchanges[0].title, 'Lesson start');
    assert.equal(view.exchanges[1].title, 'Your message: “My first answer.”');
    assert.equal(view.exchanges[1].you, 'My first answer.');
    assert.match(view.exchanges[1].saw, /Good thinking/);
    assert.match(view.exchanges[1].headline, /^Progress \d+ → \d+ of 10$/);
    const background = view.exchanges[1].stages.find((st) => st.id === 'background');
    assert.equal(background.followups[0].title, 'Learner Profile Update');
    assert.ok(background.followups[0].steps.some((s) => s.type === 'profileSaved'));
  });

  it('shows the lesson only where it matters: at the start, or when it was edited mid-lesson', async () => {
    const view = await record(['My first answer.', 'And another.']);
    assert.ok(view.exchanges[0].steps.some((s) => s.type === 'lesson'));
    assert.ok(view.exchanges.slice(1).every((e) => !e.steps.some((s) => s.type === 'lesson')));
    // Edited after the learner started: shown, and flagged.
    const items = [...store.keys()].filter((k) => k.startsWith(`trace:${ID}:`)).map((dataKey) => ({ dataKey, data: structuredClone(store.get(dataKey)) }));
    const last = items.filter((i) => i.data.kind === 'turn').at(-1);
    last.data.steps.find((s) => s.type === 'lesson').updatedAt = '2099-01-01T00:00:00Z';
    items.find((i) => i.data.kind === 'start').data.steps.find((s) => s.type === 'lesson').updatedAt = '2026-01-01T00:00:00Z';
    const edited = describeTrace(items).exchanges.at(-1);
    assert.ok(edited.flags.some((f) => f.id === 'edited'));
    assert.equal(edited.steps.find((s) => s.type === 'lesson').stage, 'prepared');
  });

  it('says who shaped each result: the model, plato’s instructions, or plato’s code', async () => {
    const view = await record(['My first answer.', 'MOCK_NOTAGS A second thought.', 'MOCK_COMPLETE MOCK_UNBACKED done?', 'MOCK_COMPLETE I applied it to my garden plan.']);
    const turns = view.exchanges.filter((t) => t.kind === 'turn');
    assert.equal(turns[0].verdict.source, 'model');
    assert.match(turns[0].verdict.text, /plato’s code changed nothing/);
    assert.equal(turns[1].verdict.source, 'instructions');
    assert.equal(turns[2].verdict.source, 'code');
    assert.match(turns[2].verdict.text, /Completion was held/);
    assert.equal(turns[3].verdict.source, 'model');
  });

  it('says on the step itself where plato stepped in or something went wrong', async () => {
    const view = await record(['MOCK_NOTAGS first', 'MOCK_COMPLETE MOCK_UNBACKED done?', 'MOCK_TRUNCATE more']);
    const [, noTags, held, cutOff] = view.exchanges;
    const noted = (e) => e.steps.filter((s) => s.note);
    // Missing tags: plato stepped in, on the step that asked again.
    const tags = noted(noTags).find((s) => s.type === 'tagRepair');
    assert.equal(tags.note.kind, 'changed');
    assert.match(tags.note.text, /left out its tags, so plato asked the coach again for just those/);
    assert.ok(noTags.steppedIn && !noTags.wentWrong, 'the recovered score was recorded: nothing went wrong');
    assert.ok(noTags.interventions.some((x) => x.n === tags.n && x.kind === 'changed'), 'listed where plato stepped in, pointing at its step');
    assert.match(noTags.verdict.text, /^The reply you saw is the coach’s own\. It left out its tags/);
    assert.ok(!noTags.steps.find((s) => s.type === 'applied').rules.some((r) => r.id === 'noProgressTag'));
    // A held completion: on what the check changed, and on the score.
    assert.equal(noted(held).find((s) => s.type === 'verdictApplied').note.kind, 'changed');
    assert.match(noted(held).find((s) => s.type === 'verdictApplied').note.text, /held the lesson open/);
    assert.ok(held.firstSeen && held.saw && held.firstSeen !== held.saw, 'the first draft and the displayed reply are both there');
    assert.equal(held.firstSeenLive, false);
    assert.ok(held.steps.find((s) => s.type === 'applied').rules.some((r) => r.id === 'heldAt8' && /held/.test(r.text)));
    // A cut-off reply: something went wrong, on the reply.
    const reply = noted(cutOff).find((s) => s.type === 'call' && s.part === 'reply');
    assert.equal(reply.note.kind, 'problem');
    assert.match(reply.note.text, /cut off/);
    assert.ok(cutOff.wentWrong);
    assert.equal(view.flagged, view.exchanges.filter((e) => e.steppedIn || e.wentWrong).length);
    // An ordinary turn has no notes.
    const plain = (await record(['My first answer.'])).exchanges[1];
    assert.deepEqual(noted(plain), []);
    assert.ok(!plain.steppedIn && !plain.wentWrong);
  });

  it('plato checked the answer is the checks it runs, in order, each with its answer', async () => {
    const view = await record(['MOCK_NOTAGS first', 'My second answer.']);
    const checks = (e) => e.stages.find((st) => st.id === 'checked').checks;
    const [tags, draft, language, grading] = checks(view.exchanges[1]);
    assert.deepEqual([tags.id, draft.id, language.id, grading.id], ['tags', 'draft', 'language', 'grading']);
    assert.match(language.title, /one language/);
    assert.equal(language.answer.summary, 'Yes.');
    assert.match(tags.title, /^Did the reply include its tags\?$/);
    assert.match(tags.answer.summary, /^No: the reply was missing the progress score and the notes/);
    assert.deepEqual(tags.steps.map((s) => [s.type, s.part]), [['call', 'request'], ['call', 'reply'], ['tagRepair', undefined]]);
    assert.match(draft.answer.summary, /^No: /);
    assert.match(grading.answer.summary, /^(Not needed|The coach checked off)/);
    // A turn where every check passed still lists them.
    const ok = checks(view.exchanges[2]);
    assert.match(ok[0].answer.summary, /^Yes: /);
    assert.equal(ok.length, 4);
  });

  it('an AI call is two steps: what was sent (and how big), then the reply (how big, how long, why it stopped)', async () => {
    const view = await record(['My first answer.']);
    const ex = view.exchanges[1];
    const request = ex.steps.find((s) => s.type === 'call' && s.part === 'request');
    const reply = ex.steps.find((s) => s.type === 'call' && s.part === 'reply');
    assert.equal(request.title, 'Sent to the Coach: reply');
    assert.equal(request.stage, 'prepared', 'the request is part of preparing and sending');
    assert.equal(request.sourceLabel, 'plato’s code');
    assert.match(request.summary, /^plato sent a stand-in model used for testing the Coach’s instructions \([\d,]+ characters, in \d+ parts, the same as in exchange 1\) and \d+ messages \([\d,]+ characters\)\./);
    assert.doesNotMatch(request.summary, /0 tokens/, 'a count the model didn’t report isn’t shown as 0');
    assert.match(request.summary, /a reply of up to 2,048 tokens/);
    const labels = request.details.map((d) => d.label);
    assert.ok(labels.some((l) => /^Instructions, part 1 of \d+: The agent’s instructions \(plato’s instructions\)$/.test(l)));
    assert.ok(labels.some((l) => /^Instructions, part \d+ of \d+: Program knowledge base \(A person\)$/.test(l)));
    assert.match(request.details.find((d) => /^Messages \(/.test(d.label)).text, /My first answer\./);

    assert.equal(reply.title, 'The Coach replied');
    assert.equal(reply.stage, 'answered');
    assert.equal(reply.sourceLabel, 'The AI model');
    assert.match(reply.summary, /^[\d,]+ characters, after [\d.]+ m?s\. It stopped because it had finished\.$/);
    assert.ok(reply.at >= request.at && reply.took >= 0, 'the reply is timed from the request');
    assert.match(reply.details.find((d) => d.label === 'The model’s raw reply').text, /\[PROGRESS: \d+\]/);
    assert.ok(!reply.details.some((d) => d.label === 'The model’s own reasoning'), 'no reasoning, no empty section');

    // The messages are shown inside the request, not as a step of their own.
    assert.ok(!ex.steps.some((s) => s.type === 'history'));
    // The context says what changed since the last exchange; the rest is named, not repeated.
    const context = ex.steps.find((s) => s.type === 'context');
    assert.match(context.summary, /^(Changed since the last exchange: .*\. \d+ other details the same|The same \d+ details as the last exchange)\.$/);
    const unchanged = context.details.find((d) => /^Unchanged since the last exchange/.test(d.label));
    assert.match(unchanged.text, /Your first name/);
    assert.doesNotMatch(unchanged.text, /Ada/);
    const opening = view.exchanges[0].steps.find((s) => s.type === 'context');
    assert.ok(opening.details.some((d) => d.label === 'Your first name (A person)' && d.text === 'Ada'), 'the first exchange shows every detail');
    // Every step says when it happened.
    assert.ok(ex.steps.every((s) => typeof s.at === 'number'));
  });

  it('describes each agent from the header its call recorded, and links each result to its call', async () => {
    const view = await record(['MOCK_COMPLETE MOCK_UNBACKED done?']);
    const start = view.exchanges[0];
    const first = start.steps.find((s) => s.agent === 'lesson-owner');
    assert.equal(first.part, 'request');
    assert.equal(first.agentInfo.from, 'file');
    assert.match(first.agentInfo.purpose, /^Sets up this learner’s copy of the lesson/);
    assert.ok(first.agentInfo.runs && first.agentInfo.reads.length && first.agentInfo.returns.length, 'every header field is recorded');
    assert.deepEqual(first.agentInfo.fromToday, []);
    // A result step takes its agent from the call it names.
    assert.equal(start.steps.find((s) => s.type === 'planned').agent, 'lesson-owner');
    const validation = start.steps.find((s) => s.type === 'validation');
    assert.match(validation.summary, /checked the setup for the 6 things the coach and the Assessor need\. All were there\./);
    assert.match(validation.details[0].text, /^1\. an exemplar/);
    const held = view.exchanges[1];
    assert.equal(held.steps.find((s) => s.type === 'verdict').agent, 'assessor');
    assert.ok(held.steps.some((s) => s.part === 'request' && s.agentInfo?.name === 'Assessor'));
    assert.match(held.steps.find((s) => s.type === 'claimCheck').summary, /mustn’t tell you the lesson is done/);
  });


  it('profile notes and authoring chats: titles, verdicts and sentences that fit them', async () => {
    const { addLearnerNote, removeLearnerNote } = await import('../src/lib/profileQueue.js');
    const { resetTraceSession } = await import('../src/lib/traceSession.js');
    reset(); clearCache(); resetTraceSession(); signIn();
    await savePreferences({ name: '', traceScopes: ['profile'] });
    await addLearnerNote('I use a Chromebook.');
    await (await removeLearnerNote(0)).done;
    await settle();
    const of = (scope) => describeTrace([...store.keys()].filter((k) => k.startsWith(`trace:${scope}:`)).map((dataKey) => ({ dataKey, data: store.get(dataKey) })));

    const profile = of('profile');
    assert.deepEqual(profile.exchanges.map((t) => t.title), ['You added a note: “I use a Chromebook.”', 'You removed a note: “I use a Chromebook.”']);
    assert.match(profile.exchanges[0].steps[0].summary, /^You added a note: “I use a Chromebook\.”\. It was kept with your profile, word for word\.$/);
    assert.equal(profile.exchanges[0].steps[0].source, 'person');
    assert.equal(profile.exchanges[0].verdict.source, 'model');
    assert.match(profile.exchanges[0].verdict.text, /kept your own notes/);

    for (const turn of profile.exchanges) {
      for (const s of turn.steps) assert.ok(s.summary && !/undefined|\[object Object\]|NaN/.test(s.title + s.summary), `${s.type}: "${s.summary}"`);
    }
  });

  it('tolerates an empty trace, and shows a step it has no wording for by its recorded fields', () => {
    assert.deepEqual(describeTrace([]), { exchanges: [], summary: { exchanges: 0, followups: 0, items: [] }, orphans: [], flagged: 0, partial: false });
    assert.deepEqual(describeTrace(null).exchanges, []);
    const odd = describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'turn', steps: [{ n: 1, type: 'somethingNew', ms: 0, whatHappened: 'a new thing', count: 3 }] } }]);
    const [step] = odd.exchanges[0].steps;
    assert.equal(step.title, 'Something new');
    assert.equal(step.summary, 'what happened: a new thing, count: 3.');
    assert.deepEqual(step.details.map((d) => d.label), ['What happened', 'Count']);
  });

  it('labels the author’s exemplar and distinguishes the Coach and Assessor inputs', async () => {
    const { exchanges } = await record(['MOCK_COMPLETE MOCK_UNBACKED My answer.']);
    const context = exchanges[0].steps.find(s => s.type === 'context');
    const exemplar = context.details.find(d => d.label === 'What finished work looks like (A person)');
    assert.equal(exemplar.text, LESSON.exemplar);

    const planned = exchanges[0].steps.find(s => s.type === 'planned');
    assert.match(planned.summary, /Coach gets the objective wording and descriptions of what counts as evidence/);
    assert.match(planned.summary, /Assessor gets the objective wording\./);
    assert.match(planned.means, /Both get the author’s exemplar/);
    const request = exchanges[1].steps.find(s => s.agent === 'assessor' && s.part === 'request');
    const message = request.details.find(d => d.label.startsWith('Messages (')).text;
    const input = JSON.parse(message.slice(message.indexOf('\n') + 1));
    assert.equal(input.exemplar, LESSON.exemplar);
    assert.deepEqual(input.objectives, LESSON.learningObjectives.map((objective, i) => ({ n: i + 1, objective })));
    assert.deepEqual(new Set(input.transcript.map(m => m.by)), new Set(['learner', 'coach']));

    // An Owner that changes the exemplar is recorded verbatim beside the author's original.
    const different = describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'start', steps: [
      { n: 1, type: 'planned', authorExemplar: LESSON.exemplar, fromModel: { exemplar: 'A different example.' } },
    ] } }]).exchanges[0].steps[0];
    assert.deepEqual(different.details.find(d => d.text === 'A different example.'), {
      label: 'Exemplar returned by the Lesson Owner', text: 'A different example.',
    });
  });

  it('keeps older streamed replacements separate from drafts checked before display', () => {
    for (const [fields, live] of [[{ firstStreamed: 'Draft' }, true], [{ firstReply: 'Draft', streamedLive: false }, false]]) {
      const [exchange] = describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'turn', steps: [
        { n: 1, type: 'shown', replaced: true, text: 'Final', ...fields },
      ] } }]).exchanges;
      assert.equal(exchange.firstSeen, 'Draft');
      assert.equal(exchange.firstSeenLive, live);
      assert.equal(exchange.saw, 'Final');
    }
    assert.match(STEPS.shown.means, /whether it appeared in the chat/);
  });

  it('explains save conflicts from both current and older traces', () => {
    const step = (fields) => describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'turn', steps: [
      { n: 1, type: 'save', record: 'messages', conflict: true, ...fields },
    ] } }]).exchanges[0].steps[0];
    const kept = step({ ok: false, status: 409, code: 'version_conflict' });
    assert.match(kept.summary, /kept that copy/);
    assert.doesNotMatch(kept.summary, /tries once more/);
    assert.equal(kept.note.kind, 'problem');
    for (const [resolution, wording] of [['merged', /with the changes/], ['already_saved', /already had this version/]]) {
      const result = step({ ok: true, resolution });
      assert.match(result.summary, wording);
      assert.equal(result.note, null);
    }
    assert.match(step({ ok: true }).note.text, /replaced a newer copy/);
  });

  it('shows a proposed unit note when the write was unconfirmed', () => {
    const step = (fields) => describeTrace([{ dataKey: 'trace:x:b:1', data: { at: 1, kind: 'followup', steps: [
      { n: 1, type: 'unitNoteSaved', before: 'Prior', after: 'Candidate', ...fields },
    ] } }]).orphans[0].steps[0];
    const unconfirmed = step({ saved: false });
    assert.match(unconfirmed.summary, /could not confirm that it was saved/);
    assert.deepEqual(unconfirmed.details, [{ label: 'Proposed unit note', text: 'Candidate' }]);
    assert.equal(unconfirmed.change, null);
    assert.equal(unconfirmed.note.kind, 'problem');
    assert.deepEqual(step({}).change, { before: 'Prior', after: 'Candidate' });
  });

  it('downloads as plain text: every turn, who decided, rules, before and after, exact text', async () => {
    const view = await record(['My first answer.', 'MOCK_COMPLETE MOCK_UNBACKED done?']);
    const text = traceToText(view, { title: 'plato trace: Trace lesson' });
    assert.match(text, /^plato trace: Trace lesson\n=+/);
    assert.match(text, /plato stepped in: |Went wrong: /);
    assert.match(text, /\n\s+! /, 'notes are on their steps');
    assert.match(text, /You sent:\n/);
    assert.match(text, /\d\) plato checked the answer/);
    assert.match(text, /1\. Lesson start · \d{4}-/);
    assert.match(text, /\[plato’s code\]/);
    assert.match(text, /Rule: .*held/i);
    assert.match(text, /Before:\n {6}/);
    assert.match(text, /The model’s raw reply:\n {6}/);
    assert.doesNotMatch(text, /undefined|\[object Object\]/);
  });

  it('plugin steps recorded at lesson start are shown', () => {
    const view = describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'start', steps: [{ n: 1, type: 'plugins', ms: 0, status: 200, enrichments: [], pluginTraces: { 'wordpress-info': [
      { type: 'ai', purpose: 'plan the searches', model: 'm', system: 'You plan.', messages: [{ role: 'user', content: 'lesson' }], reply: '{"q":[]}', usage: { input_tokens: 3, output_tokens: 4 } },
      { type: 'fetch', purpose: 'search the handbook', url: 'https://developer.wordpress.org/?s=x', status: 200 },
      { type: 'note', text: 'Nothing relevant was found.' },
    ] } }] } }]);
    const detail = view.exchanges[0].steps[0].details.find((d) => /wordpress-info: every step/.test(d.label));
    assert.match(detail.text, /1\. Asked the AI model \(m\): plan the searches/);
    assert.match(detail.text, /2\. Requested https:\/\/developer\.wordpress\.org\/\?s=x: search the handbook \(answered 200\)/);
    assert.match(detail.text, /3\. Nothing relevant was found\./);
  });
});

describe('technologyFor', () => {
  const call = (provider) => [{ dataKey: 'trace:x:t:1', data: { steps: [{ type: 'call', server: { provider } }] } }];
  it('lists every service, says which this classroom uses, and names the model and region a call reported', () => {
    const tech = technologyFor(call({ provider: 'bedrock', model: 'qwen.qwen3-vl-235b-a22b', region: 'us-east-2' }), { plugins: ['slack'] });
    const by = Object.fromEntries(tech.map((t) => [t.id, t]));
    assert.equal(by.bedrock.inUse, true);
    assert.equal(by.bedrock.detail, 'Region: us-east-2.');
    assert.match(by.model.detail, /qwen\.qwen3-vl-235b-a22b/);
    assert.equal(by.slack.inUse, true);
    assert.equal(by.sso.inUse, false);
    assert.equal(by.wordpress.inUse, false);
    assert.ok(tech.every((t) => t.name && t.role && t.sent));
  });
  it('says so when the model is a stand-in, and copes with no trace', () => {
    assert.match(technologyFor(call({ provider: 'mock', model: 'mock' }))[1].detail, /stand-in model/);
    assert.ok(technologyFor([]).length >= 10);
    assert.equal(technologyFor(null).find((t) => t.id === 'model').detail, null);
  });
});

describe('token counts from the real model', () => {
  it('are shown on the request and the reply when the model reports them', () => {
    const call = { n: 1, type: 'call', ms: 0, agent: 'coach', purpose: 'reply', model: 'm', maxTokens: 2048, stream: true, system: [{ kind: 'prompt', chars: 5, text: 'Hello' }], messages: { base: 0, extra: [{ role: 'user', content: 'Hi' }] }, attempts: [], usage: { input_tokens: 8073, output_tokens: 181 }, stopReason: 'end_turn', reply: 'Hello there', took: 3300, server: { provider: { provider: 'bedrock', model: 'qwen.qwen3-vl-235b-a22b', region: 'us-east-2' } } };
    const view = describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'turn', steps: [call] } }]);
    const [request, reply] = view.exchanges[0].steps;
    assert.match(request.summary, /^plato sent qwen\.qwen3-vl-235b-a22b on Amazon Bedrock \(us-east-2\) the Coach’s instructions \(5 characters, in 1 part\) and 1 message \(2 characters\)\. The model counted it as 8,073 tokens\./);
    assert.equal(reply.summary, '11 characters (181 tokens), after 3.3 s. It stopped because it had finished.');
    assert.equal(reply.at, 3300);
    assert.equal(reply.took, 3300);
  });
});

describe('the Trace describes agents from what was sent', () => {
  const call = (promptText) => ({ n: 1, type: 'call', ms: 0, agent: 'coach', purpose: 'reply', model: 'm', maxTokens: 10, system: [{ kind: 'prompt', chars: promptText.length, text: promptText }], messages: { base: 0, extra: [{ role: 'user', content: 'Hi' }] }, attempts: [], reply: 'ok', took: 1 });
  it('names a call’s agent from the header of the instructions it sent (a trace from before the header was stripped)', () => {
    const sent = '<!--\n  AGENT: Tutor\n  PURPOSE: Helps the learner, as it was told that day.\n-->\nYou are the Tutor.';
    const [request, reply] = describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'turn', steps: [call(sent)] } }]).exchanges[0].steps;
    assert.equal(request.title, 'Sent to the Tutor: reply');
    assert.equal(reply.title, 'The Tutor replied');
    assert.equal(request.agentInfo.purpose, 'Helps the learner, as it was told that day.');
    assert.equal(request.agentInfo.from, 'sent');
    // What the header didn't say comes from today's description, and the card says which.
    assert.deepEqual(request.agentInfo.fromToday, ['runs', 'reads', 'returns']);
  });
  it('names a call’s agent from the whole header recorded beside it, which wasn’t sent', () => {
    const c = call('You are the Tutor.'); c.about = { name: 'Tutor', purpose: 'Helps the learner.', runs: 'Every message.', reads: ['the lesson'], returns: ['a reply'] };
    const [request] = describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'turn', steps: [c] } }]).exchanges[0].steps;
    assert.equal(request.title, 'Sent to the Tutor: reply');
    const { purpose, runs, reads, returns, from, fromToday } = request.agentInfo;
    assert.deepEqual({ purpose, runs, reads, returns, from, fromToday }, { purpose: 'Helps the learner.', runs: 'Every message.', reads: ['the lesson'], returns: ['a reply'], from: 'file', fromToday: [] });
  });
  it('falls back to the agent’s current prompt when the instructions weren’t stored, and says so', () => {
    const c = call('x'); c.system = [{ kind: 'prompt', chars: 900, hash: 'gone' }];
    const [request] = describeTrace([{ dataKey: 'trace:x:t:1', data: { at: 1, kind: 'turn', steps: [c] } }]).exchanges[0].steps;
    assert.equal(request.title, 'Sent to the Coach: reply');
    assert.equal(request.agentInfo.from, null);
  });
  it('says who wrote each message, and that repeated instructions are the same as before', async () => {
    const view = await record(['My first answer.', 'My second answer.']);
    const ex = view.exchanges[1];
    const request = ex.steps.find((s) => s.part === 'request');
    // Exchange 1 (the lesson start) sent the coach these instructions first.
    assert.doesNotMatch(view.exchanges[0].steps.find((s) => s.part === 'request' && s.agent === 'coach').summary, /the same as/);
    assert.match(view.exchanges[2].steps.find((s) => s.part === 'request').summary, /in \d+ parts, the same as in exchange 1\)/);
    const msgs = request.details.find((d) => /^Messages \(\d+\): the conversation the model replies to$/.test(d.label)).text;
    assert.match(msgs, /— 1\. plato: what it gathered about you and the lesson —/);
    assert.match(msgs, /— 2\. plato, written as if the model had said it —\nReady\./);
    assert.match(msgs, /you: this message —\nMy first answer\./);
    assert.ok(request.details.some((d) => /^Instructions, part 1 of \d+: The agent’s instructions/.test(d.label)));
    assert.ok(request.details.some((d) => d.label === 'Settings: limits on the reply, not what it says'));
  });
});
