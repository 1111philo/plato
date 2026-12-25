# Capabilities

Every plugin declares the capabilities it uses in `plugin.json#capabilities`. The registry refuses to load a plugin that uses an extension point without the matching capability (`plugin_capability_missing`).

Capabilities exist for three reasons:

1. **Audit.** An admin enabling a plugin sees exactly what it's authorized to do.
2. **Forward-compat.** Phase 2's sandbox model will gate plugins by their declared capability list rather than by inspecting code.
3. **Documentation.** New extension points must add to this vocabulary, forcing the contract to evolve in one place.

## Static capabilities

### `server.routes`

Lets the plugin export a Hono router that gets mounted at `/v1/plugins/<id>/`. The plugin is responsible for its own auth (`authenticate`) and authorization (`requireAdmin` etc.).

Required when `extensionPoints.serverRoutes` is set.

### `settings.read`

Allows the plugin to read its own settings (via `ctx.settings` in lifecycle/hook contexts).

Required when `settingsSchema` is set.

### `settings.write`

Allows the plugin to update its own settings (via `ctx.setSettings()` or via the plugin's own admin endpoint).

Required when `settingsSchema` is set.

### `ui.adminNav`

Lets the plugin contribute an entry to the admin sidebar.

Phase 2. Declared early so plugins can target it as soon as it lands.

### `user.metadata.read`

Allows reading `userMeta:<pluginId>` for any user via the SDK helper
`getUserMeta(userId, pluginId)`. Available since Plugin API 1.1.0.

Phase 1.1+ (declarative; not yet runtime-enforced — same trust model as
`server.routes`).

### `user.metadata.write`

Allows writing `userMeta:<pluginId>` for any user via
`putUserMeta(userId, pluginId, data)` and `deleteUserMeta(userId, pluginId)`.
Available since Plugin API 1.1.0.

By design, `userMeta:*` records are admin-owned. Every learner-facing
path that touches the user's own data excludes them — `/v1/sync` bulk GET
filters them out, single GET/PUT/DELETE reject the key, bulk DELETE
(learner reset) preserves them, and `GET /v1/me/export` filters them.
They're cleaned only via account-deletion or the plugin's own
`onUninstall` hook. Plugins that want learner-visible per-user data must
expose their own routes.

Phase 1.1+ (declarative).

### `kpi`

Allows contributing KPI definitions that surface in the admin dashboard.

Phase 2.

### `agent`

Allows contributing AI agent prompts (under `prompt:plugin:<id>:<name>` keys) and registering them in the orchestrator's catalog sets.

Phase 3.

### `syncData.namespace`

Allows writing arbitrary `plugin:<id>:*` keys to per-user sync-data. The whitelist regex in `server/src/routes/sync.js` is consulted at write time; only plugins with this capability and a matching `extensionPoints.syncDataNamespace` declaration can write.

Phase 3.

### `auth.provider`

Lets a plugin supply a **single sign-on provider** (API 1.6.0). The server module exports `authProviders: [{ id, label, configure(env, pluginSettings), mapClaims(claims, cfg) }]`:
- `configure` returns `{ issuer, clientId, clientSecret, scope?, authorizeParams?, style? }`, or `null` when the deployment hasn't supplied its trust settings (the provider is then off). Read trust settings from the environment, not from plugin settings: an admin must not be able to repoint sign-in.
- `style` (API 1.6.1, optional) is `{ background, color, icon }` for the sign-in button, from the plugin's own (cosmetic) settings. Pass it as stored: core validates it (`server/src/lib/sso-button-style.js`) and drops what fails.
- `mapClaims` turns verified ID-token claims into `{ subject, tenant?, emails, email, firstName?, lastName?, name? }`. `emails` are the addresses the provider vouches for; only those are matched to accounts, invites, and wait-list entries. Throw (with `code: 'identity_refused'`) to refuse a sign-in.

**Contract:** the plugin never issues sessions, creates users, or links accounts. Core does all of that (`docs/SSO.md`). Implemented: `plugins/entra-sso`.

### `lessonEnrichment`

Allows a plugin to enrich lessons at start time by providing additional context, sources, and reasoning. Plugins with this capability can register a `lessonStarted` hook handler that returns enrichment data: `{ context: string, sources: [{ url, title, excerpt }], reasoning: string, pluginId, label }`. The enrichment is stored on `lessonKB.enrichments`, injected into the coach's system context, and displayed to the learner as a collapsible artifact panel above the first coach message.

**Trace mode (API 1.7.0):** when the learner is recording a Trace, the hook payload carries `trace: true` and the plugin must report what it did. AI calls through `ctx.ai` are recorded by the host; outbound requests go through `ctx.trace.fetch(purpose, url, init)`; decisions are `ctx.trace.note(text)`. A handler may also return `trace: [step, …]`. Steps (`ai`, `fetch`, `note`) are cleaned and bounded by the host (50 steps and 200 KB per plugin, 20,000 characters per text field, credentials removed) and returned as `pluginTraces`, never as part of an enrichment. Implemented: `server/src/lib/plugins/trace.js`, `plugins/wordpress-info`. Full contract: [EXTENSION_REFERENCE.md](./EXTENSION_REFERENCE.md#tracing-what-your-plugin-did-api-170).

**Use cases:** fetching relevant documentation (WordPress, React, etc.), querying internal knowledge bases, pulling recent bug reports or release notes, adding company-specific context.

**Contract:** Enrichments are informational only — they provide reference material the coach can draw on but MUST NOT override completion semantics. The coach (`applyCoachResponseToKB`) remains the single owner of progress and completion.

**Calling the AI from a lessonEnrichment plugin:** Use `ctx.ai` and `ctx.LLM` injected by the host — do NOT import `ai-provider.js` directly. The host injects the already-initialized provider instance so plugins share the same Bedrock client. Importing it directly via a relative path can resolve to a different module instance in Lambda (due to symlink path differences), causing the Bedrock client to hang:

```js
async function onLessonStarted(payload, ctx) {
  const { ai, LLM } = ctx;
  const result = await ai.invoke(LLM, {
    max_tokens: 1024,
    messages: [{ role: 'user', content: prompt }],
  });
}
```

Phase 1 (available).

## Pattern capabilities

### `ui.slot.<SlotName>`

Lets the plugin register a component for the named slot. The slot must exist in `SlotName` (defined in `packages/plugin-sdk/index.d.ts` and the JSON Schema enum). Examples:

- `ui.slot.adminSettingsPanel`
- `ui.slot.adminUserRowAction`
- `ui.slot.lessonEvidence` (API 1.8.0)

Required for every entry in `extensionPoints.slots`.

### `hook.<HookName>`

Lets the plugin subscribe to the named lifecycle hook. The hook must exist in `HookName`. Examples:

- `hook.userCreated`
- `hook.lessonCompleted`

Required for every entry in `extensionPoints.hooks`.

**Note:** the hook bus is open at the implementation level — plugins can `emit()`/`on()` arbitrary names. The capability is required only for *declared core hooks*. Plugin-to-plugin events (convention: `<plugin-id>.<event>`) don't need a capability.

## What capabilities do NOT grant

- Direct access to other plugins' settings or sync-data namespaces
- Ability to mount routes outside `/v1/plugins/<id>/`
- Ability to mutate `_system:settings.*` directly (use `ctx.setSettings()` for the plugin's own settings)
- Ability to call private host APIs not re-exported from `src/lib/plugins/sdk.js`

## Adding a new capability

Adding a capability is a core change. The bar:

1. **One real plugin must use it** — no speculative capabilities
2. Update the capability enum in `docs/plugins/plugin.schema.json`
3. Update `STATIC_CAPABILITIES` (or the pattern regex) in `server/src/lib/plugins/capabilities.js`
4. Update the `Capability` type in `packages/plugin-sdk/index.d.ts`
5. Add the capability to this file with a description
6. Update `docs/plugins/EXTENSION_REFERENCE.md` if it corresponds to a new extension point
7. Bump `PLUGIN_API_VERSION` per [API_VERSIONING.md](./API_VERSIONING.md)
8. Add a test in `server/tests/lib/plugins/registry.test.js` proving the new capability gates correctly

## Future: `core.experimental`

Phase 2 may add a `core.experimental` capability that gates direct access to internal APIs (full sync-data read, arbitrary hook subscription) for prototyping new extension points before they land in core. Admin must enable per-plugin with a "⚠️ Uses experimental APIs — may break on **plato** updates" warning. Modeled on VS Code's proposed APIs. **Not in Phase 1** because committing to an experimental surface this early risks turning it into a permanent escape hatch.
