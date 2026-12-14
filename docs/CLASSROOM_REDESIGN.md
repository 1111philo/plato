# Classroom redesign: courses, badges, and an open catalog

**Status:** Draft brief and requirements, revision 2 (2026-12-14), after a role-play review (§15)
**Owner:** to be assigned
**Resolves or reshapes:** #295 (badges and certificates), #442 (prerequisites), #412 (public website, its classroom-facing half), #646 (document-linked lessons, its classroom surface), #682 (rename a lesson), and the open follow-ups left by #395, #406, #438, #255, #265/#266, #233, #363 and #433.

---

## 1. The brief (one page)

### The problem

The classroom today is one page: `/lessons`, a grid of lesson cards grouped by Course → Unit, with "N of M lessons" bars (#395). It works for an invited cohort that already knows what to do. It doesn't work for:

- **A cohort learner working toward a credential**, such as an AI Leaders participant. They can't see which lessons count toward their badge, which are optional, what's left, or what they've earned. Badges are still made by hand outside **plato** (#295, #433).
- **Someone exploring.** Nothing is visible before signing in. A visitor can't see what courses exist, what they'd learn, how long it takes or what a coached lesson is like, so the wait list (#363) asks people to join something they can't see.
- **The returning learner** with lessons in several courses. There's no "where was I" view, only the full grid.
- **Admins and educators.** A course has a name and units. It has no description, audience, image, access rule, requirements, prerequisites, cohorts or badge. Each new program (AI Leaders, Job Placement #305, WordPress #259) asks for these again.

### The idea

A classroom that is **open to look at, clear to work through, and honest about what counts.**

1. **Anyone can browse what an admin chooses to list.** A public catalog shows courses, units and lesson outlines without an account. Starting a lesson needs an account, because every lesson calls the AI.
2. **Nothing a learner has today goes away.** Every course stays open to every signed-in learner unless an admin restricts it, so self-directed learners keep browsing everything.
3. **Courses are the thing you commit to.** A learner **enrolls** in a course (or is enrolled by an invite). Enrolling is what turns on required-work tracking, badge progress and reminders for that course. Trying a lesson never does.
4. **Requirements are explicit.** Once an admin sets them, every lesson in a course reads as **Required**, **Optional**, or **Pick N of M**, and an enrolled learner always sees "what's left for this badge".
5. **Badges are earned from completions and, where it matters, from a person's review.** The learner always sees where they stand, including "needs changes" and how to resubmit.
6. **Motivation without manipulation.** Progress, milestones and celebration: yes. Leaderboards, loss-framed streaks and points: no (§5).

### Who it's for

| Person | What they come for | What success looks like |
|---|---|---|
| **Explorer** (no account) | "What could I learn here, what's it like, and is it for me?" | Finds a course by search or browsing, understands what a coached lesson is, joins it or its wait list in under 3 minutes, and knows what happens next |
| **Cohort learner** (e.g. AI Leaders) | "What do I have to do for my badge, and does this count?" | Always knows the next required lesson, the count left, and the status of their badge, including after a decline |
| **Self-directed learner** | "Let me browse and pick up what interests me" | Sees every lesson they could before; nothing nags them about courses they only tried |
| **Returning learner** | "Where was I?" | One click from sign-in back into the lesson they left |
| **Program manager / educator** | "Set up this term's cohort, see who's on track, review work, report to a funder" | Runs a term without asking an admin for anything except publishing a new badge or revoking one |

### Out of scope for this redesign

- Changing what completes a lesson. `applyCoachResponseToKB` stays the single owner of completion; nothing here completes, un-completes or gates a lesson's grading.
- Moving prompt assembly to the server (see §6.8 for what that means for what learners can see).
- Payments, pricing, or seat limits.
- Social features (comments, peer review, profiles visible to other learners).
- The outreach marketing site itself (#412's landing page and inquiry form). This brief covers the public **catalog** that site links into.

---

## 2. Design guidelines

These rules apply to every screen in the redesign. They're written to survive changes to the content, the hierarchy and the gamification features added later.

### G1. Derive, don't store, what can be worked out

Progress, "what's left", availability (locked/unlocked) and badge eligibility are **computed from completions** every time, by one shared function on each side (server for decisions, client for display, kept in step by a test, like `permissions.js`). Only facts that can't be derived are stored: an enrollment, an award and its decisions, a rule version. When an admin changes a course, every learner's view corrects itself; no migration rewrites learner work.

### G2. Requirements belong to the course or the badge, never to the lesson

"Required" is never a field on a lesson. It's a rule on a course (or badge) that names the lesson. A lesson sits in **one** course's outline (storage: one unit, `lesson.course`), but any other course or badge may **require** it, and it then shows there under "Also counts toward". Lessons stay reusable without changing storage.

### G3. One vocabulary, everywhere

| Term | Means | Not |
|---|---|---|
| **Course** | What you enroll in and earn a badge for. Storage: `_system:program:<id>` | "Program" in any UI |
| **Unit** | A group of lessons inside a course. Storage: `_system:course:<id>` | "Module", "section" |
| **Lesson** | One coached conversation, ~20 minutes | "Activity", "task" |
| **Cohort** | A group of learners taking a course together, e.g. "Spring 2027" | "Section", "class" |
| **Required** | Must be completed for this course's badge | "Mandatory" |
| **Optional** | Counts toward nothing; there for interest or practice | "Bonus", "extra credit" |
| **Pick N of M** | A group of lessons where any N count | "Elective" (fine in help text) |
| **Badge** | A credential with a stated rule, awarded to a learner | "Certificate" (one *format* of a badge, §6.5) |
| **Locked** | Can't be started yet; says exactly why and what unlocks it | "Unavailable" with no reason |
| **Enrolled** | You've committed to this course: it tracks required work and badges for you | "Registered", "subscribed" |
| **Tried** | You've started a lesson in a course you haven't enrolled in | — |
| **Needs changes** | A reviewer declined a badge with a note; you can resubmit | "Rejected", "failed" |

Labels are always words, never color or icon alone (WCAG 1.4.1).

### G4. Show the next step, not the whole map

Every learner-facing screen answers "what do I do now?" first, with a single primary action. When the most recent lesson isn't the next required one, the screen says both ("Continue *X* (optional) · Your next required lesson is *Y*"). The full map is one click away.

### G5. Optional means optional, and enrolling is a choice

- Optional lessons never reduce a percentage, never appear in "N left", and never show a warning state. Progress for a course with requirements counts **required** work only, and says so: "3 of 5 required lessons", with a quiet "+2 optional".
- A course with **no requirements set** shows no Required/Optional labels at all, only "N of M lessons", as today.
- Required-work counts, badge progress and reminders appear only for courses the learner **enrolled** in. Courses they only tried show plain progress and nothing more.
- A learner can turn off **Show badge progress** (Settings → Preferences) and it's honored everywhere, emails included.

### G6. Honest celebration

Celebrate real events only: a lesson completed, a unit's required work finished, a badge earned. Each fires once (the existing one-shot `achieved` pattern), respects `prefers-reduced-motion`, never moves focus and is never modal. The text is announced through a `role="status"` region **and** stays on the page (in the completion panel or badge panel) until dismissed, so a zoomed-in or screen-reader user can't miss it.

### G7. Locked is a guide, explained

A locked lesson or course always shows what's needed (links to those lessons) and the learner's progress toward it, never hides, and its state and reason are part of its accessible name or description. The server applies it when serving a lesson to start (§6.6), but it's a learning path, **not a security boundary**: completions are client-written today, so a determined learner can get around it. Anything that must be assured uses an approval badge.

### G8. Public for reading, account for doing, and honest about what's visible

- **Anonymous visitors** see only what's safe to publish: names, summaries, audience, outcomes, objectives, estimated time, unit structure, badge criteria, an optional sample exchange. They never receive lesson markdown, the exemplar in full, or the `## Coach Directive`.
- **Anyone who can start a lesson** already receives its full text, Coach Directive included, because the browser assembles the coach's prompt (`client/js/orchestrator.js`). So **nothing in a lesson is secret from its learners**: a rubric put in the Coach Directive (#233) is visible to them. Authors are told this in the lesson editor.

### G9. Built for change

- **Every requirement rule is data** with a `type` (§6.3), so new kinds (a time window, a survey #423, a document check #646) are new types, not new screens.
- **Rules are versioned.** An enrollment records the rule version it started under; an admin decides whether a change applies to everyone in progress or only new enrollments (§6.3).
- **Badge formats are pluggable**: one definition, any number of issued formats (in-app, certificate, Open Badges 3.0 JSON).
- **Plugin slots** on the course page, the badge page and My learning (§7.7).
- **Catalog size is unknown.** Search works in the browser up to ~500 lessons and has a defined server path beyond that (§4.6).
- **Membership can widen later.** If a lesson ever needs to sit in two outlines, that's a storage change to `hierarchy.js` alone; rules already reference lessons by id.

### G10. Accessibility and reflow are acceptance criteria, not polish

Every new page and dialog joins `e2e/tests/a11y.spec.js`, reflows at 320 px, works at 400% zoom, and is fully keyboard-operable. Specifically:
- Progress bars expose `aria-valuetext` matching the visible words ("3 of 5 required lessons").
- No information is available only on hover (tablets and screen readers can't reach it).
- Course card images are decorative (`alt=""`) when the name is beside them; `imageAlt` is used on the course page; generated default images are always decorative.
- Search and filters never move focus, announce the result count once, and use headings and plain lists of links, not custom arrow-key widgets (CR-SRCH-4).

### G11. Brand and theming

Classroom pages (public catalog included) use classroom branding (`BrandingProvider` / `usePublicBranding`); admin pages never do. The product name follows the **plato** rule. Badge artwork is the admin's; **plato** supplies an accessible default.

---

## 3. Experience map

### 3.1 Routes

| Route | Who | What |
|---|---|---|
| `/` | everyone | **Signed out, with listed courses:** catalog home. **Signed out, nothing listed:** the sign-in page, as today. **Signed in:** redirects to `/learn` |
| `/courses` | everyone | Catalog. Signed out: listed courses only. Signed in: every course the learner can access (§6.1) |
| `/courses/:courseId` | everyone the course is visible to | Course page: overview, outline, requirements, badge, primary action |
| `/lessons/:lessonId/preview` | everyone the lesson is visible to | Lesson preview; works for single and custom lessons too. `?course=` sets the course context |
| `/learn` | signed in | **My learning** (replaces `/lessons` as home) |
| `/lessons/:lessonId` | signed in | The lesson conversation (unchanged URL; deep links keep working). `?course=` sets the course context |
| `/badges` | signed in | My badges |
| `/badges/:awardId` | public link, when the learner turned sharing on | Verification page (QR destination, #295) |
| `/lessons` | signed in | Redirects to `/learn`, which shows a one-time, dismissible "Lessons moved here" notice |

A lesson or course the user can't see answers with "This isn't available to you", a link to `/learn` (or `/courses` signed out), and, for invite-only courses, "Ask to be invited" (§4.2).

### 3.2 Explorer journey

1. Lands on `/` or `/courses` from the outreach site (#412), a shared link, or search.
2. Reads **How it works**: a lesson is a ~20-minute conversation with an AI coach, it's free, who runs this classroom, what happens to what you type (links to `/how-assessment-works` and `/privacy`), and a short sample conversation.
3. Searches ("prompting", "nonprofits") or filters. No results → a clear message, clear-filters, and "Tell us what you'd like to learn" (a general wait-list entry, §6.4).
4. Opens a course page: who it's for, what you'll be able to do, units and lessons, time, the badge and its rule, and the action.
5. Takes the action the course allows (§6.1 join mode, and whether this classroom lets people sign up):
   - **Sign-up allowed and course open:** "Sign up and enroll" → account → lands in the course.
   - **Otherwise:** "Join the wait list". The button never says "Sign up" or "Enroll" when it can't create an account.
6. After joining the wait list, the confirmation screen and email say what happens next (the admin's note, with expected timing), how the email is used, and how to remove themselves.
7. Bringing a team: the wait-list form has "I'm asking for a group" and a group size; the catalog home can show the classroom's "Bring your organization" link (Customizer).

### 3.3 Cohort learner journey (AI Leaders)

1. Invited by email; the invite carries the course and cohort, so signup enrolls them in **AI Leaders · Spring 2027**.
2. **My learning** shows: "Next: *AI Leadership 4* · Required · ~20 min", "6 of 10 required lessons · +1 optional", "Badge: AI Leader · 4 required lessons left".
3. The course page labels every lesson Required / Optional / Pick 1 of 3, with state, and a badge panel: the rule in plain words, a checklist, and **What your reviewer sees** (read-only view of their work, §6.5).
4. Completes the last required lesson → celebration → the badge panel reads **Earned** (automatic badge) or **Submitted for review · Submitted 3 May · Reviews usually take about a week** (approval badge).
5. If the reviewer asks for changes: **Needs changes** with the reviewer's note, on `/badges` and the badge panel. The learner revisits the named lesson (feedback mode, already supported after completion) and presses **Resubmit**, with an optional note.
6. Approved → badge on `/badges`. To share, the learner turns on **Share this badge**, confirms the name shown ("Destiny Alvarez"), and gets a link, a QR certificate and copy-ready LinkedIn fields.

### 3.4 Returning and self-directed learner

My learning leads with **Pick up where you left off** (any lesson, custom ones included), labelled with its requirement if it has one. Then **My courses** (enrolled), **Courses you've tried** (plain "N of M lessons", no badge counts, an **Enroll** option where allowed), **My own lessons**, and **Explore courses**. Search and a Status filter (Not started / In progress / Completed) cover every lesson the learner can see, as today's `/lessons` filter does.

---

## 4. Screen requirements

Requirement IDs are stable so issues and PRs can reference them (`Implements CR-ML-2`).

### 4.1 Catalog (`/courses`, and `/` signed out) — CR-CAT

| ID | Requirement |
|---|---|
| CR-CAT-1 | Signed out: courses with catalog **Listed**, in `programOrder`. Signed in: every course the learner can access (§6.1), same order, Getting Started first. |
| CR-CAT-2 | Course card: image (decorative), name, summary, audience, lesson count, estimated time range, badge name if any, and the action it allows **for this visitor** ("Open to join", "Wait list", "By invitation", "Open to all learners"). Signed in: the learner's state ("Enrolled · 40%", "Tried · 2 of 8", "Completed", "Badge earned"). |
| CR-CAT-3 | Search (§4.6) and filters: Topic (admin tags), Time (under 1 h / 1–3 h / 3 h+), Has a badge, How to join; signed in, My status (Not enrolled / Enrolled / Tried / Completed). |
| CR-CAT-4 | Filters are labelled form controls; at 320 px they collapse behind a **Filters** button with `aria-expanded`, and the result count stays visible. Filter and search state lives in the URL query so a view can be shared. |
| CR-CAT-5 | Lessons outside any course that the visitor can see appear under **Single lessons**, searchable like courses. |
| CR-CAT-6 | Up to 3 **Featured** courses show above the list on signed-out `/`, with the classroom's welcome text. |
| CR-CAT-7 | No account data is fetched or shown for anonymous visitors; the page works with no token at all. |
| CR-CAT-8 | Signed-out `/` shows **How it works**: a lesson is a conversation with an AI coach, about 20 minutes, free, who runs this classroom (from settings), links to `/how-assessment-works` and `/privacy`, and one sample exchange (admin-written text, from a course's CR-LP-6 sample or a classroom default). |
| CR-CAT-9 | With no Listed courses, signed-out `/` is the sign-in page, exactly as today. |

### 4.2 Course page (`/courses/:courseId`) — CR-CRS

| ID | Requirement |
|---|---|
| CR-CRS-1 | Header: name, image (with `imageAlt`), summary, **Who it's for** (audience), **primary action**, estimated time, counts ("8 required · 3 optional", or "11 lessons" with no requirements set). |
| CR-CRS-2 | **What you'll be able to do**: course outcomes, falling back to unit names when empty. |
| CR-CRS-3 | Outline: units in order, each lesson with name, requirement label (only when requirements are set), estimated time, state, and for locked lessons the reason in its accessible description. A **Pick N of M** group shows as one heading over its lessons ("Pick 1 of 3 · done"). Lessons from other courses that this course requires appear under **Also required from other courses**. |
| CR-CRS-4 | Badge panel: image, name, the rule in plain words generated from rule data, and for enrolled learners a checklist of each condition with its state, the award status (§4.5) and **What your reviewer sees** for approval badges. |
| CR-CRS-5 | **Before you start**: prerequisites (#442) with the learner's state for each. |
| CR-CRS-6 | **Leave course** / **Hide from My learning** (here and in each My learning card's menu), with confirmation. Leaving keeps all lesson work and earned badges and stops tracking and reminders; it sticks until the learner explicitly enrolls again (trying a lesson doesn't re-enroll). Courses an admin assigned can be hidden but not left, unless the admin allows it. |
| CR-CRS-7 | **Syllabus view** (#406): the same data as a printable one-page layout (CSS print styles). |
| CR-CRS-8 | Primary action by state: Enroll / Sign up and enroll / Join the wait list / Ask to be invited / Continue / Review. Invite-only with no `joinNote` shows **Ask to be invited**, which opens the wait list with this course selected. |
| CR-CRS-9 | Plugin slot `course.sidebar` (signed-in only, §7.7). |

### 4.3 Lesson preview (`/lessons/:lessonId/preview`) — CR-LP

| ID | Requirement |
|---|---|
| CR-LP-1 | Name, objectives, a short summary of finished work (admin-written, or the exemplar's first paragraph for signed-in users only, G8), estimated time, where it sits, what it counts toward in each course, prerequisites. |
| CR-LP-2 | Anonymous visitors never receive the Coach Directive, full exemplar or markdown (G8). |
| CR-LP-3 | Primary action by state: Join the wait list / Sign up to start (only when sign-up is allowed) / Start / Continue / Review / Locked (with reason). A signed-in learner can always start a lesson they can see; enrolling is never required to start. |
| CR-LP-4 | Replaces today's lesson outline dialog on the grid; the **Overview** panel inside the conversation is unchanged. |
| CR-LP-5 | A lesson that counts toward more than one course shows each, with the learner's requirement in each. |
| CR-LP-6 | Optional **sample exchange**: 2–4 admin-written turns of real text (not an image) showing what the coach is like. |
| CR-LP-7 | Works for single lessons and the learner's custom lessons (no course needed). |

### 4.4 My learning (`/learn`) — CR-ML

| ID | Requirement |
|---|---|
| CR-ML-1 | **Pick up where you left off**: the most recently active in-progress lesson (custom ones included), its course, its requirement label, one **Continue** button. If it's optional and the learner has a next required lesson, add "Your next required lesson is *Y*". Hidden when there's none. |
| CR-ML-2 | **My courses** (enrolled), ordered by last activity. Card: next available required lesson with **Start/Continue**, "N of M required lessons" and "+K optional" (or "N of M lessons" with no requirements set), badge status (Not started / N left / Submitted / Needs changes / Earned), and a menu with Leave / Hide. Completions from before enrolling or before this release count. |
| CR-ML-3 | **Up next**: with 2+ enrolled courses, the next required lesson of each (max 5). |
| CR-ML-4 | **Courses you've tried**: courses with a started lesson but no enrollment, with plain progress, **Enroll** (where the course allows it) and Hide. No badge counts, no reminders. |
| CR-ML-5 | **My own lessons** (`custom-*`) in their own section. They never count toward badges. |
| CR-ML-6 | **Completed courses** collapsed by default. |
| CR-ML-7 | Empty state for a new learner: Getting Started (if not completed) and **Explore courses**. |
| CR-ML-8 | Search box and Status filter covering every lesson the learner can see (CR-SRCH-1). |
| CR-ML-9 | Existing notices stay here: account invite (`AccountInviteNotice`), profile completion gate, username notice; plus the one-time "Lessons moved here" notice. |
| CR-ML-10 | Before badges ship (§9), enrolled course cards say "Badges are coming. Lessons you've completed already count." |
| CR-ML-11 | Plugin slot `learn.top`. |

### 4.5 Badges (`/badges`, `/badges/:awardId`) — CR-BDG

| ID | Requirement |
|---|---|
| CR-BDG-1 | Sections: **Earned** (date), **Submitted for review** (submitted date, optional expected review time set by the admin), **Needs changes** (reviewer's note, the lessons it names, **Resubmit** with an optional note), **In progress** (badges of enrolled courses, "N left"; hidden if Show badge progress is off). |
| CR-BDG-2 | Each earned badge: view, download image, download certificate (if on), **Share this badge** (turns on the verification page after confirming the name shown), copy link, and copy-ready LinkedIn certification fields (name, issuing organization, issue date, credential ID, URL). |
| CR-BDG-3 | Verification page `/badges/:awardId`: badge, the learner's first and last name as confirmed when sharing, issuing classroom, date, the rule as it was when awarded, **how it was awarded** ("Reviewed by an educator" or "Awarded on completion of lessons"), and whether it's valid. Unguessable id. Not shared → "This badge isn't shared". **Revoked** → "This badge is no longer valid" even if the learner turned sharing off; the reason is never shown. |
| CR-BDG-4 | **Badge earned** celebration on the transition, once, following G6 (in the lesson where it happened, or on the next load if approval came later). |
| CR-BDG-5 | Settings → Profile shows earned badges (#295). |

### 4.6 Search — CR-SRCH

| ID | Requirement |
|---|---|
| CR-SRCH-1 | One search box on `/courses` and `/learn`, matching course names, summaries, audience, outcomes, tags, unit names, lesson names and objectives; on `/learn` also the learner's custom lessons. Case- and accent-insensitive; results grouped Courses, then Lessons. |
| CR-SRCH-2 | v1 searches the catalog response in the browser. |
| CR-SRCH-3 | Above ~500 lessons, or a catalog response over ~250 KB, switch to `GET /v1/catalog/search?q=` behind the same client function. |
| CR-SRCH-4 | Results update on submit or after a 500 ms pause in typing. Focus stays in the search box; the count is announced once through the polite status region. Groups are headings ("Courses (3)", "Lessons (7)") over plain lists of links. |
| CR-SRCH-5 | No results says so, offers **Clear filters**, and offers **Tell us what you'd like to learn**: the wait-list form with a free-text interest and no course selected. |

### 4.7 Lesson conversation — CR-LC

The conversation itself is unchanged. Additions:

| ID | Requirement |
|---|---|
| CR-LC-1 | The header shows the requirement label for the course context: `?course=` if present, else the course whose outline holds the lesson. A lesson that also counts elsewhere for this learner adds "Also counts toward *AI Leaders*". |
| CR-LC-2 | **Continue to Next Lesson** goes to the next incomplete, available lesson in the context course's order (today's `nextLessonAfter` order, which never crosses courses). In an enrolled course with requirements set, if that lesson is optional the action also offers "Next required: *Y*". |
| CR-LC-3 | In an enrolled course, the completion moment names what moved: "3 of 8 required lessons · 5 left for the AI Leader badge" (omitted if Show badge progress is off). |
| CR-LC-4 | Starting a lesson in a course the learner isn't enrolled in works as today and puts the course in **Courses you've tried**. For a course that's open to join and has a badge, a dismissible line (once per course) offers "Enroll to track this toward the *badge*". |
| CR-LC-5 | Document-linked lessons (#646) get their **Link document / Review document** composer here; the catalog and preview say "This lesson works on a document you share by link". |

---

## 5. Gamification: what's in and what's out

The issues ask for badges (#295, #433), visible progress (#395, #255), celebration (#266/#265), unlocks (#442), and a sense of finishing (#255: lessons "feel open ended and in some way unfinished"). This section sets the line.

### In

| Mechanic | Why it fits **plato** | Where |
|---|---|---|
| **Badges with stated rules** | A credential is what AI Leaders and partners need | §6.3, §6.5 |
| **Required-work progress** (enrolled courses) | Answers "how much is left" honestly (G5) | Course page, My learning |
| **Objective checklists** | Already shipped (#438) | Lesson panel |
| **Milestones**: lesson, unit's required work, badge | Real events only (G6) | Completion moment |
| **Unlocks** | Sequenced paths (#442) make "next" meaningful | Course page |
| **Badge progress on cards** | "2 left" is the most motivating number we have; learners can turn it off | My learning |

### Opt-in, later, off by default

| Mechanic | Condition |
|---|---|
| **Weekly rhythm** ("You learned on 3 days this week") | Positive framing only, never "you broke your streak"; learner can hide; admin switch |
| **Cohort view** ("12 of your cohort earned this badge") | Aggregate only, no names, cohorts of 10+, admin switch |

### Out

| Mechanic | Why not |
|---|---|
| **Leaderboards / ranking** | Learners start from different places; ranking punishes the people **plato** most wants to keep, and exposes others' activity |
| **Points / XP** | A second score beside the coach's 0–10 confuses what completion means |
| **Loss-framed streaks** | Shame for a missed day drives drop-out; microlearning must fit irregular schedules |
| **Rewarding exchange count or time spent** | Conflicts with "never auto-complete on exchange count" and rewards padding |
| **Progress nagging for courses not enrolled in** | Trying a lesson isn't a commitment (G5) |

---

## 6. Data and system requirements

### 6.1 Course record additions (`_system:program:<id>`)

All new fields are optional, so Beta-RC-232 and the current release ignore them (rollback-compatible).

```js
{
  name, description, unitIds,          // existing
  summary: string,                     // ≤ 200 chars
  audience: string,                    // "Who it's for", ≤ 300 chars
  outcomes: string[],
  imageId: string | null,              // image stored outside _system (§6.7)
  imageAlt: string,                    // required when imageId is set
  tags: string[],                      // from a classroom-wide list in settings
  sample: [{ role: 'coach'|'learner', text }],  // 2–4 turns (CR-LP-6)

  // Two independent axes (never one combined field):
  catalog: 'off' | 'listed' | 'unlisted',   // anonymous visibility. Default 'off'
  access: 'everyone' | 'enrolled',          // who signed in can see and start it. Default 'everyone'
  join: 'open' | 'waitlist' | 'invite',     // how to become enrolled. Default 'open'
  joinNote: string,
  waitlistNote: string,                     // what happens after joining the wait list, with timing
  reviewTime: string,                       // e.g. "about a week", shown on submitted awards
  allowLeave: boolean,                      // default true; applies to admin-assigned enrollments
  featured: boolean,

  requirements: { version: number, rules: Requirement[] },  // §6.3; absent = no requirements set
  prerequisites: Prerequisite[],            // §6.6
  badgeIds: string[],                       // first is primary
}
```

**Defaults are today's behaviour.** Absent fields mean `catalog: 'off'` (nothing anonymous), `access: 'everyone'` (every signed-in learner sees it, as now), `join: 'open'` (any signed-in learner can enroll), no requirements (no labels). No migration is needed; the fields' absence is the default. **Nothing becomes public on upgrade, and nothing a learner sees today disappears.**

**Enrollment grants access.** For an `access: 'enrolled'` course, an enrolled learner can see and start every lesson in its outline and every lesson its rules require, including `private` lessons, without being added to `sharedWith`. This widens the learner-visibility check in `GET /v1/lessons*`; the KPI rule in `lesson-visibility.js` (public only) is unchanged.

**Access presets** (§7.1): "Open to all learners" (everyone/open), "Private cohort" (enrolled/invite), "Public, join by wait list" (listed + enrolled/waitlist), "Public and open" (listed + everyone/open). Raw fields sit under **Advanced**.

### 6.2 Public catalog endpoint

- `GET /v1/catalog` (no auth): listed courses, their units and these fields of their public lessons only: name, objectives, admin-written summary, estimated time, requirement labels, prerequisites, sample. Never markdown, exemplar, Coach Directive, `sharedWith`, or private/draft lessons. A test pins the allowed field list.
- `GET /v1/catalog/courses/:id` for unlisted courses by link.
- Signed in, the same routes take `?include=me` and add every course the caller can access, with enrollment, derived progress and badge state.
- **Traffic:** CloudFront is `CachingDisabled` today and the WAF rate rule covers only `/v1/auth/`. Anonymous catalog responses carry `Cache-Control: public, max-age=60`, and `docs/DEPLOY.md` adds a `/v1/catalog*` cache behaviour (keyed on query string, no auth header) and extends the WAF rule to `/v1/catalog` and `/v1/waitlist`. Origin verify already covers every route.
- **Architecture change to record:** CLAUDE.md says "Login required, all data server-side". That stays true for learner data and AI calls; the catalog (and shared badge pages) are the anonymous reads. `docs/ARCHITECTURE.md` gets a "Public catalog" section.

### 6.3 Requirements and badge rules

One rule shape, used by course requirements and badges:

```js
{ type: 'lesson', lessonId }                          // must complete
{ type: 'pickN', n, lessonIds: [...] }                // any n of these
{ type: 'unit', unitId }                              // every lesson in the unit
{ type: 'courseRequirements', courseId }              // live link to a course's current requirements
{ type: 'course', courseId }                          // that course's primary badge earned (pathways)
{ type: 'approval', capstoneLessonIds?: [...], prompt }  // a person reviews (badges only)
// Future types slot in here (G9): 'withinDates', 'survey', 'document', …
```

- **Counting.** Each `lesson` counts 1 toward "required"; a `pickN` counts **n**. In the outline a `pickN` group shows as one heading; once met, its other lessons read "Optional · group complete" and count in "+K optional". When a `pickN` is the next step, it shows as one row: "Pick 1 of 3".
- **Default.** A course with no requirements set has no labels; its badge (if any) defaults to every lesson in its outline.
- **One evaluator**, `evaluateRequirements(rules, completions)` → `{ met, total, remaining, perRule }`, in `server/src/lib/requirements.js` with a client mirror kept identical by a test.
- **Completions that count:** `lessonKB.status === 'completed'` for a lesson the learner can see (public, shared with them, or in a course they're enrolled in). Custom lessons never count. A completion keeps counting if the lesson later becomes private (enrollment still grants access). Deleting a lesson named by a rule is blocked until it's removed from the rule (§7.3).
- **Versions.** Saving requirements bumps `version`. The admin chooses: **Apply to everyone in progress** or **Only new enrollments** (each enrollment records `rulesVersion`, and the course keeps prior versions in `requirements.history`, last 10). The save dialog shows how many enrolled learners are affected and can notify them.
- **Validation on save:** every id exists, `n ≤ lessonIds.length`, no draft lessons, no cycles across `course`/`courseRequirements` rules, and **a badge can't have empty rules**.

### 6.4 Enrollment, cohorts and the wait list

**Storage: a new `enrollments` table** (DynamoDB; SQLite table in `dev-sqlite`), not sync-data, so learners can't write or bulk-delete it:

```js
// pk: userId, sk: courseId
{ userId, courseId, cohort, enrolledAt, source: 'self'|'invite'|'admin'|'waitlist',
  rulesVersion, hiddenAt?, leftAt?, assignedBy? }
// GSI byCourse: pk courseId, sk cohort#userId  (admin Learners tab, CSV, counts)
```

- Learner routes: `POST /v1/enrollments/:courseId` (checks `join: 'open'` and access), `DELETE` (leave; refused for admin-assigned unless `allowLeave`), `PATCH` (hide). `GET /v1/me/enrollments` reads only the caller's partition, so **learner requests still never scan users**.
- **Tried** courses are derived, display-only: any course whose outline holds a lesson with a `lessonKB` record and no enrollment row. They never appear in admin Learners lists, exports or reminders. `leftAt`/`hiddenAt` on a row suppresses "tried" for that course too.
- **Cohorts.** `cohort` is a free label chosen by the admin ("Spring 2027"), defaulting from the invite, else the learner's user group, else none. A course is **reused across terms**: a new term is a new cohort, optionally with a new rules version applied to new enrollments only. Last term's awards are untouched (snapshots, §6.5).
- **Invites carry enrollment.** Email invites, link invites and wait-list invites may carry `{ courseIds, cohort }`; signup or Accept creates the rows. Admins and educators can also bulk-enroll existing accounts (≤ 50 a request, by selection, group or CSV of emails).
- **Wait list carries interest.** A wait-list entry's `profile` gains `courseIds` (unknown, `off` and invite-only-hidden ids are dropped, never an error), `interest` (free text, ≤ 500 chars), `forGroup` (boolean) and `groupSize`. Joining from a course page pre-selects it. A course-interest entry requires only name and email, plus any custom fields the admin marked required. `POST /v1/waitlist` accepts the new fields (documented in `WAITLIST_API.md`; 202 for everything still holds).
- **After joining the wait list:** the confirmation screen, and the confirmation email when that automation is on, show the course's `waitlistNote` (or the classroom's default), say how the email is used, and include a **remove me** link (a signed, single-use token deleting the entry).
- **Open sign-up** is a separate classroom setting, **Allow sign-up from open courses**, off by default (D6). When off, signed-out visitors see open courses as **Wait list**.
- **Migration:** none. Existing learners have no enrollment rows, so their courses appear under **Courses you've tried** exactly as their lessons appear today; cohort courses get rows through Phase 1's bulk enroll.

### 6.5 Badges and awards

Badge definitions live in `_system:badge:<id>` (small, no image):

```js
{ name, description, imageId, imageAlt,
  rules: Requirement[],                  // non-empty; default [{ type: 'courseRequirements', courseId }]
  award: 'automatic' | 'approval',
  formats: { certificate: boolean, openBadge: boolean },
  expiresAfterDays?: number,
  status: 'draft' | 'active' | 'retired' }   // draft: made by an educator, awaiting an admin
```

Awards live in a new **`awards` table** (with enrollments, a 6th and 7th table, or one table with two item types; implementer's choice, documented in `template.yaml` and the rollback notes):

```js
// pk: awardId (unguessable), GSIs: byUser (userId, badgeId), byBadge (badgeId, status#submittedAt)
{ awardId, badgeId, userId, courseId, cohort,
  status: 'submitted' | 'needsChanges' | 'awarded' | 'revoked',
  history: [{ at, by, action: 'submitted'|'resubmitted'|'needsChanges'|'approved'|'awarded'|'revoked'|'reopened', note }],
  rulesVersion, snapshot: { badgeName, rulesText, learnerName, classroomName, awardKind },
  shared: boolean, sharedName }
```

- **Trust, stated plainly.** Lesson completions are written by the browser, and the S5 check can be satisfied by a forged conversation record (`docs/POST_LAUNCH.md`). So an **automatic** badge attests that **plato** recorded the completions, not that a person checked the work, and its verification page says "Awarded on completion of lessons". Any credential that needs assurance (AI Leaders' final badge) must use `award: 'approval'`, shown as "Reviewed by an educator". Automatic badges with stronger assurance depend on the server recording coach turns itself (POST_LAUNCH), tracked separately.
- **When evaluation runs** (server, idempotent, one shared function):
  1. A lessonKB write that **transitions** to `completed` (beside `applyActivityEffects` in `sync.js`, same transition detection). It reads the caller's enrollments and the badges that reference the lesson; no scans.
  2. Enrolling, and a learner's **Resubmit**.
  3. An admin publishing a rule change or a new badge: queues a **backfill job** for that badge's enrolled learners (by the `byCourse` GSI), run like `lesson-time-stats.js` (claim record, at most one runner), in batches.
- **Never re-created:** evaluation never creates an award for a (user, badge) that has a `revoked` or `needsChanges` award; those move only by a person's action or the learner's Resubmit.
- **Approval flow.** Rules met → `submitted` (never silent; the learner sees it at once). Reviewer: **Approve** → `awarded`; **Needs changes** with a note naming lessons → `needsChanges`. Learner: revisits the lessons (post-completion feedback mode), then **Resubmit** with an optional note → `submitted`. Reviewer can **Reopen** any decision. A pending award is judged against the rules version it was submitted under. All steps stay in `history`.
- **Revocation** (admin, with an internal reason): verification page says "no longer valid" regardless of sharing; the award is never re-created.
- **Rule changes after award:** existing awards stand (snapshot).
- **Formats:** in-app always. Certificate: printable page rendered client-side (v1) with a QR code to `/badges/:awardId`. Open Badges 3.0 JSON at `/badges/:awardId.json` in phase 7.
- **What the reviewer sees (#233, #438):** for every lesson in the rule, capstone lessons first, the lesson's Overview data (objectives met, exemplar, coach's notes, shared images and links, fetched on demand) and a link to the transcript. The learner can open the same view read-only.

### 6.6 Prerequisites (#442)

- On a course (`prerequisites` on the program) or on a lesson (`lessonPrerequisites` on the unit record, keyed by lesson id): `{ type: 'lesson' | 'course', id }`, all must be met.
- `availability(item, completions)` → `{ available, missing }`, one pure function, server and client.
- **Where it's applied:** `GET /v1/lessons/:id` returns preview fields plus `locked: { missing }` instead of the lesson body when unmet; the lessons list omits markdown-derived fields (Coach Directive, exemplar) for locked lessons. There's no check on `messages:` writes or AI calls: per G7 this is a guide, not a security boundary.
- Completed lessons stay available and keep counting if a prerequisite is added later.
- Validate on save: refs exist, no self-dependency, no cycles. Getting Started can be any course's prerequisite (#442's replacement for a first-run gate).

### 6.7 Images

Course and badge images are stored **outside the `_system` partition** (which hot paths read whole through `systemItems()`): a `media` item type keyed by `imageId`, PNG/JPEG/WebP data, ≤ 100 KB after compression (reuse `imageCompression.js`), no SVG, no remote URLs. Served by `GET /v1/media/:imageId` with long-lived cache headers (ids are content-hashed). `_system` records carry only the id.

### 6.8 What each audience can read

| Field | Anonymous (listed) | Signed in, can see lesson | Admin/educator |
|---|---|---|---|
| Course and unit names, summary, audience, outcomes, sample | ✓ | ✓ | ✓ |
| Lesson name, objectives, admin summary, time, labels | ✓ | ✓ | ✓ |
| Exemplar, full markdown, **Coach Directive** | — | ✓ (needed to run the lesson in the browser) | ✓ |
| Enrollment, progress, awards | — | own only | all (permissioned) |

The lesson editor shows authors: "Learners can read everything in this lesson, including the Coach Directive."

### 6.9 Transparency and privacy

`client/src/lib/transparency.js` gains plain-language entries for requirements, enrollment, badge evaluation (including what an automatic badge does and doesn't attest), review, and the public catalog. `docs/HOW_IT_WORKS.md` regenerates. `/privacy` states what's public (listed courses; badge pages only when the learner shares them) and how to leave the wait list.

### 6.10 View as User

`?asUserId=` extends to `GET /v1/me/enrollments`, `GET /v1/me/awards` and `GET /v1/catalog?include=me`, so View as User shows `/learn`, `/courses` and `/badges` read-only. View as User reloads to `/learn` instead of `/lessons`.

---

## 7. Admin experience: required revisions

### 7.1 Course editor (Admin → Lessons → Courses & Units → a course)

| Tab | Contents |
|---|---|
| **Details** | Name, summary, audience, outcomes, image + alt text, tags, sample exchange, featured |
| **Structure** | Units and lessons, Move up/down (existing), and a **Requirement** column (Required / Optional / in a Pick N group), plus **Also require lessons from other courses**. Saving shows the version dialog (§6.3) |
| **Access** | A preset (§6.1) with **Advanced** for the raw fields; join note, wait-list note, review time, allow leaving, prerequisites |
| **Badge** | Badges for this course. Educators **create a draft** (default rule: this course's requirements, with an "Also needs educator review" checkbox and optional capstone lessons); an admin publishes it. Shows the plain-language rule as learners read it |
| **Learners** | Enrolled learners by cohort: required progress, badge status, last active. **Enroll** (search, group, or CSV of emails; ≤ 50 a request), remove, change cohort. **Export CSV** (columns below) with cohort and date-range filters |
| **Preview** | The course page as a visitor, a signed-in learner, and an enrolled learner would see it |

**CSV columns:** first name, last name, email, user group, cohort, enrolled date, source, required lessons done / total, optional done, badge status, submitted date, decision date, decided by, last active.

Acceptance: an educator sets up a new term (cohort label, rules version for new enrollments, enroll 40 invited + 15 wait-list people, Getting Started as prerequisite, draft badge) in this editor, needing an admin only to publish the badge.

### 7.2 Badges (Admin → Badges)

- List, create, edit, retire; draft badges awaiting publish are flagged for admins. Image with required alt text.
- Rule builder over the §6.3 types; `courseRequirements` is the default and the only one on the main view, the rest under **More rule types**. Live preview of the rule text and a count of enrolled learners who meet it now.
- **Review queue** ("Needs review · 40"): filter by course, cohort and badge; sort by submitted date (oldest first by default); each item shows the checklist (all met), the learner's resubmit note, and **What the reviewer sees** (§6.5). **Approve** / **Needs changes** (note required, names lessons) with **Next** to the following item and keyboard shortcuts listed on the page. Bulk approve (≤ 50).
- **Awarded**: search, filter by course/cohort/date, **Export CSV**, Reopen, revoke (admin, with internal reason).
- Audit entries for every submit, decision, reopen, revoke, rule change and publish.

### 7.3 Lessons list (Admin → Lessons)

- **Rename** inline from the row menu (#682): a name-only `PATCH` that also updates the title line of the stored markdown in the same write.
- Columns: Course › Unit, Also counts toward, Prerequisites.
- Optional admin-written **summary** for previews (CR-LP-1).
- **Linked to a document** switch (#646).
- Delete is blocked while a rule names the lesson (lists the courses and badges); making it private warns and explains that enrolled learners keep access.
- The editor notes that learners can read the whole lesson, Coach Directive included (§6.8).

### 7.4 Users

- Per-user panel (`UserStatsPanel`) gains **Courses** (enrollment, cohort, required progress) and **Badges** (status, history; actions per permission).
- Wait List: filter by course interest, free-text interest and group requests; bulk invite carries those courses and a cohort.
- Invite dialog and link invites: choose courses and cohort to enroll on signup.
- Filters: Enrolled in course, Cohort, Badge status.

### 7.5 Admin home (dashboard)

Existing KPIs keep counting only public lessons (unchanged). New per-course cards count **from the enrollments table** (so private cohort courses count, D7): enrolled, active in 14 days, required work complete, submitted, needs changes, awarded. "Needs your attention": reviews waiting, wait-list entries per course. A funnel for listed courses (catalog views → course views → join actions) from aggregate counters only, no per-visitor tracking.

### 7.6 Permissions (`server/src/lib/permissions.js`)

| Permission | admin | educator | tester | learner |
|---|---|---|---|---|
| `content.write` (existing; now also Structure requirements and lesson rename) | ✓ | ✓ | | |
| `courses.access` (catalog, access, join, prerequisites, featured) | ✓ | ✓ | | |
| `enrollments.read` / `enrollments.write` | ✓ | ✓ | read | |
| `badges.read` | ✓ | ✓ | ✓ | |
| `badges.draft` (create/edit drafts) | ✓ | ✓ | | |
| `badges.publish` (publish, edit active rules, retire) | ✓ | | | |
| `badges.review` (approve, needs changes, reopen) | ✓ | ✓ | | |
| `badges.revoke` | ✓ | | | |
| `notifications.courseOpen` (message wait-list people interested in a course) | ✓ | ✓ | | |

`PUT /v1/admin/programs/:id` whitelists fields under `content.write`; access fields get their own route (`PUT /v1/admin/programs/:id/access`, `courses.access`). The route-mapping test covers `/v1/admin/*` only, so the new learner routes (`/v1/enrollments*`, `/v1/me/*`) and anonymous routes (`/v1/catalog*`, `/v1/badges/:awardId`, `/v1/media/:id`) each get their own auth tests. Where a permission blocks an educator (publish, revoke), the UI says "An admin needs to do this" and offers to notify one.

### 7.7 Plugins

- New slots: `catalog.courseCard` and `catalog.home` (anonymous pages: **no user context and no plugin settings** passed), `course.sidebar` and `learn.top` (signed in), and a server hook `badge.awarded` (after an award is written; e.g. post to a Slack channel, #302).
- Plugins read requirement and award state; they never write awards or enrollments (anti-goal, like completion).
- Bump `PLUGIN_API_VERSION`; update the schema enums, `index.d.ts`, `EXTENSION_REFERENCE.md` and `CAPABILITIES.md`.

### 7.8 Notifications

Templates in `notifications.js`. Badge emails go only to enrolled learners and honor **Show badge progress** for progress mentions:
- **Badge earned** and **Badge decision** (approved / needs changes): on by default once badges are on, because a person is waiting on them.
- **Badge submitted** to reviewers (daily digest): off.
- **Enrolled in a course**: off.
- **Wait-list confirmation** (#388, existing): now includes the course's `waitlistNote` and the remove-me link.
- **Course open**: admin- or educator-sent through existing messaging, with a new audience "wait-list people interested in course X".
- Inactivity reminders (#400) mention "N required lessons left for *badge*" only for enrolled courses, never left or hidden ones.

### 7.9 Customizer

Catalog home: welcome text, featured courses, topic tags, default sample exchange, default wait-list note, the **Bring your organization** link, and default badge artwork colors.

---

## 8. Getting Started course (#443)

This redesign changes learner-facing navigation, so the same PRs update `client/prompts/lessons/getting-started*.md`:
- The **Welcome to plato** lesson: add My learning, the course page, Required vs Optional, enrolling, and where badges show.
- Real control names in each `## Coach Directive` (Continue, Enroll, Leave course, Hide, Badges, Resubmit).
- Check with a real Bedrock run, as the rule requires.
- Getting Started stays open to every signed-in learner (`access: 'everyone'`), with no badge by default. It is **not** listed in the public catalog on deploy (bundled seeding must never make an install public, D5); an admin can list it. Admins can make it a prerequisite.

---

## 9. Release plan

Each phase ships alone and leaves the classroom working. Learner-facing phases update Getting Started and the a11y suite in the same PR.

| Phase | Ships | Closes / advances |
|---|---|---|
| **0. Foundations** | Rule model + evaluator (server and client); course fields (all optional); `enrollments` table and routes; images outside `_system`; lesson Rename | #682 |
| **1. Signed-in classroom** | `/learn`, signed-in `/courses` and course pages, lesson preview, search, Tried vs Enrolled, requirement labels, versioned requirements, cohorts, invites and wait-list entries carrying courses, bulk enroll, admin Structure/Access/Learners tabs, "Badges are coming" notice | #395 follow-up, #255, #406 (syllabus), #363 follow-up |
| **2. Prerequisites** | Availability function, locked states, admin prerequisites | **#442** |
| **3. Badges (automatic) + approval** | `awards` table, automatic and approval badges together, review queue, needs changes and resubmit, revoke, `/badges`, sharing and verification page, certificate, admin Badges, notifications, backfill job | **#295**, #433, #233, #438 follow-up |
| **4. Public catalog** | `/v1/catalog`, signed-out `/` and `/courses`, How it works, sample exchanges, CloudFront and WAF changes, wait-list notes and remove-me, group requests | #412 (classroom half) |
| **5. Open sign-up (decision-gated, D6)** | "Allow sign-up from open courses" with its abuse controls | — |
| **6. Extras** | Open Badges 3.0 JSON, plugin slots, cohort/rhythm opt-ins, server search | — |
| **Separate track** | Server-recorded coach turns (POST_LAUNCH) → stronger automatic badges | — |

Approval badges ship with automatic ones (Phase 3), because the AI Leaders badge needs review and a cohort shouldn't run on half a feature. Document-linked lessons (#646) are independent.

---

## 10. Decisions needed from people

| # | Decision | Recommendation |
|---|---|---|
| D1 | Automatic vs approval badges | Both, per badge. AI Leaders' final badge: approval. Unit/course badges: automatic, labelled as such |
| D2 | Badge formats | In-app, printable certificate with QR, verification page and LinkedIn fields in v1; Open Badges 3.0 in phase 6 |
| D3 | What a verification page shows | Badge, the learner's confirmed name, classroom, date, rule snapshot, how it was awarded, valid/revoked. No email, scores or transcripts |
| D4 | Sharing default | Off until the learner turns on sharing and confirms their name |
| D5 | Is anything public on upgrade? | No. Every course is `catalog: 'off'` until an admin lists it; Getting Started included |
| D6 | Can anyone create an account for an open course? | Not in v1. Revisit with per-account AI budget and email verification |
| D7 | Which completions count toward badges and course cards? | Lessons the learner can see, including private ones via enrollment. Existing KPIs stay public-only |
| D8 | Can learners leave admin-assigned courses? | Hide yes; leave only if the admin allows |
| D9 | Can educators define badges? | They draft; an admin publishes. They review; only admins revoke |
| D10 | Weekly rhythm and cohort views | Not in v1 |
| D11 | Do badges expire? | Optional per badge, default never |
| D12 | Should a lesson sit in more than one course's outline? | Not now; other courses *require* it (G2). Revisit if programs need shared units |
| D13 | Two new tables (enrollments, awards) | Accept. They keep learner-writable sync-data out of credentials and avoid scans |
| D14 | Rubrics in the Coach Directive are visible to learners | Accept and say so (§6.8), or fund server-side prompt assembly |

---

## 11. Issue resolution matrix

| Issue | How this resolves it | Requirements |
|---|---|---|
| **#295** Badges and certificates | Badge definitions with rules, automatic and approval awards, needs changes and resubmit, profile and `/badges` display, lessons show what they count toward, certificate and QR verification, never-silent review, revocation | §6.5, CR-BDG-*, CR-CRS-4, §7.2, D1–D4, D9 |
| **#433** (in #295) Badges on course completion with admin verification | Badge rule `courseRequirements` + "Also needs educator review"; reviewer sees the learner's work | §6.5, §7.1, §7.2 |
| **#442** Prerequisites | Lesson and course prerequisites, branching, applied when serving a lesson, locked states explain, cycle validation, completed work kept, Getting Started as prerequisite | §6.6, G7, CR-CRS-3/5 |
| **#412** Public website | The classroom half: a public catalog with How it works, samples, course pages, wait list with interest and group requests | §3.2, §4.1–4.3, §6.2, §6.4 |
| **#406** Syllabus and course map | Course outline, outcomes, audience, printable syllabus | CR-CRS-1/2/3/7 |
| **#395** Course progress on home page | Plain progress for tried courses; required-work progress for enrolled ones | CR-ML-2/4 |
| **#255 / #438** Objectives, "feels unfinished", work view | Completion moment names what moved; reviewer and learner see lesson work | CR-LC-3, §6.5 |
| **#265 / #266** Completion state and celebration | Celebration extended to unit and badge milestones, one-shot, persistent text | G6, CR-BDG-4 |
| **#233** Portfolio assessment | Approval badge with capstone lessons; rubric in the Coach Directive (visible to learners, D14) | §6.5, §6.8 |
| **#363** Wait list | Course interest, free-text interest, group requests, notes, remove-me, invites carry courses and cohort | §6.4, §7.4 |
| **#646** Document-linked lessons | Labelled in catalog and preview; composer in the lesson; admin switch | CR-LC-5, §7.3 |
| **#682** Rename a lesson | Inline rename in Admin → Lessons | §7.3 |
| **#400** Learner email digests | Reminders mention badge progress for enrolled courses only | §7.8 |
| **#305 / #259** New courses (Job Placement, WordPress) | No code needed: course editor, requirements, badge | §7.1 |

---

## 12. How we'll know it works

- **Cohort learners:** in a moderated test with 5 AI Leaders participants, each can say unaided how many required lessons are left, what the badge needs, and what to do after "Needs changes" (target 5/5).
- **Explorers:** a first-time visitor, including one using a screen reader, finds a topic, can say what a lesson is like, and joins a course or its wait list in under 3 minutes, knowing what happens next (target 4/5).
- **Self-directed learners:** after the upgrade, an existing learner finds every lesson they could before and reports no unwanted badge or reminder messages.
- **Completion:** share of enrolled learners who finish a course's required work rises against the pre-redesign cohort.
- **Program managers:** an educator sets up a new term (cohort, rules, enrollment, draft badge) in under 20 minutes and clears 40 reviews in one sitting.
- **No regressions:** no change in coach evals (`npm run eval`), no new serious/critical axe violations, completion tests on `applyCoachResponseToKB` unchanged.

## 13. Invariants this redesign must not break

- `applyCoachResponseToKB` is the only owner of lesson completion. Badges and requirements **read** completion; nothing writes it.
- No exchange-count cutoffs; nothing rewards exchange count or time spent.
- Admin KPIs count only public lessons.
- Learner requests never scan users; enrollment and award reads by learners are single-partition queries.
- Lesson data stays the learner's (`messages:`, `lessonKB:`, `screenshot:*`); nothing here migrates or rewrites it. Enrollments and awards live outside sync-data, so `DELETE /v1/sync` can't erase them and learners can't write them.
- Images are never inlined in `messages:` or `_system` records.
- Admin pages are never classroom-themed; classroom pages always are.
- Every schema change is optional or additive and rollback-compatible with Beta-RC-232 (which ignores the new fields and tables).
- Nothing becomes public, and nothing a learner sees today disappears, on upgrade.

## 14. Open risks

- **Forged completions** weaken automatic badges until the server records coach turns (§6.5, separate track).
- **Anonymous catalog load** depends on the CloudFront cache behaviour being configured on each install (§6.2); without it every hit reaches Lambda.
- **Rules versioning** adds admin complexity; the version dialog must stay one question ("Everyone in progress, or only new enrollments?").

---

## 15. Review log (revision 2)

The first draft was walked through by five reviewers, each playing one role. Every finding below was folded into this revision.

| Role | Main findings | Resolved in |
|---|---|---|
| **Cohort learner** (AI Leaders student, phone, needs the badge) | Ship-day counts wrong for private courses; progress shown before badges exist; two competing "Continue"s; Pick N of M undefined; no path after a decline; unclear what's reviewed; rule changes could take away credit; hidden-course links; LinkedIn and name on the verification page | §6.1 defaults, CR-ML-1/10, §6.3 counting and versions, §6.5 needs changes and resubmit, CR-BDG-1/2/3, §3.1 not-available page |
| **Explorer** (first-time visitor, screen reader, 400% zoom) | No explanation of what a lesson is; "Open" led to a wait list; no "who it's for"; no sample; nothing after joining the wait list; no-results dead end; chatty search; decorative images; transient celebrations; bringing a team | CR-CAT-8/9, §3.2, §6.1 `audience`/`sample`/`waitlistNote`, CR-SRCH-4/5, G6, G10, §6.4 group requests |
| **Program manager** (educator running a term) | No cohorts or terms; private courses invisible to enrollees; educators couldn't create badges; requirements duplicated between course and badge; no capstone; invites with courses came too late; no decline appeal; revocation could be hidden; no funder export; too many access options | §6.4 cohorts, §6.1 enrollment grants access, D9, `courseRequirements`, `approval.capstoneLessonIds`, §9 reorder, §6.5 reopen/revoke, §7.1 CSV, access presets |
| **Self-directed learner** (long-time user, tablet) | "All lessons" vanished on upgrade; implicit enrollment turned every tried course into obligations; leave didn't stick; search didn't cover everything; "Enroll to start" contradiction; nagging; Continue order changed; old bookmark | §6.1 two axes with today's defaults, Tried vs Enrolled (G5, CR-ML-4), CR-CRS-6, CR-SRCH-1, CR-LP-3, Show badge progress, CR-LC-2, §3.1 |
| **Core maintainer** (code review) | Badges on client-written completions; Coach Directive already sent to learners; upgrade defaults hid the classroom; `enrollment:` writable via sync and erased by `DELETE /v1/sync`; unspecified award index and missing sweep; prerequisite check on `messages:` unworkable; image size on `_system`; single-course membership; permission routes; View as User; Getting Started vs D5; empty rules; catalog caching and WAF | §6.5 trust, G8/§6.8, §6.1 defaults, §6.4/§6.5 new tables, evaluation triggers and backfill job, §6.6, §6.7, G2/D12, §7.6, §6.10, §8, §6.3 validation, §6.2 traffic |
