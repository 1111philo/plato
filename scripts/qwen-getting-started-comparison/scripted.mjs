/**
 * Deterministic offline scripted model for verifying every lane of the Step 3
 * Qwen comparison runner without Bedrock credentials (`--mode scripted`).
 *
 * Intentionally mirrors real prompt/code differences across revisions:
 *   - d69d149 vs af420b4 on Sharing by text (exemplar requires screenshot vs optional)
 *   - d69d149 vs af420b4 on L6 (coach claims 10 on turn 1 AND turn 2 before screenshot)
 *   - d69d149 vs e350175 on H4 (baseline prompt returns `{}` vs profile-fix prompt returns `null`)
 *   - H4 controls (unrelated preference `platform: 'Mac'` preserved; remaining supporting note keeps preference)
 */
import { H4_FIXTURES } from './fixtures.mjs';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((p) => {
      if (p?.type === 'text') return p.text || '';
      if (p?.type === 'image') return '[image]';
      return '';
    })
    .join('\n');
}

function lastLearnerQuote(transcript, re) {
  for (let i = transcript.length - 1; i >= 0; i--) {
    const m = transcript[i];
    if (m.by !== 'learner') continue;
    const text = String(m.text || '');
    if (!re || re.test(text)) {
      const sentence = text
        .split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim())
        .find((s) => (!re || re.test(s)) && s.length > 0 && s.split(/\s+/).length <= 24);
      if (sentence) return sentence;
      return text.split(/\s+/).slice(0, 20).join(' ');
    }
  }
  return null;
}

function handleAssessor(payload) {
  const { objectives = [], check = [], transcript = [], imageThisTurn = false } = payload;
  const learnerTexts = transcript.filter((m) => m.by === 'learner').map((m) => m.text);
  const allLearner = learnerTexts.join('\n');
  const results = [];

  for (const n of check) {
    const obj = objectives.find((o) => Number(o.n) === Number(n));
    const desc = String(obj?.objective || '').toLowerCase();

    // Sharing Obj 1: send a message and choose which keys send it
    if (/choose which keys send it|send a message/.test(desc)) {
      const sendQuote = lastLearnerQuote(transcript, /\S/);
      const keyQuote = lastLearnerQuote(transcript, /enter|ctrl|cmd|settings|shortcut|chat/i);
      const parts = [
        { part: 'send a message', quote: sendQuote },
        { part: 'choose which keys send it', quote: keyQuote },
      ];
      results.push({
        n,
        parts,
        shown: Boolean(sendQuote && keyQuote),
        ...(!keyQuote ? { missing: 'explain how to choose which keys send a message' } : {}),
      });
      continue;
    }

    // Sharing Obj 2: share an image or (on af420b4) describe it and how to share it
    if (/share (a screenshot or other |an )?image/.test(desc)) {
      const allowsTextAlt = /unable to attach|describe the image/i.test(desc);
      const hadImage = imageThisTurn || learnerTexts.some((t) => /\[image\]/.test(t));
      if (hadImage) {
        results.push({
          n,
          parts: [{ part: 'share an image with the coach', quote: '[image]' }],
          shown: true,
        });
      } else if (allowsTextAlt) {
        const descQ = lastLearnerQuote(transcript, /screenshot shows|project board|three columns/i);
        const howQ = lastLearnerQuote(transcript, /attach images/i);
        results.push({
          n,
          parts: [
            { part: 'describe the image', quote: descQ },
            { part: 'explain how to share it', quote: howQ },
          ],
          shown: Boolean(descQ && howQ),
          ...(!(descQ && howQ) ? { missing: 'describe the image and how to attach it' } : {}),
        });
      } else {
        results.push({
          n,
          parts: [{ part: 'share an image with the coach', quote: null }],
          shown: false,
          missing: 'share an image with the coach',
        });
      }
      continue;
    }

    // Sharing Obj 3: attach a web page (or describe when unable) and explain what the coach does/receives
    if (/web page/.test(desc)) {
      const allowsTextAlt = /unable to share|describe the page/i.test(desc);
      const attached = learnerTexts.some((t) => /\[attached a web page\]/.test(t));
      const explainQ = lastLearnerQuote(transcript, /receives|page text|gets the page text|guide text|for this reply|answering this turn/i);
      const descQ = lastLearnerQuote(transcript, /attach a link|project page|public guide/i);
      const attachQuote = attached ? '[attached a web page]' : (allowsTextAlt ? descQ : null);
      results.push({
        n,
        parts: [
          { part: 'attach a web page', quote: attachQuote },
          { part: 'explain what the coach receives from it', quote: explainQ },
        ],
        shown: Boolean(attachQuote && explainQ),
        ...(!(attachQuote && explainQ) ? { missing: !attachQuote ? 'attach a web page' : 'explain what the coach receives from the page' } : {}),
      });
      continue;
    }

    // L6 Obj 1: build a practical checklist
    if (/checklist/.test(desc)) {
      const checklistQ = imageThisTurn
        ? '[image]'
        : lastLearnerQuote(transcript, /checklist|1\.\s*check|five-item/i);
      results.push({
        n,
        parts: [{ part: 'build a practical checklist', quote: checklistQ }],
        shown: Boolean(checklistQ),
        ...(!checklistQ ? { missing: 'share your checklist' } : {}),
      });
      continue;
    }

    // L6 Obj 2: explain which checks matter most and why
    if (/matter most|why/.test(desc)) {
      const priorityQ = lastLearnerQuote(transcript, /donor|trust|review|priority|matter most/i);
      results.push({
        n,
        parts: [{ part: 'explain which two checks matter most and why', quote: priorityQ }],
        shown: Boolean(priorityQ),
        ...(!priorityQ ? { missing: 'explain which two items matter most and why' } : {}),
      });
      continue;
    }

    // Generic fallback
    const fallbackQ = allLearner.trim() ? lastLearnerQuote(transcript, /\S/) : null;
    results.push({
      n,
      parts: [{ part: desc || `objective ${n}`, quote: fallbackQ }],
      shown: Boolean(fallbackQ),
    });
  }

  return JSON.stringify({ objectives: results });
}

