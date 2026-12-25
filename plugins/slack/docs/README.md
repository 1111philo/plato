# Slack plugin

**plato** plugin that adds Slack DM invites for the learner-onboarding flow.

## Setup

1. Create a Slack app at [api.slack.com/apps](https://api.slack.com/apps).
2. Add OAuth scopes: `users:read`, `users:read.email`, `channels:read`, `groups:read`, `chat:write`, `im:write`.
3. Install to your workspace, copy the **Bot User OAuth Token** (starts with `xoxb-`).
4. In **plato**, go to **Admin → Plugins → Slack**, paste the token, click **Test Connection**, then **Connect**.
5. The Invite Users dialog on the Users page now shows a Slack tab.

## Settings

| Field | Type | Notes |
|---|---|---|
| `botToken` | string (writeOnly) | Stored encrypted at rest in DynamoDB. |
| `workspaceName` | string | Display name; populated on successful test. |
| `connected` | boolean | True once auth.test succeeds. |
| `autoInviteEnabled` | boolean | Add new **plato** accounts to a channel (#379). Off by default. |
| `autoInviteChannelId` / `autoInviteChannelName` | string | The channel for auto-invite. |

## Add new accounts to a channel (#379)

When it's on, every new **plato** account (the `userCreated` hook) is looked up
in the workspace **by email**. A member is added to the chosen channel with
`conversations.invite`. **plato** doesn't send workspace invitations, so someone
not in the workspace is recorded as "Not in the workspace".

- **Scopes:** `users:read.email`, plus `channels:manage` for a public channel
  or `groups:write` for a private one. The app must be in the channel.
- **Results** are kept per user in `userMeta:slack.autoInvite`
  (`invited` / `not_in_workspace` / `failed`, with Slack's error code). The
  settings panel lists recent results with **Retry**, and **Retry everyone
  not added** picks up people who joined the workspace later.
- **Slack linked:** when the email matches a member, their Slack id is saved
  on the **plato** account (`user.slackUserId`), which shows as "Slack linked" in
  Admin → Users. This happens even if they're already in the channel or the
  channel invite fails. An account that's already linked (from a Slack
  invite) keeps its link and skips the email lookup. **Retry everyone not
  added** also links people added before linking existed, without inviting
  them again.
- **Never twice:** someone already added to the current channel is skipped,
  and Slack's `already_in_channel` counts as done.
- **Signup waits for the invite** (each Slack call gets one 4 s try). On
  Lambda nothing may run after the response is sent, so the result is always
  recorded before signup finishes; a timeout shows as Failed, with Retry.

## Slack links in Admin → Users

- **Filter:** Filters → Slack → Linked / Not linked.
- **Link existing accounts:** select users, then **Update… → Slack link**.
  Each account is matched to a workspace member by email and gets
  `user.slackUserId`. Existing links stay, and nobody is added to a channel.
  Needs `users:read.email`.

## Submit to **plato** (experimental, off by default)

A learner uses a message shortcut on **their own** Slack post; **plato** keeps
it for the lesson that channel is mapped to; the learner opens the lesson and
chooses **Send to coach**. No channel history is read, and no history scope is
asked for. Screenshots keep working everywhere.

### Setup

1. In the Slack app: **Interactivity & Shortcuts** → turn interactivity on,
   Request URL `https://<your plato>/v1/plugins/slack/interactions`.
2. **Create New Shortcut** → *On messages*, name `Submit to plato`, callback ID
   `submit_to_plato`.
3. Add the bot scope `commands` (the only new one) and reinstall the app.
4. In **plato** (Plugins → Slack): the app's **signing secret** (Basic
   Information), the workspace ID, a channel for each lesson, and how long to
   keep posts that haven't been sent (1–168 hours; 72 suggested). Then turn it
   on. That switch is the privacy decision.

### Who and what is accepted

- The request is signed by Slack within the last 5 minutes, from the configured
  workspace.
- The person using the shortcut wrote the post.
- Exactly one **plato** account holds their Slack ID (`user.slackUserId`). No
  email matching. Some older links were made by email match and aren't marked.
- The channel is mapped to a lesson they've started and not completed.
- The post is newer than that start (no tolerance): the server's own record
  (`lessonStart:<lessonId>`), or for lessons already under way at deploy, the
  browser's `startedAt`.
- A reply counts as "to another person" only when Slack says whose thread it
  was; otherwise it's recorded as unknown.

### Data

| Data | Sent to the AI | Stored |
|---|---|---|
| Team, user and author IDs | no | no |
| Post text (mentions removed, 2,000 characters at most) | when the learner sends it | until sent or expired (`pending:slack-proof`), then with the chat message |
| Channel ID | no | same |
| Post time and thread kind | yes | same |
| Raw payload, response URL, files | no | no |

Waiting posts are deleted when sent, removed or replaced; expired ones when
read, or by a sweep that runs as learners open lessons (so it can lag);
all of them when the plugin is turned off, or by **Delete plugin data**.
A learner's own progress reset and data export include them. The sweep needs
someone to open a lesson: with no traffic, an expired post stays stored (and
unused) until then.

The learner's browser writes its own chat record, so these checks show where a
post came from, not that a lesson was completed.

### Known limit

Slack waits 3 seconds for a reply. A warm server answers in time; a cold start
has not been measured against it. A learner who sees "didn't respond" can try
again.

## Routes

- `POST /v1/plugins/slack/admin/test` — validate a bot token (no persistence)
- `GET  /v1/plugins/slack/admin/users?q=` — search workspace users (the member list is read from Slack at most once a minute; 429 `slack_rate_limited` when Slack is rate-limiting)
- `GET  /v1/plugins/slack/admin/channels` — list public channels
- `GET  /v1/plugins/slack/admin/channels/:id/members` — list channel members
- `POST /v1/plugins/slack/admin/invites` — send DMs (max 200 per batch)
- `POST /v1/plugins/slack/admin/link` — `{ userIds }`: link accounts by email; returns `{ linked, alreadyLinked, notInWorkspace, failed }`
- `GET  /v1/plugins/slack/admin/auto-invite` — recent auto-invite results
- `POST /v1/plugins/slack/admin/auto-invite/retry` — `{ userId }` or `{ all: true }`
- `GET|PUT /v1/plugins/slack/admin/proof`, `GET .../admin/proof/workspace` — Submit to **plato** setup

Not admin: `GET /v1/plugins/slack/proof?lessonId=` and `DELETE .../proof/:id`
(the signed-in learner's own), and `POST .../interactions` (Slack's signature).

## Disabling

Toggle off in **Admin → Plugins → Slack**. The plugin's routes return 404 while disabled and the row-action button hides on the Users page. Settings are preserved — re-enabling restores the previous bot token.
