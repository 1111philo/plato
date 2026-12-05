/**
 * Shared checkout inspection, LF-safe loadApp(root), bedrockModel() loader,
 * per-call telemetry, and error classification for the Step 3 Qwen comparison.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_REGION = process.env.AWS_REGION || 'us-east-2';
export const EXPECTED_MODEL_ID = 'qwen.qwen3-vl-235b-a22b';

export function fromRepo(root, rel) {
  return import(pathToFileURL(join(root, rel)).href);
}

export function readLF(root, rel) {
  return readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n');
}

export function writeJSONAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

/**
 * Inspect a checkout root and verify watched directories are clean unless allowed.
 */
export function inspectCheckout(checkoutPath, { allowDirty = false } = {}) {
  const root = resolve(checkoutPath);
  if (!existsSync(join(root, 'client')) || !existsSync(join(root, 'server'))) {
    throw new Error(`Not a plato checkout (missing client/ or server/): ${root}`);
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const sha = git('rev-parse', 'HEAD');
  const shortSha = sha.slice(0, 7);
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  const dirtyLines = git('status', '--porcelain', '--untracked-files=no', '--', 'client', 'server')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (dirtyLines.length && !allowDirty) {
    throw new Error(`Checkout ${root} (${shortSha}) has uncommitted changes in client/ or server/ (${dirtyLines.join(', ')}). Commit them or pass --allow-dirty.`);
  }
  return {
    path: root,
    sha,
    shortSha,
    branch,
    dirtyWatchedFiles: dirtyLines,
    watchedDiffHash: dirtyLines.length ? createHash('sha256').update(execFileSync('git',
      ['diff', '--no-ext-diff', '--binary', 'HEAD', '--', 'client', 'server'], { cwd: root, maxBuffer: 32 * 1024 * 1024 },
    )).digest('hex') : null,
  };
}

/**
 * Load plato's app code from `root` via server/scripts/evals/lib/app.js,
 * normalizing prompt line endings to LF so Windows CRLF checkouts match Linux
 * byte-for-byte and splitHeader always strips the agent header comment.
 */
export async function loadCleanApp(root) {
  const { loadApp } = await fromRepo(root, 'server/scripts/evals/lib/app.js');
  const app = await loadApp(root);
  const origPrompt = app.prompt;
  const promptCache = new Map();
  app.prompt = (id) => {
    if (!promptCache.has(id)) {
      const raw = origPrompt(id);
      promptCache.set(id, raw == null ? null : raw.replace(/\r\n/g, '\n'));
    }
    return promptCache.get(id);
  };
  app.system = (id, { kb = '', catalog = '', addendum = '', language: lang = '' } = {}) => {
    const text = app.prompt(id);
    if (text == null) return null;
    const resolved = app.languageFor(lang);
    const directive = resolved && app.language?.languageDirective ? app.language.languageDirective(resolved) : '';
    const kbNote = id === 'coach' ? app.assembly?.COACH_KB_NOTE || '' : '';
    if (app.assembly?.assembleSystemPrompt) {
      return app.assembly.assembleSystemPrompt({ prompt: text, kb, kbNote, catalog, addendum, languageDirective: directive });
    }
    return [text, kb && `\n\n---\n\n## Program Knowledge Base\n\n${kb}`, catalog && `\n\n---\n\n## Lessons in This Classroom\n\n${catalog}`, addendum && `\n\n---\n\n${addendum}`, directive].filter(Boolean).join('');
  };

  // Sanity-check that LF normalization stripped the agent header comment cleanly.
  for (const id of ['coach', 'assessor']) {
    const assembled = app.system(id);
    if (assembled && /^\s*<!--[\s\S]*?AGENT:/m.test(assembled)) {
      throw new Error(`Prompt header was not stripped for ${id} in ${root}`);
    }
  }
  return app;
}

/**
 * Import server/scripts/evals/lib/model.js from the first checkout root that has
 * @aws-sdk/client-bedrock-runtime installed (allowing bare git worktrees to
 * reuse the host repo's server/node_modules when model.js is shared).
 */
export async function loadModelModule(candidateRoots) {
  const tried = [];
  for (const r of candidateRoots.filter(Boolean)) {
    const full = join(resolve(r), 'server/scripts/evals/lib/model.js');
    if (!existsSync(full)) continue;
    try {
      const mod = await import(pathToFileURL(full).href);
      return { ...mod, loadedFrom: resolve(r) };
    } catch (e) {
      tried.push(`${resolve(r)}: ${e.code || e.name} (${e.message})`);
    }
  }
  throw new Error(`Could not load server/scripts/evals/lib/model.js from any checkout (run npm --prefix server ci). Tried:\n  ${tried.join('\n  ')}`);
}

/**
 * Classify errors so provider errors and parse errors stay explicitly identifiable.
 */
export function classifyError(err) {
  const name = err?.name || 'Error';
  const code = err?.code || err?.$metadata?.httpStatusCode || null;
  const httpStatus = err?.$metadata?.httpStatusCode ?? err?.status ?? null;
  const message = String(err?.message || err || 'Unknown error');
  const lower = `${name} ${code || ''} ${message}`.toLowerCase();

  let category = 'runtime_error';
  if (
    /throttl|accessdenied|unauthorized|credentials|credential|expiredtoken|serviceunavailable|timeout|timed out|socket|econn|enotfound|bedrock|modelnotready|validationexception|internalserverexception|overloaded|rate_limit|apierror/.test(lower)
    || (httpStatus && httpStatus >= 400)
  ) {
    category = 'provider_error';
  } else if (/json|parse|verdict|unexpected token|syntaxerror|unreadable/.test(lower)) {
    category = 'parse_error';
  } else if (/invalid|validation|missing/.test(lower)) {
    category = 'validation_error';
  }

  return { category, name, code, httpStatus, message };
}

/**
 * Summarize messages without duplicating huge base64 image blobs into logs.
 */
export function redactMessagesForLog(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map((m) => {
    if (!Array.isArray(m?.content)) return m;
    return {
      ...m,
      content: m.content.map((part) => {
        if (part?.type === 'image' && part?.source?.data) {
          return {
            type: 'image',
            source: {
              type: part.source.type,
              media_type: part.source.media_type,
              dataBytesApprox: Math.floor((part.source.data.length * 3) / 4),
              sha256: createHash('sha256').update(part.source.data).digest('hex').slice(0, 12),
            },
          };
        }
        return part;
      }),
    };
  });
}

/**
 * Wrap a bedrockModel() or stubModel() backend to record every single call,
 * per-call token deltas, latency, sampling parameters, and classified errors.
 */
export function createTrackedModel(makeBackend, { mode, region, modelId }) {
  // Each adapter exposes cumulative usage. Give overlapping calls separate
  // adapters and reuse them on later turns so their usage deltas stay exact.
  const firstBackend = makeBackend();
  const available = [firstBackend];
  const totals = { calls: 0, ms: 0, inTokens: 0, outTokens: 0 };
  const calls = [];
  const errors = [];
  let seq = 0;

  return {
    id: modelId || firstBackend.id,
    mode,
    region: mode === 'bedrock' ? region : null,
    calls,
    errors,
    get stats() {
      return { ...totals };
    },
    async call(request) {
      const sequence = ++seq;
      const startedAt = new Date().toISOString();
      const t0 = Date.now();
      const backend = available.pop() || makeBackend();
      const before = { ...backend.stats };
      const record = {
        sequence,
        startedAt,
        elapsedMs: null,
        systemHash: createHash('sha256').update(String(request.system || '')).digest('hex').slice(0, 16),
        maxTokens: request.maxTokens ?? null,
        temperature: request.temperature ?? null,
        messages: redactMessagesForLog(request.messages),
        usage: { input_tokens: 0, output_tokens: 0 },
        reply: null,
        error: null,
      };
      calls.push(record);
      try {
        const reply = await backend.call(request);
        record.elapsedMs = Date.now() - t0;
        record.reply = reply;
        record.usage = {
          input_tokens: Math.max(0, (backend.stats.inTokens || 0) - before.inTokens),
          output_tokens: Math.max(0, (backend.stats.outTokens || 0) - before.outTokens),
        };
        return reply;
      } catch (err) {
        record.elapsedMs = Date.now() - t0;
        const classified = classifyError(err);
        record.error = classified;
        errors.push({ sequence, ...classified });
        throw err;
      } finally {
        for (const key of Object.keys(totals)) totals[key] += backend.stats[key] - before[key];
        available.push(backend);
      }
    },
  };
}

/**
 * Parse a JSON object from an agent reply (same heuristic as server/scripts/evals/lib/checks.js)
 * and report whether parsing succeeded so parse errors are explicitly identifiable.
 */
export function safeParseJSON(raw) {
  if (typeof raw !== 'string') return { ok: false, value: null, error: 'Non-string reply' };
  const trimmed = raw.trim();
  const candidates = [trimmed];
  const fenced = trimmed.replace(/^```(?:json)?\s*/gm, '').replace(/```\s*$/gm, '').trim();
  if (fenced !== trimmed) candidates.push(fenced);
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (match) candidates.push(match[0]);
  for (const c of candidates) {
    try {
      return { ok: true, value: JSON.parse(c), error: null };
    } catch { /* try next */ }
  }
  return { ok: false, value: null, error: 'Reply could not be parsed as JSON' };
}