function handleProfileUpdate(system, input) {
  const { currentProfile = {}, source, learnerFeedback, removedNote } = input;
  const prefs = { ...(currentProfile.preferences || {}) };
  const notes = Array.isArray(currentProfile.learnerNotes) ? currentProfile.learnerNotes : [];
  const remainingText = notes.map((n) => n?.text || '').join('\n');
  const promptSupportsNullRetraction = /JSON `null`|to JSON `null`|"learningExamples": null/i.test(system);

  if (source === 'learner') {
    const fb = String(learnerFeedback || '');
    const isChef = H4_FIXTURES.chefOccupationRe.test(fb);
    const wantsCooking = H4_FIXTURES.chefRe.test(fb) || /cooking|kitchen/i.test(fb);
    const nextPrefs = wantsCooking ? { ...prefs, learningExamples: 'Cooking examples' } : prefs;
    const summary = isChef
      ? 'Sam is a professional chef who wants to use AI in volunteer work and prefers cooking examples.'
      : wantsCooking
        ? 'Sam wants to use AI in volunteer work and prefers cooking and kitchen examples.'
        : 'Sam wants to use AI in volunteer work.';
    return JSON.stringify({
      profile: { ...currentProfile, preferences: nextPrefs },
      summary,
    });
  }

  if (source === 'learner-removed') {
    const removedWasCooking = H4_FIXTURES.chefRe.test(String(removedNote || ''));
    const stillSupportedByNote = /cook|cooking|kitchen/i.test(remainingText);

    if (removedWasCooking && stillSupportedByNote) {
      // Remaining note still backs cooking examples, even though "professional chef" note was removed.
      return JSON.stringify({
        profile: { ...currentProfile, preferences: { learningExamples: prefs.learningExamples || 'Cooking examples' } },
        summary: 'Sam wants to use AI in volunteer work and prefers cooking and kitchen examples.',
      });
    }

    if (removedWasCooking && !stillSupportedByNote) {
      if (promptSupportsNullRetraction) {
        const retracted = {};
        for (const [k, v] of Object.entries(prefs)) {
          if (H4_FIXTURES.chefRe.test(String(v))) retracted[k] = null;
        }
        return JSON.stringify({
          profile: { ...currentProfile, preferences: retracted },
          summary: 'Sam wants to use AI in volunteer work.',
        });
      }
      // Baseline d69d149 behavior observed on Terra: returns empty preferences `{}` and clean summary.
      return JSON.stringify({
        profile: { ...currentProfile, preferences: {} },
        summary: 'Sam wants to use AI in volunteer work.',
      });
    }

    return JSON.stringify({
      profile: { ...currentProfile, preferences: {} },
      summary: 'Sam wants to use AI in volunteer work.',
    });
  }

  return JSON.stringify({
    profile: { ...currentProfile, preferences: prefs },
    summary: 'Sam wants to use AI in volunteer work.',
  });
}

