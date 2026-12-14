# Classroom redesign: courses, badges, and an open catalog

**Status:** Draft brief and requirements, for review (2026-12-14)
**Owner:** to be assigned
**Resolves or reshapes:** #295 (badges and certificates), #442 (prerequisites), #412 (public website, its classroom-facing half), #646 (document-linked lessons, its classroom surface), #682 (rename a lesson), and the open follow-ups left by #395, #406, #438, #255, #265/#266, #233, #363 and #433.

---

## 1. The brief (one page)

### The problem

The classroom today is one page: `/lessons`, a grid of lesson cards grouped by Course → Unit, with "N of M lessons" bars (#395). It works for an invited cohort that already knows what to do. It doesn't work for:

- **A cohort learner working toward a credential**, such as an AI Leaders participant. They can't see which lessons count toward their badge, which are optional, what's left, or what they've earned. Badges are still made by hand outside **plato** (#295, #433).
- **Someone exploring.** Nothing is visible before signing in. A visitor can't see what courses exist, what they'd learn, or how long it takes, so the wait list (#363) asks people to join something they can't see.
- **The returning learner** with lessons in several courses. There's no "where was I" or "what's next for me" view, only the full grid.
- **Admins and educators.** A course has a name and units. It has no description, image, audience, enrollment rule, requirements, prerequisites, or badge. Each new program (AI Leaders, Job Placement #305, WordPress #259) asks for these again.

### The idea

A classroom that is **open to look at, clear to work through, and honest about what counts.**

1. **Anyone can browse.** A public catalog shows courses, units and lesson outlines without an account. Starting a lesson needs an account, because every lesson calls the AI.
2. **Courses are the thing you join.** A learner enrolls in a course (open courses), asks to join (wait-list courses), or is placed in one by an admin (invite-only courses). Enrollment is what puts a course on "My learning".
3. **Requirements are explicit.** Every lesson in a course reads as **Required**, **Optional**, or **Choose N of M**, and the learner always sees "what's left for this badge".
4. **Badges are earned from real completions.** A badge's rule is evaluated by the server from completions **plato** already trusts. Some badges are awarded at once; others wait for a person to approve the learner's work. Either way the learner sees exactly where they stand.
5. **Motivation without manipulation.** Progress, milestones and celebration: yes. Leaderboards, loss-framed streaks and points that don't mean anything: no (see §5).

### Who it's for

| Person | What they come for | What success looks like |
|---|---|---|
| **Explorer** (no account) | "What could I learn here, and is it for me?" | Finds a course by search or browsing, reads its outline, joins it or its wait list in under 2 minutes |
| **Cohort learner** (e.g. AI Leaders) | "What do I have to do for my badge, and what's optional?" | Always knows the next required lesson, the count left, and the status of their badge |
| **Self-directed learner** | "Let me pick up things that interest me" | Enrolls in, pauses and leaves courses freely; optional lessons never feel like failure |
| **Returning learner** | "Where was I?" | One click from sign-in back into the lesson they left |
| **Educator / admin** | "Set up a program, see who's on track, approve work" | Configures a course, its requirements and badge without help, and clears an approval queue |

### Out of scope for this redesign

- Changing what completes a lesson. `applyCoachResponseToKB` stays the single owner of completion; nothing here completes, un-completes or gates a lesson's grading.
- Payments, pricing, or seat limits.
- Social features (comments, peer review, profiles visible to other learners).
- The outreach marketing site itself (#412's landing page and inquiry form). This brief covers the public **catalog** that site would link into.

---

## 2. Design guidelines

These are the rules every screen in the redesign follows. They are written to survive changes to the content, the hierarchy, and the gamification features we add later.

### G1. Derive, don't store, what can be worked out

Progress, "what's left", availability (locked/unlocked) and badge eligibility are **computed from completions** every time, with one shared function on each side (server for enforcement, client for display, kept in step by a test, like `permissions.js`). Only facts that can't be derived are stored: an enrollment, an award, an approval decision. When an admin changes a course's requirements, every learner's view corrects itself; no migration rewrites learner work.

### G2. Requirements belong to the course or the badge, never to the lesson

A lesson can be required in one course and optional in another, now or later. So "Required" is never a field on a lesson. It's a rule on the course (or badge) that names the lesson. Lessons stay reusable; courses can be re-cut for a new cohort without touching lesson records.

### G3. One vocabulary, everywhere

| Term | Means | Not |
|---|---|---|
| **Course** | The thing you enroll in and earn a badge for. Storage: `_system:program:<id>` | "Program" in any UI |
| **Unit** | A group of lessons inside a course. Storage: `_system:course:<id>` | "Module", "section" |
| **Lesson** | One coached conversation, ~20 minutes | "Activity", "task" |
| **Required** | Must be completed for this course's badge | "Mandatory" |
| **Optional** | Counts toward nothing; there for interest or practice | "Bonus", "extra credit" |
| **Choose N of M** | A group of lessons where any N count | "Elective" (fine in help text) |
| **Badge** | A credential with a stated rule, awarded to a learner | "Certificate" (a certificate is one *format* of a badge, §6.5) |
| **Locked** | Can't be started yet; says exactly why and what unlocks it | "Unavailable" with no reason |
| **Enrolled** | This course is on your My learning page | "Registered", "subscribed" |

Labels are always words, never color or icon alone (WCAG 1.4.1).

### G4. Show the next step, not the whole map

Every learner-facing screen answers "what do I do now?" first: a single **Continue** or **Start** action for the next required, available lesson. The full map (course outline, all units) is one click away, never in the way.

### G5. Optional means optional

Optional lessons never reduce a percentage, never appear in "N left", and never show a warning state. A course progress bar counts **required** work only, and says so: "3 of 5 required lessons". Optional lessons completed show as a quiet "+2 optional".

### G6. Honest celebration

Celebrate real events only: a lesson completed, a unit's required work finished, a badge earned. Celebration fires once per event (the existing one-shot `achieved` pattern), respects `prefers-reduced-motion`, and is always announced as text through a `role="status"` region. Never invent progress ("You're on fire!") the learner didn't make.

### G7. Locked is a promise, not a wall

A locked lesson or course always shows (a) what's needed, as links to those lessons, and (b) the learner's progress toward it. It never hides. The server enforces it too (#442): a direct link to a locked lesson opens the same explanation, not an error.

### G8. Public by default for reading, account for doing

Anything a visitor sees is safe to see: names, descriptions, objectives, estimated time, unit structure, badge criteria. Lesson markdown that only the coach should see (the `## Coach Directive`, rubrics placed there per #233) is never sent to anonymous or unenrolled readers. Starting a conversation always requires an account.

### G9. Built for change

- **Every requirement rule is data** with a `type` field (§6.3), so new kinds (a time window, an approval, a portfolio check) are new types, not new screens.
- **Badge formats are pluggable**: a badge has one definition and any number of issued formats (in-app, image, PDF certificate, Open Badges 3.0 JSON). A new format is a new renderer.
- **Plugin slots** on the course page, the badge page and My learning, so programs like AI Leaders can add their own panels without forking the classroom (plugin API bump, §7.7).
- **Catalog size is unknown.** Search and filters work client-side up to ~500 lessons and have a defined server path beyond that (§6.2).

### G10. Accessibility and reflow are acceptance criteria, not polish

Every new page and dialog joins `e2e/tests/a11y.spec.js`, reflows at 320 px, and is fully keyboard-operable. Progress bars carry text equivalents. Badge images need alt text before they can be saved.

### G11. Brand and theming

Classroom pages (public catalog included) use classroom branding (`BrandingProvider` / `usePublicBranding`); admin pages never do. The product name follows the **plato** rule. Badge artwork is the admin's; **plato** supplies an accessible default.

---

## 3. Experience map

### 3.1 Routes

| Route | Who | What |
|---|---|---|
| `/` | everyone | **Signed out:** the catalog home (featured courses, search). **Signed in:** redirects to `/learn` |
| `/courses` | everyone | Catalog: all listed courses, search and filters |
| `/courses/:courseId` | everyone | Course page: overview, outline, requirements, badge, Enroll / Join wait list / Continue |
| `/courses/:courseId/lessons/:lessonId` | everyone | Lesson preview: objectives, exemplar summary, time, where it sits, what it counts toward. Signed-in enrolled learners get **Start** |
| `/learn` | signed in | **My learning** dashboard (replaces `/lessons` as home) |
| `/lessons/:lessonId` | signed in | The lesson conversation (unchanged URL; deep links keep working) |
| `/badges` | signed in | My badges: earned, in progress, pending approval |
| `/badges/:awardId` | public link | Verification page for an issued badge (QR destination, #295) |
| `/lessons` | signed in | Kept: redirects to `/learn`, with `?course=` mapping to `/courses/:id` |

### 3.2 Explorer journey

1. Lands on `/` or `/courses` from the outreach site (#412), a shared link, or search.
2. Searches ("prompting", "WordPress") or filters (topic, time, has a badge, open to join).
3. Opens a course page: what you'll be able to do, units and lessons, time to finish, the badge and its rule, who it's for, how to join.
4. Chooses the action the course allows:
   - **Open:** "Enroll" → sign up (or sign in) → lands in the course on My learning, Getting Started first if it's a prerequisite.
   - **Wait list:** "Join the wait list for this course" → the existing wait-list form, with the course recorded (§6.4).
   - **Invite only:** "This course is by invitation" + an optional contact line the admin writes.

### 3.3 Cohort learner journey (AI Leaders)

1. Invited, signs up, and is enrolled in the AI Leaders course by the invite (§6.4).
2. **My learning** shows the course card: "Next: AI Leadership 4 · Required · ~20 min", "6 of 10 required lessons", "Badge: AI Leader · 4 required lessons left".
3. Course page shows every unit with each lesson labelled Required / Optional / Choose 1 of 3, its state (Locked / Not started / In progress / Completed), and the badge panel: the rule in plain words and a checklist of what's done.
4. Completes the last required lesson → celebration → badge panel reads either **"Earned"** (automatic badge) or **"Submitted for review: an educator will check your work"** (approval badge). Never silently pending.
5. Badge appears on `/badges` with download/share options; an email is sent if that automation is on.

### 3.4 Returning learner

My learning leads with **"Pick up where you left off"**: the most recent in-progress lesson, one button. Below it, enrolled courses in order of last activity, then completed courses (collapsed), then "Explore more courses".

---

## 4. Screen requirements

Requirement IDs are stable so issues and PRs can reference them (`Implements CR-ML-2`).

### 4.1 Catalog (`/courses`, and `/` signed out) — CR-CAT

| ID | Requirement |
|---|---|
| CR-CAT-1 | Lists every course whose catalog visibility is **Listed** (§6.1), in `programOrder`, with Getting Started first when listed. |
| CR-CAT-2 | Each course card: image (or a generated default), name, one-line summary, lesson count, estimated total time (sum of lesson estimates, shown as a range), badge name if any, join mode ("Open", "Wait list", "By invitation"). Signed-in: the learner's state ("Enrolled · 40%", "Completed", "Badge earned"). |
| CR-CAT-3 | A search box (§4.6) and filters: Topic (admin-defined tags), Time (under 1 h / 1–3 h / 3 h+), Has a badge, Join mode, and, signed in, My status (Not enrolled / Enrolled / Completed). |
| CR-CAT-4 | Results announce through the existing polite `role="status"` pattern; filters are real form controls with labels; state persists in the URL query so a filtered view can be shared. |
| CR-CAT-5 | Lessons outside any course that are public appear in a **"Single lessons"** section, searchable like courses. |
| CR-CAT-6 | An admin can mark up to 3 courses **Featured**; signed-out `/` shows them above the full list with the classroom's welcome text. |
| CR-CAT-7 | No account data is fetched or shown for anonymous visitors; the page must work with no token at all. |

### 4.2 Course page (`/courses/:courseId`) — CR-CRS

| ID | Requirement |
|---|---|
| CR-CRS-1 | Header: name, image, summary, **primary action** (Enroll / Join wait list / Continue / Review), estimated time, lesson counts ("8 required · 3 optional"). |
| CR-CRS-2 | "What you'll be able to do": course outcomes (new admin field), falling back to the union of unit names when empty. |
| CR-CRS-3 | Outline: units in order, each with its lessons in order. Each lesson row: name, requirement label, estimated time, state, and for locked lessons the reason ("Complete *Prompting basics* first"). Rows link to the lesson preview (visitor) or the lesson (enrolled). |
| CR-CRS-4 | Badge panel: badge image and name, the rule in plain words generated from the rule data ("Complete all 8 required lessons and 1 of the 3 *Applied* lessons; an educator reviews your final project"), and for enrolled learners a checklist of each condition with its state. |
| CR-CRS-5 | "Before you start": prerequisites (#442) with the learner's state for each. |
| CR-CRS-6 | Enrolled learners can **Leave course** (confirmation dialog). Leaving removes it from My learning; it never deletes lesson work or earned badges, and re-enrolling restores progress (progress is derived, G1). Courses an admin assigned can be hidden by the learner but not left, unless the admin allows it. |
| CR-CRS-7 | A **syllabus view** (#406): the same data as a printable one-page layout (CSS print styles; no server PDF in v1). |
| CR-CRS-8 | Plugin slot `course.sidebar` (§7.7). |

### 4.3 Lesson preview (`/courses/:courseId/lessons/:lessonId`) — CR-LP

| ID | Requirement |
|---|---|
| CR-LP-1 | Name, objectives, a short summary of finished work (the exemplar's first paragraph, or an admin-written summary), estimated time, what it counts toward ("Required for the AI Leader badge"), prerequisites. |
| CR-LP-2 | Never includes the Coach Directive or the full lesson markdown for users who aren't enrolled (G8). |
| CR-LP-3 | Primary action by state: Sign up to start / Enroll to start / Start / Continue / Review / Locked (with reason). |
| CR-LP-4 | Replaces today's lesson outline dialog on the grid; the existing **Overview** panel inside the conversation is unchanged. |
| CR-LP-5 | If the lesson is in several courses, it shows each course and the learner's requirement in each. |

### 4.4 My learning (`/learn`) — CR-ML

| ID | Requirement |
|---|---|
| CR-ML-1 | **Pick up where you left off**: the most recently active in-progress lesson, with its course and one **Continue** button. Hidden when there's none. |
| CR-ML-2 | **My courses**: one card per enrolled course, ordered by last activity. Card: next required available lesson with **Start/Continue**, "N of M required lessons", optional completed count, badge status (Not started / N left / Pending review / Earned). |
| CR-ML-3 | **Up next across courses**: when a learner has several courses, a short list (max 5) of next required lessons, one per course. |
| CR-ML-4 | **Completed courses** collapsed by default. |
| CR-ML-5 | **My own lessons** (`custom-*`) in their own section, as today. They never count toward badges. |
| CR-ML-6 | Empty state for a new learner: Getting Started (if not completed) and "Explore courses". |
| CR-ML-7 | Existing notices stay here: account invite (`AccountInviteNotice`), profile completion gate, username notice. |
| CR-ML-8 | Plugin slot `learn.top`. |

### 4.5 Badges (`/badges`, `/badges/:awardId`) — CR-BDG

| ID | Requirement |
|---|---|
| CR-BDG-1 | Three sections: **Earned** (with date), **In progress** (badges of enrolled courses, with "N left"), **Pending review** (submitted, waiting for a person). |
| CR-BDG-2 | Each earned badge: view, download image, download certificate (if the format is on), copy verification link, and (v2) "Add to LinkedIn" via its certification URL. |
| CR-BDG-3 | The verification page `/badges/:awardId` is public, shows the badge, the learner's display name as on the award, the issuing classroom, the date, the rule as it was when awarded, and whether it's still valid (revoked awards say so). The id is unguessable. The learner can make an award private, which makes the page say "This badge is private". |
| CR-BDG-4 | A **Badge earned** celebration on the transition, once, in the lesson where it happened (or on next load if approval came later), with a text announcement. |
| CR-BDG-5 | Learner Profile / Settings shows earned badges (the #295 acceptance criterion). |

### 4.6 Search — CR-SRCH

| ID | Requirement |
|---|---|
| CR-SRCH-1 | One search box on `/courses` and `/learn`, matching course names, summaries, outcomes, tags, unit names, lesson names and objectives. Case- and accent-insensitive; results grouped Courses, then Lessons. |
| CR-SRCH-2 | v1 searches the catalog response in the browser (it already holds those fields; the lessons list sends parsed fields, not markdown). |
| CR-SRCH-3 | Above ~500 lessons, or when the catalog response exceeds ~250 KB, switch to `GET /v1/catalog/search?q=` served from the 30 s `_system` cache. The client calls one function so the switch is invisible. |
| CR-SRCH-4 | Results in a list with an accessible count, keyboard-navigable; no type-ahead that moves focus. |

### 4.7 Lesson conversation — CR-LC

The conversation itself is unchanged. Additions:

| ID | Requirement |
|---|---|
| CR-LC-1 | The lesson header shows the requirement label for the course the learner came from ("Required · AI Leaders"). |
| CR-LC-2 | On completion, the "Continue to Next Lesson" action goes to the **next required available lesson** in that course, then optional ones; it still never crosses courses. |
| CR-LC-3 | The completion moment names what it moved: "3 of 8 required lessons · 5 left for the AI Leader badge". |
| CR-LC-4 | A lesson opened by a learner who isn't enrolled in any of its courses starts normally if the lesson is public (no regression), and offers "Enroll in *Course* to track this toward a badge". Completions count once enrolled, because progress is derived (G1). |
| CR-LC-5 | Document-linked lessons (#646) get their **Link document / Review document** composer here; the catalog and lesson preview say "This lesson works on a document you share by link". |

---

## 5. Gamification: what's in and what's out

The repo's issues ask for badges (#295, #433), visible progress (#395, #255), celebration (#266/#265), unlocks (#442), and a sense of finishing (#255: lessons "feel open ended and in some way unfinished"). This section sets the line.

### In

| Mechanic | Why it fits **plato** | Where |
|---|---|---|
| **Badges with stated rules** | A credential is the outcome AI Leaders and partners actually need | §6.3, §6.5 |
| **Required-work progress** | Answers "how much is left" honestly (G5) | Course page, My learning |
| **Objective checklists** | Already shipped (#438); feeds the sense of finishing | Lesson panel |
| **Milestones**: lesson, unit's required work, badge | Real events only (G6) | Completion moment, `role="status"` |
| **Unlocks** | Sequenced paths (#442) make "next" meaningful | Course page, lesson rows |
| **Badge progress on cards** | "2 left" is the most motivating number we have | My learning, catalog (signed in) |

### Opt-in, later, off by default

| Mechanic | Condition |
|---|---|
| **Weekly rhythm** ("You learned on 3 days this week") | Positive framing only, never "you broke your streak"; per-learner preference to hide; admin switch per classroom |
| **Cohort view** ("12 of your group earned this badge") | Aggregate only, no names, groups of 10+ only, admin switch |

### Out

| Mechanic | Why not |
|---|---|
| **Leaderboards / ranking** | Learners in a cohort start from different places; ranking punishes the people **plato** most wants to keep. Also exposes other learners' activity |
| **Points / XP** | A second score beside the coach's 0–10 confuses what completion means |
| **Loss-framed streaks** | Shame on a missed day drives drop-out; microlearning should fit irregular schedules |
| **Rewarding exchange count or time spent** | Conflicts with "never auto-complete on exchange count" and rewards padding conversations |
| **Badges for optional lessons only** | Optional must stay optional (G5). An admin may create a separate badge whose rule is a set of optional lessons, which then makes them required *for that badge* |

---

## 6. Data and system requirements

### 6.1 Course record additions (`_system:program:<id>`)

All new fields are optional, so Beta-RC-232 and the current release ignore them (rollback-compatible, per the migrations rule).

```js
{
  name, description, unitIds,            // existing
  summary: string,                       // ≤ 200 chars, catalog card
  outcomes: string[],                    // "What you'll be able to do"
  image: dataUrl | null,                 // same rules as SSO button icons: PNG/JPEG/WebP, ≤ 100 KB, no SVG
  imageAlt: string,                      // required when image is set
  tags: string[],                        // topics, from a classroom-wide list in settings
  catalog: 'listed' | 'unlisted' | 'hidden',
  //   listed: in the public catalog; unlisted: reachable by link only; hidden: enrolled learners only
  join: 'open' | 'waitlist' | 'invite',
  joinNote: string,                      // shown on invite-only courses
  allowLeave: boolean,                   // default true
  featured: boolean,
  requirements: Requirement[],           // §6.3; empty = every public lesson in the course is required
  prerequisites: Prerequisite[],         // #442, §6.6
  badgeIds: string[],                    // badges this course offers; first is primary
}
```

Migration: one `m00X_course_catalog_defaults` entry sets nothing on existing courses (absence = today's behaviour: `catalog: 'hidden'`, `join: 'invite'`, all lessons required). An install becomes public only when an admin lists a course. **Nothing becomes public on upgrade.**

### 6.2 Public catalog endpoint

- `GET /v1/catalog` (no auth): listed courses, their units and the **parsed public fields** of their public lessons (name, objectives, exemplar summary, estimated time, requirement labels, prerequisites). Served from `lib/system-cache.js`. Never includes markdown, Coach Directive, `sharedWith`, or draft/private lessons.
- `GET /v1/catalog/courses/:id` for unlisted courses by link.
- Same response shape for signed-in users, plus `?include=me` adds enrollment, derived progress and badge state for the caller.
- Origin verify, WAF and a per-IP rate limit like the wait list (`clientIp` in `routes/waitlist.js`).
- **Architecture change to record:** CLAUDE.md says "Login required, all data server-side". That stays true for learner data and AI calls; the catalog is the one anonymous read. `docs/ARCHITECTURE.md` gets a "Public catalog" section stating exactly which fields are public and the test that enforces it.

### 6.3 Requirements and badge rules

One rule shape, used by both course requirements and badges:

```js
// Requirement
{ type: 'lesson', lessonId, label?: 'required' }           // must complete
{ type: 'chooseN', n, lessonIds: [...], label?: string }   // any n of these
{ type: 'unit', unitId, mode: 'all' | 'required' }         // shorthand that expands at read time
{ type: 'approval', prompt }                                // a person approves (badges only)
{ type: 'course', courseId }                                // completed course (for pathway badges)
// Future types slot in here (G9): 'withinDates', 'portfolio', 'survey' (#423), …
```

Lessons in a course not named by any requirement are **Optional**. Labels shown to learners come from the rule type, never stored text (G3).

- One pure evaluator, `evaluateRequirements(rules, completions)` → `{ met, total, remaining, perRule }`, in `server/src/lib/requirements.js` with a client mirror kept identical by a test (like `client/src/lib/permissions.js`).
- **Completions that count:** a lesson's `lessonKB.status === 'completed'` for a lesson that is visible to the learner (public, or private and shared with them). Custom lessons never count. This reuses the "a completion counts iff…" rule in `lesson-visibility.js`, widened only to include privately-shared lessons for badge purposes (an AI Leaders cohort course may be private). Admin KPIs keep their public-only rule unchanged.
- Validation on save: every id exists, `n ≤ lessonIds.length`, no rule names a draft, no cycles across `course` rules.

### 6.4 Enrollment

- Per-user sync-data record `enrollment:<courseId>` = `{ enrolledAt, source: 'self' | 'invite' | 'admin' | 'waitlist', hidden?: boolean, leftAt?: string }`. Add the prefix to the sync allowlist; include it in the bulk `GET /v1/sync`.
- **Self-enroll** only for `join: 'open'` courses; the server checks the course's join mode. Admin assignment is an admin route.
- **Invites carry courses:** an invite (email, link, or from the wait list) may carry `courseIds`; signup or Accept writes the enrollments. This is how an AI Leaders cohort lands already enrolled.
- **Wait list carries interest:** a wait-list entry's `profile` gains `courseIds` (which courses they asked about). Joining the wait list from a course page pre-selects it. Admin → Users → Wait List can filter by course. `POST /v1/waitlist` accepts `courseIds` (documented in `WAITLIST_API.md`); unknown ids are dropped, never an error (the 202-for-everything rule stands).
- **Open signup:** an `open` course needs a way to create an account without an invite. That's a new, separate classroom setting, **Allow sign-up from open courses** (off by default), because it changes who can spend AI budget. When off, "Enroll" on an open course for a signed-out visitor goes to the wait list with the course selected. SSO stays invite-only as today.
- Migration: none required. Learners with existing completions in a course see it on My learning through an **implicit enrollment**: any course where they have a started lesson is treated as enrolled until they leave it (derived, G1). A one-time, idempotent migration may write explicit records later if reads need it.

### 6.5 Badges

Record `_system:badge:<id>`:

```js
{
  name, description, image, imageAlt,
  rules: Requirement[],          // §6.3
  award: 'automatic' | 'approval',
  formats: { certificate: boolean, openBadge: boolean },
  expiresAfterDays?: number,     // optional; most badges don't expire
  status: 'active' | 'retired',  // retired: no new awards, existing stay valid
}
```

Awards (server-written only; learners can't write them through `/v1/sync`):

```js
// award:<awardId> per user, plus an index row for admin queries
{ badgeId, userId, status: 'pending' | 'awarded' | 'declined' | 'revoked',
  requestedAt, awardedAt, decidedBy, note,
  snapshot: { badgeName, rulesText, learnerName, classroomName },  // what the verification page shows forever
  private: boolean }
```

- **Single writer.** Badge evaluation runs in the sync route next to `applyActivityEffects`, on a lessonKB write that *transitions* to `completed` (the same transition detection, no double-awards). Automatic badges are awarded there; approval badges create a `pending` award and notify educators. Best-effort and idempotent; a nightly sweep (or the `?include=stats` heal path) catches anything a failed write missed.
- **Never silently award an approval badge** (#295). Pending is always visible to the learner.
- **Rules change after award:** existing awards stand (snapshot); learners in progress are evaluated against the new rule.
- **Formats:** in-app is always on. Certificate = a printable page rendered client-side (v1), server PDF later if needed. Open Badges 3.0 JSON at `/badges/:awardId.json` is the standard-format answer to "QR / website badges" in #433; the QR code on the certificate points at `/badges/:awardId`.
- **Learner portfolio (#233, #438):** an approval badge's review screen shows the learner's lesson work (Overview data and shared work for every lesson in the rule), so an educator assesses the work without opening transcripts.

### 6.6 Prerequisites (#442)

- On a course (`prerequisites` on the program record) or a lesson (`prerequisites` on the course record, keyed by lesson id, so lessons stay reusable, G2): `{ type: 'lesson' | 'course', id }`, all must be met.
- `availability(lesson|course, completions)` → `{ available, missing: [...] }`, one pure function, server and client.
- Enforced on `GET /v1/lessons/:id` for starting (a locked lesson returns its preview data plus `locked: { missing }`) and on the first `messages:` write for that lesson. Completed lessons are always reviewable even if a prerequisite is later added.
- Validate on save: refs exist, no self-dependency, no cycles.
- Getting Started can be made a prerequisite of any course through the same mechanism (#442's replacement for a first-run gate).

### 6.7 Transparency

`client/src/lib/transparency.js` gains plain-language entries for: requirements, badge evaluation, approval, and what the public catalog shows. `docs/HOW_IT_WORKS.md` regenerates. The `/privacy` page states that the catalog is public and that badge verification pages are public unless made private.

---

## 7. Admin experience: required revisions

### 7.1 Course editor (new: Admin → Lessons → Courses & Units → a course)

Today Courses & Units only names, orders and nests. Each course gets an editor with tabs:

| Tab | Contents |
|---|---|
| **Details** | Name, summary, outcomes, image + alt text, tags, featured |
| **Structure** | Units and lessons, Move up/down (existing), plus a **Requirement** column per lesson: Required / Optional / in a "Choose N" group |
| **Access** | Catalog visibility (Listed / Unlisted / Hidden), Join mode (Open / Wait list / Invite), join note, allow leaving, prerequisites |
| **Badge** | Attach existing badges or create one here; shows the generated plain-language rule as learners will read it |
| **Learners** | Enrolled learners, progress (required work), badge status, enroll / remove, export CSV |
| **Preview** | The course page as a visitor sees it, and as an enrolled learner would |

Acceptance: an educator can set up a new cohort course with requirements and a badge without leaving this editor; every control has the permission from §7.6.

### 7.2 Badges (new: Admin → Badges)

- List, create, edit, retire. Image upload with required alt text and a contrast/size check like `sso-button-style.js`.
- Rule builder using the §6.3 types, with live preview of the rule text and a count of learners who currently meet it.
- **Approval queue** ("Needs review · 4"): each pending award shows the learner, the badge, the rule checklist (all met), and their work per lesson (§6.5). Approve / Decline with a note the learner sees. Bulk approve for cohorts (≤ 50, like bulk invite).
- **Awarded**: search, revoke with a reason (verification page then says revoked), re-issue.
- Audit entries for every award, decline, revoke and rule change.

### 7.3 Lessons list (Admin → Lessons)

- **Rename** inline from the row menu, without opening the conversation editor (#682). Name-only `PATCH`; updates the parsed name in the stored markdown's title line in the same write.
- Columns: Courses (a lesson may be referenced by several courses' requirements), Required in, Prerequisites.
- Summary field for the lesson preview (CR-LP-1), optional; falls back to the exemplar.
- "Linked to a document" switch (#646).
- Warning on delete or make-private when a lesson is named by a requirement or prerequisite: lists the courses and badges affected.

### 7.4 Users

- Per-user panel (`UserStatsPanel`) gains **Courses** (enrollment, required progress) and **Badges** (status, award/revoke).
- Wait List: filter and bulk-invite by course interest; the invite carries those courses (§6.4).
- Invite dialog and link invites: choose courses to enroll on signup.
- Filters: Enrolled in course, Badge status.

### 7.5 Admin home (dashboard)

Existing KPIs keep counting only public lessons (unchanged rule). Add course-level cards:
- Per course: enrolled, active in last 14 days, completed required work, badges awarded, pending review.
- "Needs your attention": pending badge reviews, wait-list entries per course.
- Funnel for listed courses: catalog views → course page views → enroll/wait-list (counts only; no per-visitor tracking).

### 7.6 Permissions (`server/src/lib/permissions.js`)

New permissions, every new route mapped (the existing test fails otherwise):

| Permission | admin | educator | tester | learner |
|---|---|---|---|---|
| `catalog.write` (course details, access, featured) | ✓ | ✓ | | |
| `badges.read` | ✓ | ✓ | ✓ | |
| `badges.write` (definitions, rules) | ✓ | | | |
| `badges.review` (approve/decline) | ✓ | ✓ | | |
| `badges.revoke` | ✓ | | | |
| `enrollments.write` | ✓ | ✓ | | |
| `settings.write` incl. "Allow sign-up from open courses" | ✓ | | | |

Open question for review: whether educators may create badges (`badges.write`). Recommended: no in v1, because a badge is a public credential in the classroom's name.

### 7.7 Plugins

- New slots: `catalog.courseCard`, `course.sidebar`, `learn.top`, `badge.awarded` (server hook, fires after an award is written; e.g. post to a Slack channel via the existing Slack plugin pattern, #302).
- Plugins can read requirement and award state, never write awards (anti-goal, like completion).
- Bump `PLUGIN_API_VERSION`; update the schema enums, `index.d.ts`, `EXTENSION_REFERENCE.md` and `CAPABILITIES.md`.

### 7.8 Notifications

New templates in `notifications.js`, all **off** by default except where a person is waiting:
- **Badge earned** (on by default once badges are on: the learner earned something).
- **Badge decision** (approved/declined; on by default).
- **Badge pending review** to educators (digest).
- **Enrolled in a course** (off).
- **Course open**: tells wait-list people interested in a course that it opened (admin-sent, uses existing messaging audiences, adding "people interested in course X").
- Inactivity reminders (#400) gain "N required lessons left for *badge*".

### 7.9 Customizer

- Catalog home: welcome text, featured courses, topic tag list.
- Default badge artwork colors (from classroom colors).

---

## 8. Getting Started course (#443)

This redesign changes learner-facing navigation, so the same PRs update `client/prompts/lessons/getting-started*.md`:
- The **Welcome to plato** lesson: add finding My learning, the course page, Required vs Optional, and where badges show.
- Real control names in each `## Coach Directive` (Continue, Enroll, Leave course, Badges).
- Check with a real Bedrock run, as the rule requires.
- Getting Started becomes a **Listed, Open** course with no badge by default; admins can make it a prerequisite.

---

## 9. Release plan

Each phase ships on its own and leaves the classroom working. Learner-facing phases update Getting Started and the a11y suite in the same PR.

| Phase | Ships | Closes / advances |
|---|---|---|
| **0. Foundations** | Requirement rule model + evaluator (server and client, tested); course record fields; migration; Admin → course editor Details + Structure requirement column; lesson Rename | #682; foundation for #295, #442 |
| **1. My learning + course page (signed in)** | `/learn`, `/courses/:id` for signed-in learners, requirement labels, required-only progress, next-required Continue; implicit enrollment | #395 follow-up, #255's "unfinished" feeling, #406 (syllabus print view) |
| **2. Prerequisites** | Availability function, server enforcement, locked states, admin Access tab prerequisites | **#442** |
| **3. Badges** | Badge records, automatic awards, `/badges`, profile display, celebration, verification page, certificate print view, admin Badges | **#295** (automatic half), #433 |
| **4. Approval badges** | Pending awards, review queue with learner work, decisions, notifications | **#295** (approval half), #233, #438 follow-up |
| **5. Public catalog** | `/v1/catalog`, `/courses` and `/` for visitors, lesson preview, search, explicit enrollment, wait list with course interest, invites carrying courses, Access tab visibility/join modes | #412 (classroom half), #363 follow-up |
| **6. Open sign-up (decision-gated)** | "Allow sign-up from open courses" setting and its abuse controls | — |
| **7. Extras** | Open Badges 3.0 JSON, LinkedIn add, plugin slots, cohort/rhythm opt-ins, server search | — |

Document-linked lessons (#646) are independent and can land any time; this brief only fixes where they're labelled (CR-LC-5, §7.3).

---

## 10. Decisions needed from people

These are the "Human decisions" in #295, #442 and #412, plus the ones this brief adds. Each has a recommendation.

| # | Decision | Recommendation |
|---|---|---|
| D1 | Automatic vs approval-required badges | Both, per badge (§6.5). AI Leaders' final badge: approval; unit/course-completion badges: automatic |
| D2 | Badge formats | In-app + printable certificate + verification page with QR in v1; Open Badges 3.0 in phase 7 |
| D3 | What a verification page shows | Badge, learner display name, classroom, date, rule snapshot, valid/revoked. No email, no scores, no transcripts |
| D4 | Delivery | Profile + `/badges` + email on award (on by default) |
| D5 | Is the catalog public on every install? | No: each course is Hidden until an admin lists it |
| D6 | Can anyone create an account for an open course? | Not in v1. Open courses route visitors to the wait list until D6 is revisited with AI-cost and abuse controls (per-account AI budget, CAPTCHA or email verification) |
| D7 | What counts toward a badge: public only, or also private lessons shared with the learner? | Both (a cohort course may be private); KPIs stay public-only |
| D8 | Can learners leave assigned courses? | Hide yes, leave no, unless the admin allows |
| D9 | Can educators define badges? | No in v1; they can review/approve |
| D10 | Weekly rhythm and cohort views | Not in v1; revisit after a cohort runs on badges |
| D11 | Does a badge expire? | Optional per badge, default never |

---

## 11. Issue resolution matrix

| Issue | How this resolves it | Requirements |
|---|---|---|
| **#295** Badges and certificates | Badge definitions with rules, automatic and approval awards, profile and `/badges` display, related lessons show the badge, certificate and QR/verification formats, never-silent approval | §6.5, CR-BDG-*, CR-CRS-4, §7.2, D1–D4 |
| **#433** (folded into #295) Badges on course completion with admin verification | Approval badge whose rule is the course's requirements + approval; review shows the learner's work | §6.5, §7.2 |
| **#442** Prerequisites | Lesson and course prerequisites, branching (Course A → X, Y, Z), server-enforced, locked states explain, cycle validation, completed work stays reviewable, Getting Started as prerequisite | §6.6, G7, CR-CRS-3/5 |
| **#412** Public website | The classroom half: a public catalog and course pages the outreach site links into; the marketing site stays its own work | §3.2, §4.1–4.3, §6.2 |
| **#406** Course syllabus and map | Course page outline + printable syllabus view; course outcomes field | CR-CRS-2/3/7 |
| **#395** Course progress on home page | Replaced by required-only progress per course on My learning (G5) | CR-ML-2 |
| **#255 / #438** Objectives, "feels unfinished", work view | Course-level "what's left", completion moment naming what moved; reviewer sees lesson work | CR-LC-3, §6.5 |
| **#265 / #266** Completion state and celebration | Celebration rules extended to unit and badge milestones, one-shot, text-announced | G6, CR-BDG-4 |
| **#233** Portfolio assessment | Approval badge review shows the work per rule lesson; rubric stays in the lesson's Coach Directive (Blake's comment) | §6.5, §7.2 |
| **#363** Wait list | Wait list per course interest; invites carry course enrollment | §6.4, §7.4 |
| **#646** Document-linked lessons | Labelled in catalog/preview; composer in the lesson; admin switch | CR-LC-5, §7.3 |
| **#682** Rename a lesson | Inline rename in Admin → Lessons | §7.3 |
| **#400** Learner email digests | Reminders mention badge progress | §7.8 |
| **#305 / #259** New courses (Job Placement, WordPress) | Need no code: course editor + requirements + badge | §7.1 |

---

## 12. How we'll know it works

- **Cohort learners:** in a moderated test with 5 AI Leaders participants, each can say, without help, how many required lessons are left and what the badge needs (target 5/5).
- **Explorers:** a first-time visitor finds a named topic and reaches a course's Enroll / Join wait list in under 2 minutes (target 4/5).
- **Completion:** share of enrolled learners who finish a course's required work rises against the pre-redesign cohort.
- **Admins:** an educator sets up a new course with requirements and a badge in under 15 minutes, unaided.
- **No regressions:** no change in coach evals (`npm run eval`), no new serious/critical axe violations, lesson completion rules untouched (tests on `applyCoachResponseToKB` unchanged).

## 13. Invariants this redesign must not break

- `applyCoachResponseToKB` is the only owner of lesson completion. Badges and requirements **read** completion; nothing writes it.
- No exchange-count cutoffs; no badge or requirement based on exchange count or time spent.
- Admin KPIs count only public lessons.
- Lesson data stays the learner's (`messages:`, `lessonKB:`, `screenshot:*`); nothing here migrates or rewrites it.
- Images never inlined in `messages:`; badge and course images live on their own records within the size caps.
- Admin pages are never classroom-themed; classroom pages always are.
- Every migration is append-only, idempotent and rollback-compatible with Beta-RC-232.
