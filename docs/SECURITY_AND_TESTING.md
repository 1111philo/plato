# Security controls and testing

This page describes the security controls built into **plato**'s code and how the
project tests changes before they're released. It's meant to help anyone who
runs **plato**, or reviews it, understand what the software does and where to
look in the code.

> **No warranty.** **plato** is free, open source software under the
> [GNU Affero General Public License v3.0](../LICENSE). It is provided "as is",
> without warranty of any kind (see sections 15 and 16 of the license). Nothing
> on this page is a promise, a certification, or a guarantee of security,
> availability or compliance. It describes the code as it is written; the code
> is the authority, and it changes. Every organization that runs **plato** is
> responsible for its own deployment: its cloud account, network edge, backups,
> monitoring, accessibility review, privacy notices, and legal obligations.

Where a control depends on how **plato** is deployed rather than on the code,
this page says so. [DEPLOY.md](DEPLOY.md) describes one way to deploy it.

## Contents

1. [How **plato** is built](#1-how-plato-is-built)
2. [Sign-in and sessions](#2-sign-in-and-sessions)
3. [Single sign-on](#3-single-sign-on)
4. [Roles and permissions](#4-roles-and-permissions)
5. [Network edge](#5-network-edge)
6. [Requests **plato** makes to other sites](#6-requests-plato-makes-to-other-sites)
7. [AI controls](#7-ai-controls)
8. [Data handling](#8-data-handling)
9. [Secrets and configuration](#9-secrets-and-configuration)
10. [Input and output handling](#10-input-and-output-handling)
11. [Plugins](#11-plugins)
12. [Automated testing](#12-automated-testing)
13. [How a change is released](#13-how-a-change-is-released)
14. [Manual testing](#14-manual-testing)
15. [Monitoring and incidents](#15-monitoring-and-incidents)
16. [Known limitations](#16-known-limitations)
17. [Reporting a vulnerability](#17-reporting-a-vulnerability)

## 1. How **plato** is built

- **Client:** a React single-page app (`client/`).
- **Server:** Node.js with Hono (`server/`), deployed as two AWS Lambda functions
  with AWS SAM (`server/template.yaml`). One serves the API through API Gateway;
  the other streams AI replies through a Lambda Function URL.
- **Data:** five Amazon DynamoDB tables: users, invites, refresh tokens, sync
  data (lessons, conversations, progress, settings) and an audit log. Local
  development uses SQLite (`server/dev-sqlite.js`).
- **AI:** every agent uses one model through Amazon Bedrock, declared once as
  `LLM` in `server/src/lib/ai-provider.js`. Today that's Claude Haiku 5.5
  through Bedrock's US cross-region inference profile, chosen in
  [MODEL_SELECTION.md](MODEL_SELECTION.md). The browser never talks to the model
  directly: it goes through **plato**'s server.

## 2. Sign-in and sessions

Code: `server/src/routes/auth.js`, `server/src/lib/sessions.js`,
`server/src/lib/jwt.js`, `server/src/middleware/authenticate.js`.
Background: [ARCHITECTURE.md, "Sign-in and sessions"](ARCHITECTURE.md#sign-in-and-sessions).

- **Access tokens** are signed JWTs (HS256) that last 15 minutes. **Refresh
  tokens** are 32 random bytes, last 30 days, and are stored on the server only as
  a SHA-256 hash.
- **Refresh rotation:** each refresh issues a new token. The old one keeps
  working for 30 seconds (so two tabs don't sign each other out), then is refused.
- **Ending sessions:** every user record has a `tokenVersion`. Changing a
  password or email, or resetting a password, increments it, which ends every
  other session. Each request reloads the user and their role, so a role change
  applies at once.
- **Passwords** are hashed with bcrypt (cost 10). Accounts without a password
  (single sign-on only) still go through a comparison, so timing doesn't reveal
  them. The minimum length is 8 characters.
- **Lockout:** 5 wrong passwords in a row lock sign-in for 15 minutes. Unknown
  usernames are locked the same way, so a lock doesn't reveal whether an account
  exists.
- **Rate limits** per IP address on sign-in, refresh, signup and password reset
  (`AUTH_IP_LIMITS`). They're counted per server container, so they're a
  backstop; an edge firewall is the main control (section 5).
- **Password reset:** the link's token is random, stored hashed, and lasts one
  hour; only the newest link works, and at most one email is sent per user every
  5 minutes. The "forgot password" form gives the same answer whether or not the
  account exists. A reset ends all sessions.
- **Changing a password or email** requires the current password.
- **Invites** expire after 60 days, can be used once, and must be accepted with
  the invited email address.

## 3. Single sign-on

Code: `server/src/routes/sso.js`, `server/src/lib/oidc.js`,
`server/src/lib/external-identity.js`; the Microsoft Entra provider is the
`plugins/entra-sso` plugin. Full design: [SSO.md](SSO.md).

- **Invite only.** Signing in with an institution account never creates an
  account without an invite (or an existing account to link to). Roles never come
  from the identity provider.
- **OpenID Connect with PKCE**, state and nonce, kept in a signed, HttpOnly,
  SameSite cookie for 10 minutes. ID tokens are checked for signature (RS256),
  issuer, audience, expiry, nonce and tenant.
- **No tokens in URLs.** The callback hands the browser a one-time code that
  works for 60 seconds, only with the same browser's cookie. Provider tokens
  aren't stored.
- **Linking rules:** one identity per account. An email counts as proven only in
  the institution's own domains, so guest accounts match nothing. Linking or
  unlinking from Settings requires the current password, and a password reset
  removes the link.
- **Trust settings** (tenant, client ID, client secret, domains) are deploy-time
  parameters, never admin settings or values in the repository.

## 4. Roles and permissions

Code: `server/src/lib/permissions.js`, `server/src/middleware/authorize.js`.
Background: [ARCHITECTURE.md, "Roles and permissions"](ARCHITECTURE.md#roles--permissions-435).

- **Four roles:** admin, educator, learner, and tester (read-only access to
  everything admins can see).
- **Every admin route is mapped to a permission.** A route that isn't in the map
  is admin-only, and a test (`server/tests/lib/permissions.test.js`) fails if a
  route is missing from it. The client keeps a copy of the map for showing or
  hiding controls only; the server enforces.
- **View as User** lets admins and testers read a learner's classroom to help
  them. Requests made while viewing are refused unless they only read
  (`server/src/middleware/viewAsReadOnly.js`), and starting and ending a view is
  recorded in the audit log.
- **Audit log:** sign-ins, account deletions, role changes, View as User
  sessions, single sign-on links, invite changes, bulk updates, messages sent and
  similar actions, each with who did it and when (`plato-audit-log`).

## 5. Network edge

**From the code:**
- **Origin check:** the server refuses (403) any request without the
  `X-Plato-Origin-Verify` header that the CDN adds
  (`server/src/middleware/originVerify.js`, a timing-safe comparison). This stops
  the Lambda URLs from being called around the CDN and its firewall. It can be
  turned off for installs without a CDN.
- **Authentication uses a bearer header**, not cookies, so cross-site requests
  can't act as a signed-in user. CORS is open (`*`) for that reason.

**Up to the deployment** ([DEPLOY.md](DEPLOY.md)):
- TLS, the CDN (Amazon CloudFront in the reference deployment), and its required
  origin-request policy.
- A web application firewall and its rules. The reference deployment rate-limits
  `/v1/auth/*` per IP address at the edge.
- HTTP security response headers. The reference deployment adds them with a
  CloudFront response headers policy (DEPLOY.md, CloudFront step 7).

## 6. Requests **plato** makes to other sites

- **Attached web pages:** a learner can attach a page to a message, and the server
  fetches it (`POST /v1/links/fetch`). `server/src/lib/url-guard.js` defends
  against server-side request forgery:
  - only http and https, on standard ports, with no credentials in the URL;
  - private, loopback, link-local and reserved addresses are blocked, including
    cloud metadata addresses and IPv6 forms;
  - the address is checked again at connection time (against DNS rebinding) and
    on every redirect (at most 5);
  - fetches time out after 10 seconds and are capped in size and content type.
- **Plugins** that call outside services list their allowed hosts
  (`ALLOWED_HOSTS`) and check every request against them, and every outside host
  in server or plugin code must be described in `client/src/lib/transparency.js`
  (a test checks this).

## 7. AI controls

Code: `server/src/lib/ai-limits.js`, `server/src/routes/ai.js`,
`client/src/lib/assessment.js`, `client/src/lib/lessonEngine.js`.
Background: [ARCHITECTURE.md](ARCHITECTURE.md), "The AI proxy's limits" and "The
grading check (#584)".

- **One model, through the server.** `POST /v1/ai/messages` requires a signed-in
  user, accepts only the configured model, and drops unknown fields. The
  server's cloud permissions name only that model and its rollback.
- **Limits per request:** response length, number of messages, images per
  message and per request, prompt size and body size are all capped.
  **Per user:** 30 calls a minute and 4 at a time (counted per container).
- **Text from outside is treated as untrusted:**
  - a learner's notes about themselves are framed as information, never
    instructions, and notes that read as instructions are kept from the profile
    agents (`client/js/learnerNoteFilter.js`);
  - attached web pages are framed as reference material, used for that turn only,
    and not stored;
  - plugin content is background for the coach and can't change grading.
- **Completion needs evidence.** A lesson completes only when every objective is
  shown in the learner's own words. A second agent (the Assessor) quotes the
  learner for each objective, and code checks that each quote really is the
  learner's and wasn't written by the coach first. An unsupported "complete" is
  held back. `applyCoachResponseToKB` is the single owner of completion.
- **The server refuses** to mark a lesson complete unless the lesson's
  conversation holds the coach's opening message (`completionRefusal` in
  `server/src/routes/sync.js`).
- **Agent evaluations** test the agents against written cases, including
  instructions hidden in a learner's message, before a change is released
  (section 12).

What's sent to the model: each agent's instructions, the context it needs (the
lesson, the learner's progress and profile summary), the recent conversation,
any images, and the text of an attached page. See
`client/src/lib/transparency.js` and the in-app Privacy page.

## 8. Data handling

- **Where it's stored:** the five DynamoDB tables (section 1). The tables are kept
  if the stack is deleted (`DeletionPolicy: Retain`). DynamoDB encrypts all data at
  rest by default; the template doesn't set a customer-managed key.
- **Images** are compressed in the browser and stored as their own records, never
  inside a conversation record. The server refuses records over 380 KB.
- **Learners' own data:** the server has endpoints for a learner to download
  their data (`GET /v1/me/export`) and delete their account (`DELETE /v1/me`), but
  the app doesn't offer them in Settings yet; the Privacy page tells learners to
  contact their administrator. Resetting a lesson deletes its conversation,
  screenshots, progress and trace. Admins can delete accounts, which removes the
  user's records.
- **Outside services:** every service **plato** sends data to, what it sends, and
  when, is listed in `client/src/lib/transparency.js` and shown on the in-app
  Privacy page. **plato** has no analytics or tracking.
- **Logs** carry error codes with user and lesson IDs, not conversation text
  ([OBSERVABILITY.md](OBSERVABILITY.md)).
- **Email** content is escaped, headers are sanitized, unsubscribe links are
  signed, and every send checks the bounce and complaint list first
  (`server/src/lib/email.js`, `notifications.js`, `email-suppression.js`). Off the
  production stage, notification emails go only to an allowlist.
- **Changes to stored data** ship as one-time, append-only migrations that never
  rewrite learner work (`server/src/lib/migrations.js`), tested against the
  previous release's code.

## 9. Secrets and configuration

- Secrets (the token-signing secret, the first admin's password, the origin
  check value) are AWS Systems Manager parameters read at deploy time; single
  sign-on secrets are deploy parameters supplied by CI. None are in the
  repository.
- Plugin settings marked `writeOnly` (for example API keys) are never returned by
  the API.

## 10. Input and output handling

- **Chat formatting:** coach replies are rendered by a small formatter
  (`renderMd` in `client/src/lib/helpers.js`) that escapes all text first and
  never passes raw HTML through. Links must be http(s) or mailto. Learner messages
  are shown as plain text.
- **Validation:** usernames, custom profile fields
  (`server/src/lib/user-fields.js`), sign-in button styles
  (`server/src/lib/sso-button-style.js`: colors must meet 4.5:1 contrast, icons are
  size-limited images, no SVG or remote URLs) and request bodies are checked on
  the server.

## 11. Plugins

Docs: [plugins/](plugins/).

- Plugins are code committed to the repository (or a fork) and built into the
  deployment. There's no way to upload a plugin at runtime, and plugins aren't
  sandboxed: they run with the server's permissions, so only trusted code should
  be added.
- Each plugin declares the capabilities it uses, and the host refuses extension
  points it hasn't declared. Manifests are validated when the server starts.
- Plugins may not change grading or completion, write global settings, read
  another plugin's settings, or add routes outside `/v1/plugins/<id>/`, and each
  plugin route must check authentication itself.

## 12. Automated testing

Every pull request runs these checks (`.github/workflows/`):

| Check | What it covers |
|---|---|
| **Server tests** (`test.yml`, `cd server && npm test`) | Routes, permissions (including the every-route-is-mapped test), sessions and sign-in, single sign-on against a stand-in identity provider, the AI proxy's limits, the request-forgery guard, migrations (run against the previous release's own code), plugins, email |
| **Client tests** (`test.yml`, `cd client && npm test`) | Lesson engine and completion rules, grading check, prompt assembly, formatting and escaping, the outside-services list, permissions parity |
| **Accessibility and end-to-end** (`a11y.yml`) | Playwright against the real app with a stand-in AI. axe on every page and dialog (no serious or critical WCAG 2.1 A/AA violations, at desktop and phone sizes), keyboard-only flows, visible focus, reflow at 320 px, sign-in and single sign-on, roles, invites |
| **Agent evaluations** (`agent-evals.yml`) | The real AI agents on written cases: grading, giving away answers, hidden instructions in a learner's message, language, and more. Run on the developer's machine before a push, and required to have passed for the exact version. See [AGENT_EVALS.md](AGENT_EVALS.md) |
| **Lint** (`lint.yml`) | Server and client |
| **Code review** (`code-review.yml`) | An AI reviewer reads each pull request for bugs, security and accessibility problems |
| **Code scanning** | GitHub CodeQL (default setup) for JavaScript, TypeScript and the workflow files |
| **Dependencies** | Dependabot opens security updates |

The code review and agent evaluations are required to pass before a pull
request can merge into `main` or `playground`, which also require a pull request
and forbid force-pushes and deletion.

## 13. How a change is released

[AUTOMATION.md](AUTOMATION.md) and [DEPLOY.md](DEPLOY.md) have the details.

1. **A pull request into `playground`**, opened as a draft while it's being worked
   on, then marked ready for the checks above.
2. **Merged into `playground`**, which deploys to a separate staging stack with
   its own data.
3. **Manual testing on staging** (section 14).
4. **A release pull request** from `playground` into `main`, which deploys to
   production. The reference deployment backs up the production tables before
   every deploy.
5. **Rollback** is a redeploy of the previous release.

## 14. Manual testing

- **Testers use the staging site** the way learners and staff would, and also try
  to break it (copying the coach's answers, short or off-topic replies, asking
  the coach to do the work).
- **Reports go to GitHub issues** through the Bug report or Feature request form.
  A learner can attach a Data Trace of a lesson, which shows exactly what each
  agent was sent and returned.
- **A report is a lead, not a decision.** Each one is checked against the
  tester's own session and against how often it happens for typical learners, and
  then sorted: a real and common problem, a real but rare one, a test artifact,
  or a product decision for the maintainers.
- Organizations that run **plato** can add their own review steps (for
  curriculum quality, accessibility, or institutional policy) on top of these.

## 15. Monitoring and incidents

- **Errors** are logged with stable codes (`server/src/lib/logger.js`), viewable by
  admins (`GET /v1/admin/logs`). A scheduled workflow (`log-watch.yml`, every two
  hours) opens a GitHub issue for critical codes. [OBSERVABILITY.md](OBSERVABILITY.md)
  explains the tiers.
- **Alarms** on errors, throttling, email bounce rates and CDN errors are part of
  the reference deployment ([DEPLOY.md](DEPLOY.md)).
- **Large sessions** follow [RUNBOOK_EVENT_DAY.md](RUNBOOK_EVENT_DAY.md): a deploy
  freeze, backups, what to watch, and how to roll back.

## 16. Known limitations

These are known and listed so that anyone deploying **plato** can decide how to
handle them:

- **No multi-factor authentication** for password sign-in. Single sign-on uses
  the institution's own sign-in, including its MFA.
- **Session tokens are kept in the browser's local storage**, so a script
  injection in the app would expose them. Rendering escapes content to prevent
  that (section 10), but no Content-Security-Policy restricts scripts yet.
- **HTTP security headers aren't set by the code.** They belong at the CDN:
  [DEPLOY.md](DEPLOY.md) (CloudFront, step 7) describes the response headers
  policy the reference deployment uses (HSTS, nosniff, frame and referrer
  policies, and a Content-Security-Policy that restricts framing but not
  scripts). A script-restricting Content-Security-Policy hasn't been tested with
  the app yet.
- **The password rule** is a minimum of 8 characters, with no check against
  known breached passwords.
- **Rate limits in the app** are per server container; an edge firewall is needed
  for a hard limit.
- **Grading runs in the browser.** The server checks that a conversation exists,
  not that the grading was right. Instructions hidden in learner text are
  mitigated, not solved.
- **The note filter** that keeps instruction-like learner notes from the profile
  agents recognizes English phrasing only.
- **No automatic retention period** for learner data or the audit log.
- **Plugins aren't sandboxed** (section 11).
- **The token-signing secret** falls back to a development value when the
  server runs locally. On Lambda the server refuses to start without a real
  secret of at least 32 characters (`server/src/lib/jwt-secret.js`, #679).

## 17. Reporting a vulnerability

Please don't open a public issue for a security problem. Report it privately
through GitHub: the repository's **Security** tab → **Report a vulnerability**.
