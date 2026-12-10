<p align="center">
  <img src="client/assets/plato-square.png" alt="plato" width="120" />
</p>

# **plato**

An Open Source, AI-powered [microlearning](https://philosophers.group/platos-microlearning/) platform. Learners work through focused, exemplar-driven lessons in a continuous conversation with an AI coach that creates activities, evaluates submissions, and tracks progress toward mastery — all in under 20 minutes.

Built by [11:11 Philosopher's Group](https://github.com/1111philo).

Special thanks to [UIC Tech Solutions](https://it.uic.edu/), [UIC TS Open Source Fund](https://osf.it.uic.edu/), [WordPress](https://wordpress.org/), [Louisiana Tech](https://www.latech.edu/), and the [ULL Louisiana Educate Program](https://louisiana.edu/educate).

> **Looking to extend **plato**?** **plato** supports plugins like WordPress: add custom user fields, new admin KPIs, AI agents, lifecycle hooks, and more. Run `node scripts/create-plato-plugin.js my-plugin` to scaffold one in seconds, or read the **[plugin authoring guide](docs/plugins/AUTHORING.md)** (and the **[AI-agent guide](docs/plugins/AGENTS.md)** if you're working with Claude Code or similar tools).

## How it works

**plato** applies [microlearning principles](https://philosophers.group/platos-microlearning/) through AI-powered personalization. Each lesson is a focused experience designed to be completable in ~11 exchanges (~20 minutes), built around a single exemplar and 2-4 learning objectives.

A **lesson** defines an exemplar (the mastery-level outcome a learner produces) and a set of learning objectives. When a learner starts a lesson, an AI coach opens a conversation and guides them through activities — coaching, creating tasks, evaluating submissions (text or images), and tracking progress — all in a single continuous chat. The coach enriches a knowledge base as the learner progresses, adapting to their strengths and weaknesses until they achieve the exemplar.

### Microlearning pacing

Lessons are designed for completion within 11 exchanges (~20 minutes), but the system never cuts a learner off. The coach adapts its approach as exchanges accumulate — and always decides when the exemplar has been demonstrated. There is no hard cutoff and no forced closure.

| Exchanges | Coach behavior |
|-----------|---------------|
| 1-7 | Normal coaching — diagnostics, practice, assessment |
| 8-10 | Approaching target — converge toward the exemplar, prefer focused steps |
| 11+ | Past target — drop non-essential objectives, scaffold to the biggest remaining gap |
| 20+ | Well past target — the lesson probably mismatched the learner; coach flags it in `[KB_UPDATE]` but keeps moving them forward |

The admin dashboard tracks an **On-Target Rate** KPI showing what percentage of lessons complete within the 11-exchange target. A low rate means the **lesson design** or **coach prompt** probably needs tuning — not that pacing should be enforced more aggressively. Extended lessons (2× target or beyond) are surfaced as informational diagnostics, never as metrics to drive to zero.

The dashboard also tracks two **Learner Engagement** KPIs: percentage of learners who have **started** any lesson (target >90%) and percentage who have **completed more than half** of their available lessons (target >50%). Both come from `GET /v1/admin/stats/lessons`, which is stale-while-revalidate cached (~10 min freshness) so dashboard loads stay fast. A **Refresh** button on the dashboard bypasses the cache and recomputes synchronously.

Admins manage everything from `/plato`: lessons, users, a classroom customizer (styles + knowledge base), and plugins.

## Reporting issues

Issues and feature requests go in [GitHub Issues](https://github.com/1111philo/plato/issues). An automated intake agent reads every new issue and either:

- Tags it `ready-for-pilot` — enough detail is present, a maintainer or the pilot agent will pick it up
- Tags it `needs-info` and posts a few focused clarifying questions — reply inline when you can
- Closes it politely (with an invitation to reopen) if it's spam, off-topic, or abusive

To skip the `needs-info` round-trip, include upfront:

- The URL or page where it happened
- What you did (exact steps)
- What you expected vs. what actually happened
- Any error message, screenshot, or browser console output
- Your browser + OS, and whether you were signed in as a learner or admin

The intake agent only asks for things you can provide. It never asks you to inspect code — that's our job.

## Quick start

### Prerequisites

- Node.js 20+
- npm

### Setup and run

```bash
# Clone the repo
git clone https://github.com/1111philo/plato.git
cd plato

# Install dependencies (client and server)
cd client && npm install && cd ../server && npm install && cd ..

# Build the client (server serves the built files)
cd client && npm run build && cd ..

# Configure your environment
cd server && cp .env.example .env
# Edit .env, then make AWS credentials with Bedrock access available (see "AI provider")

# Start the dev server (uses SQLite for data — no Docker needed)
node dev-sqlite.js
```

Open [http://localhost:3000](http://localhost:3000).

On first visit you'll name your classroom and create an admin account. Prompts and lessons are seeded automatically. The knowledge base is created by admins through the conversational KB Editor in the Customizer.

### AI provider

**plato** runs a single model on Amazon Bedrock: **Claude Haiku 5.5**, through
Bedrock's US cross-region inference profile. All of its agents share it; there
is no per-agent routing.

Until December 2026 **plato** ran on an open source model,
[Qwen3-VL 235B A22B](https://huggingface.co/Qwen/Qwen3-VL-235B-A22B-Instruct)
(Apache-2.0). On **plato**'s own evaluations Haiku 5.5 graded at least as well,
gave the learner the answer less often (4% of replies vs 10%) and cost about a
seventh as much. No truly open model, with weights, training data and code
published, is available on Bedrock. We support projects like the
[ATOM Project](https://www.atomproject.ai/) and will move back to an open
source model as soon as one clears **plato**'s evaluations. The full reasoning
is in [`docs/MODEL_SELECTION.md`](docs/MODEL_SELECTION.md).

Bedrock is the only backend, in production and in local dev. Provide AWS
credentials with `bedrock:InvokeModel` / `bedrock:InvokeModelWithResponseStream`
permission and enable model access for Anthropic Claude Haiku 5.5 in the
Bedrock console (the `us.anthropic.claude-haiku-5-5` inference profile and the
model in us-east-1, us-east-2 and us-west-2). Any standard credential source works locally — `AWS_PROFILE`, `aws sso
login`, or `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` in `server/.env`. Set
`AWS_REGION` if the model isn't enabled in `us-east-2`.

Without credentials the app is fully navigable, but lesson conversations won't
start.

To run a different model, change the single `LLM` constant in
`server/src/lib/ai-provider.js` (and the matching one in `client/js/api.js`).
Anthropic model IDs are still wired up, so falling back to Claude is a one-line
change — though anything other than an OSI-licensed model gives up the open
source property above. See [`docs/MODEL_SELECTION.md`](docs/MODEL_SELECTION.md)
for why this model — the four constraints, the benchmarks, and what a replacement
has to satisfy.

Then log in and navigate to `/plato` to see the admin dashboard, or `/lessons` to start learning.

## Project layout

```
plato/
  client/                React 19 + Vite SPA (learner and admin UI)
  server/                Node.js + Hono + AWS Lambda + DynamoDB (API, auth, data, AI proxy)
  plugins/               Built-in and community plugins (e.g. plugins/slack)
  packages/plugin-sdk/   TypeScript types for plugin authors
  docs/plugins/          Plugin authoring docs (start at AUTHORING.md or AGENTS.md)
  scripts/               Build, deploy, and plugin scaffolding tooling
  docs/                  Extended guides (deployment, etc.)
```

For architectural details (AI agents, data model, auth, conventions) see [CLAUDE.md](CLAUDE.md).

## Extending **plato**

There are two contribution paths and they have different review bars:

**Build a plugin (most common).** Plugins live in `plugins/<id>/` and have a lighter review bar — they sit alongside core, declare what they touch via capabilities, and can't override completion semantics or other core invariants. Scaffold a working plugin with:

```bash
node scripts/create-plato-plugin.js my-plugin --name "My Plugin"
```

Then read [docs/plugins/AUTHORING.md](docs/plugins/AUTHORING.md) (humans) or [docs/plugins/AGENTS.md](docs/plugins/AGENTS.md) (AI agents). The full extension reference is at [docs/plugins/EXTENSION_REFERENCE.md](docs/plugins/EXTENSION_REFERENCE.md). Plugins can add admin pages, custom settings UI, server routes, lifecycle hooks, and more.

**Contribute to **plato** core.** Anything outside `plugins/` is core — coach, lessons, KPIs, agents, the plugin host itself. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and review process; [CLAUDE.md](CLAUDE.md) for architecture context. Core changes require more review than plugin changes because they affect every **plato** deployment, including the public plugin contract.

## Deployment

For production deployment to AWS — SAM setup, CI/CD from a private fork, custom domains, backups — see **[docs/DEPLOY.md](docs/DEPLOY.md)**.

## Accessibility

**plato** is designed to be fully usable with screen readers (VoiceOver, NVDA, JAWS) and keyboard-only navigation. The AI chat follows the [MITRE Chatbot Accessibility Playbook](https://mitre.github.io/chatbot-accessibility-playbook/) and [Orange accessibility guidelines](https://a11y-guidelines.orange.com/en/articles/chatbot/): silent-by-default chat log, controlled announcements for new messages, keyboard navigation between messages (`Alt+ArrowUp`/`Alt+ArrowDown`), and `Cmd/Ctrl+Enter` to send. Implementation details live in [CLAUDE.md](CLAUDE.md).

## Security

How **plato** handles sign-in, permissions, AI requests and data, how changes are tested, and its known limitations: [docs/SECURITY_AND_TESTING.md](docs/SECURITY_AND_TESTING.md). **plato** is provided without warranty (see the license). To report a vulnerability, use the repository's **Security** tab → **Report a vulnerability**, not a public issue.

## Contributing

Plugins live in `plugins/` and have a lighter review bar — see [docs/plugins/AUTHORING.md](docs/plugins/AUTHORING.md). Core changes (anything outside `plugins/`) follow [CONTRIBUTING.md](CONTRIBUTING.md). The `main` branch is protected — all changes require a pull request.

## License

Copyright (C) 2026 [11:11 Philosopher's Group](https://github.com/1111philo)

This program is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License v3.0](LICENSE) as published by the Free Software Foundation. Modified versions that are accessible over a network must also be made available under the same license.