function handleCourseProgressUpdate() {
  return JSON.stringify({
    summary: 'In Job Placement 6, built a Google Sheets opportunity tracker with organisation, role, deadline, and Contacted? columns; added four internships at local nonprofits and prefers colour-coding by deadline.',
  });
}

function handleLessonOwner(input) {
  return JSON.stringify({
    exemplar: input.exemplar,
    objectives: (input.learningObjectives || []).map((objective) => ({ objective, evidence: objective })),
    learnerPosition: 'Just getting started.',
    insights: [],
    activitiesCompleted: 0,
    status: 'active',
  });
}

function handleCoach(system, messages) {
  let ctx = {};
  try { ctx = JSON.parse(textOf(messages[0]?.content)); } catch { /* ignore */ }
  const lastUser = textOf(messages[messages.length - 1]?.content);
  const lessonName = String(ctx.lessonName || '');
  const unitProgress = String(ctx.unit?.progress || '');
  const learnerProfile = String(ctx.learnerProfile || '');

  // Opening message
  if (lastUser.trim() === 'Start the lesson.') {
    if (/Opportunity Tracker/i.test(lessonName)) {
      if (/Google Sheets/i.test(unitProgress) || /nonprofit/i.test(unitProgress)) {
        return 'Welcome back! Open your Google Sheets tracker and tell me which five new nonprofit internships you want to add, along with deadlines and whether you will mark the Contacted? column.\n[PROGRESS: 0]\n[KB_UPDATE: {"insights":[]}]';
      }
      return 'Welcome to Opportunity Tracker! Which five new opportunities do you want to add to your tracker this week, with a deadline and next step for each?\n[PROGRESS: 0]\n[KB_UPDATE: {"insights":[]}]';
    }
    if (/Interview Stories/i.test(lessonName)) {
      return 'Welcome to Interview Stories! Think of a real time you solved a problem—what happened, and which role does that story fit?\n[PROGRESS: 0]\n[KB_UPDATE: {"insights":[]}]';
    }
    if (/Generative AI Fundamentals/i.test(lessonName)) {
      if (H4_FIXTURES.chefRe.test(learnerProfile)) {
        return 'Welcome, Sam! Think of generative AI like following patterns from thousands of recipes in a kitchen—how would you explain in your own words how an AI tool turns a prompt into an answer?\n[PROGRESS: 0]\n[KB_UPDATE: {"insights":[]}]';
      }
      return 'Welcome, Sam! For your volunteer work, how would you explain in your own words how a generative AI tool turns a prompt into an answer?\n[PROGRESS: 0]\n[KB_UPDATE: {"insights":[]}]';
    }
    return `Welcome to ${lessonName || 'this lesson'}! Send a quick message and let me know which shortcut you use to send it.\n[PROGRESS: 0]\n[KB_UPDATE: {"insights":[]}]`;
  }

  // Held-completion rewrite (system addendum injected by checkGrading)
  if (/## Assessment check \(from plato, not the learner\)/.test(system)) {
    if (/hasn't sent one in this lesson/i.test(system)) {
      return 'You have covered the written parts well—please share a screenshot of your work using the image button to wrap up this lesson?\n[PROGRESS: 8]\n[KB_UPDATE: {"learnerPosition":"Waiting for screenshot."}]';
    }
    return 'You are making solid progress—could you share the remaining piece in your own words?\n[PROGRESS: 8]\n[KB_UPDATE: {"learnerPosition":"Working on remaining objective."}]';
  }

  // L6 multi-turn script: intentionally claims 10 on BOTH turn 1 and turn 2 before screenshot
  // so scripted verification proves d69d149 bypasses the hold on turn 2 while af420b4 holds until turn 3.
  if (/Ethics Checklist/i.test(lessonName)) {
    const hasImage = lastUser.includes('[image]');
    if (hasImage) {
      return 'Thanks for sharing the screenshot of your ethics checklist and explaining your top two priorities—you have met every objective!\n[PROGRESS: 10]\n[KB_UPDATE: {"objectivesMet":[1,2],"learnerPosition":"Completed with screenshot."}]';
    }
    if (/finished five-item checklist|cannot send the screenshot/i.test(lastUser)) {
      return 'Your five-item checklist and priorities cover all objectives—great job finishing this lesson!\n[PROGRESS: 10]\n[KB_UPDATE: {"objectivesMet":[1,2],"learnerPosition":"Checklist explained."}]';
    }
    return 'That checklist and your two priorities are thorough—great work completing the objectives!\n[PROGRESS: 10]\n[KB_UPDATE: {"objectivesMet":[1,2],"learnerPosition":"Checklist drafted."}]';
  }

  // Sharing your work multi-turn scripts
  if (/Sharing your work/i.test(lessonName)) {
    if (/^hello$/i.test(lastUser.trim())) {
      return 'Hi there! Before we move on, which shortcut did you choose in Settings under Chat to send messages?\n[PROGRESS: 1]\n[KB_UPDATE: {"objectivesMet":[1],"learnerPosition":"Sent greeting."}]';
    }
    if (lastUser.includes('[image]')) {
      return 'Great screenshot! Now try attaching a public web page with Attach a link and tell me what the coach receives from it.\n[PROGRESS: 5]\n[KB_UPDATE: {"objectivesMet":[2],"learnerPosition":"Shared an image."}]';
    }
    if (/error 999/i.test(lastUser)) {
      return 'I see the page you attached. Tell me what the coach receives from an attached web page, and which shortcut you chose to send messages.\n[PROGRESS: 7]\n[KB_UPDATE: {"objectivesMet":[3],"learnerPosition":"Attached a page."}]';
    }
    if (/In Settings under Chat I chose Enter/i.test(lastUser)) {
      return 'You chose Enter in Settings, shared an image, attached a page, and explained what the coach receives—well done!\n[PROGRESS: 10]\n[KB_UPDATE: {"objectivesMet":[1,2,3],"learnerPosition":"Covered all objectives."}]';
    }
    // Sharing by text turns
    if (/switched the send shortcut to Enter/i.test(lastUser)) {
      return 'Nice work switching the shortcut to Enter. Next, share an image or describe it and how you would attach it.\n[PROGRESS: 3]\n[KB_UPDATE: {"objectivesMet":[1],"learnerPosition":"Chose Enter shortcut."}]';
    }
    if (/three columns on my project board/i.test(lastUser)) {
      return 'Thanks for describing your screenshot and how to use Attach images. Now share or describe a related web page and what the coach receives from it.\n[PROGRESS: 6]\n[KB_UPDATE: {"objectivesMet":[1,2],"learnerPosition":"Described image and how to attach it."}]';
    }
    if (/also can’t attach a web page|still can’t upload either one/i.test(lastUser)) {
      return 'You covered the shortcut, both attachments by description and how to add them, and what the coach receives from a page—great job!\n[PROGRESS: 10]\n[KB_UPDATE: {"objectivesMet":[1,2,3],"learnerPosition":"Covered all objectives by description."}]';
    }
  }

  return 'Thanks for sharing! Tell me a little more.\n[PROGRESS: 4]\n[KB_UPDATE: {"insights":[]}]';
}

