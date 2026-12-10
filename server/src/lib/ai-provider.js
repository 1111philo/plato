/**
 * AI provider abstraction — Amazon Bedrock.
 *
 * plato runs a single model everywhere (see `LLM` below). All eleven agents
 * share it; there is no per-agent routing.
 *
 * Non-Anthropic models on Bedrock are only reachable through the Converse API.
 * The legacy `InvokeModel` path does not reject them — it returns HTTP 200 with
 * an OpenAI-shaped body, so callers silently read `undefined` instead of text.
 * Callers here always speak the Anthropic Messages shape; `converse.js`
 * translates at the Bedrock boundary, for every model (Claude included: the
 * legacy InvokeModel path for Anthropic models was removed with the switch to
 * Haiku 5.5, which was only ever measured through Converse).
 *
 * Bedrock is the only backend (the direct Anthropic API provider was removed
 * when plato moved to open weights, and isn't needed for Claude on Bedrock). Local dev uses Bedrock too, via
 * whatever AWS credentials are in the environment (see docs/DEPLOY.md).
 */

import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
} from '@aws-sdk/client-bedrock-runtime';
import { toConverseRequest, fromConverseResponse, fromConverseStreamEvent } from './converse.js';

// Timeout for Bedrock requests — set just under the Lambda function timeout
// (120 s) so errors propagate cleanly rather than causing a hard Lambda kill.
const BEDROCK_TIMEOUT_MS = 115_000;

// Adaptive retries: the SDK backs off on throttles and slows its own sending
// rate when Bedrock pushes back, instead of retrying at full speed (#451 scale
// review H3). What's left after its attempts reaches the route as a typed error.
const REGION = process.env.AWS_REGION || 'us-east-2';
const client = new BedrockRuntimeClient({ region: REGION, retryMode: 'adaptive', maxAttempts: 3 });

// Map friendly model IDs to Bedrock model / inference-profile IDs. Anthropic
// models need the `us.` cross-region inference-profile prefix; open-weight
// models are invoked by bare model ID.
const MODEL_MAP = {
  'claude-haiku-5-5': 'us.anthropic.claude-haiku-5-5',
  // The open source model plato ran on until 2026-12-07: kept so rolling back is a one-line `LLM` change.
  'qwen3-vl-235b': 'qwen.qwen3-vl-235b-a22b',
};

/**
 * The Bedrock id for a model plato may call. Only `LLM` (or its Bedrock id):
 * the AI proxy is open to every signed-in user, so passing any other id
 * through would make it a free gateway to every model on the account.
 */
function resolveModel(model) {
  const id = MODEL_MAP[LLM] || LLM;
  if (model === LLM || model === id) return id;
  throw Object.assign(new Error(`Model not allowed: ${String(model).slice(0, 80)}`), { name: 'ModelNotAllowed' });
}

function withTimeout(label) {
  const abortController = new AbortController();
  const timer = setTimeout(
    () => abortController.abort(new Error(`Bedrock ${label} timed out after ${BEDROCK_TIMEOUT_MS}ms`)),
    BEDROCK_TIMEOUT_MS,
  );
  return { abortSignal: abortController.signal, clear: () => clearTimeout(timer) };
}

// `opts.trace` (a Trace request, routes/ai.js) adds what only the server
// knows: the model's reasoning and how many attempts the SDK made.
const ai = {
  /** What this provider is, for the Trace: the real model id, where, and how. */
  describe() {
    const model = MODEL_MAP[LLM] || LLM;
    return { provider: 'bedrock', model, region: REGION, api: 'converse' };
  },

  async invoke(model, body, opts = {}) {
    const modelId = resolveModel(model);
    const { abortSignal, clear } = withTimeout('invoke');
    try {
      const response = await client.send(new ConverseCommand(toConverseRequest(modelId, body, { reasoning: !!opts.trace })), { abortSignal });
      const result = fromConverseResponse(response, { reasoning: !!opts.trace });
      return opts.trace ? { ...result, attempts: response.$metadata?.attempts ?? 1 } : result;
    } finally {
      clear();
    }
  },

  async *invokeStream(model, body, opts = {}) {
    const modelId = resolveModel(model);
    const { abortSignal, clear } = withTimeout('stream');
    try {
      const response = await client.send(new ConverseStreamCommand(toConverseRequest(modelId, body, { reasoning: !!opts.trace })), { abortSignal });
      if (opts.trace) yield { type: 'plato', attempts: response.$metadata?.attempts ?? 1 };
      for await (const event of response.stream) {
        const translated = fromConverseStreamEvent(event, { reasoning: !!opts.trace });
        if (translated) yield translated;
      }
    } finally {
      clear();
    }
  },
};

/**
 * The single model behind every plato agent: Claude Haiku 5.5 (since
 * 2026-12-07, Blake's decision), through the US cross-region inference
 * profile. Requests go to Bedrock in us-east-2, which may process them in
 * us-east-1, us-east-2 or us-west-2; its metrics are recorded in us-east-2.
 *
 * It replaced Qwen3-VL 235B A22B (Apache-2.0), plato's open source model.
 * On plato's own evaluations, with the cases made fair to any model, Haiku
 * graded at least as well, gave away fewer answers, and cost about a seventh
 * as much with its prompt cache (Qwen has none on Bedrock). The open source
 * requirement was relaxed for it, not dropped: no truly open model on Bedrock
 * meets plato's bar today. docs/MODEL_SELECTION.md has the numbers and the
 * reasoning; `qwen3-vl-235b` stays in MODEL_MAP for a one-line rollback.
 *
 * Claude 5.x rejects `temperature` and gets a prompt cache point (converse.js).
 * Every model goes through the Converse API.
 */
export const LLM = 'claude-haiku-5-5';

// AI_PROVIDER=mock swaps in a deterministic stand-in for e2e/accessibility
// tests (ai-mock.js). Never on Lambda: a stray env var must not turn prod's
// coach into canned replies.
const wantsMock = process.env.AI_PROVIDER === 'mock';
const onLambda = !!process.env.AWS_LAMBDA_FUNCTION_NAME;
if (wantsMock && onLambda) console.error('AI_PROVIDER=mock ignored on Lambda; using Bedrock');
const provider = wantsMock && !onLambda ? (await import('./ai-mock.js')).default : ai;

console.log(`AI provider: ${provider === ai ? `bedrock (${MODEL_MAP[LLM] || LLM})` : 'mock (AI_PROVIDER=mock)'}`);

export default provider;