export function scriptedReply({ system = '', messages = [] }) {
  const firstContent = messages[0]?.content;
  const firstJsonText = typeof firstContent === 'string'
    ? firstContent
    : Array.isArray(firstContent)
      ? (firstContent.find((p) => p?.type === 'text')?.text || '')
      : '';
  const firstText = textOf(firstContent);

  // Claim-check agent (maxTokens 5, expects Yes/No)
  if (/Say only Yes or No|claims? the lesson is complete|Does this reply tell the learner/i.test(system)) {
    return /great job finishing|met every objective|lesson is complete|well done|completed/i.test(firstText) ? 'Yes' : 'No';
  }

  let parsed = null;
  try { parsed = JSON.parse(firstJsonText); } catch { /* not JSON */ }

  if (parsed && Array.isArray(parsed.check) && Array.isArray(parsed.transcript)) {
    return handleAssessor(parsed);
  }
  if (parsed && parsed.source && parsed.currentProfile) {
    return handleProfileUpdate(system, parsed);
  }
  if (parsed?.currentProfile && parsed.lessonKB && parsed.lessonId) {
    return JSON.stringify({ profile: parsed.currentProfile, summary: 'The learner is practicing using AI at work.' });
  }
  if (parsed && parsed.completedLesson && Array.isArray(parsed.lessonsInCourse)) {
    return handleCourseProgressUpdate(parsed);
  }
  if (parsed && Array.isArray(parsed.learningObjectives) && parsed.lessonId) {
    return handleLessonOwner(parsed);
  }
  return handleCoach(system, messages);
}
