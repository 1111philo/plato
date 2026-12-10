/**
 * Translation layer between plato's Anthropic-shaped message bodies and
 * Bedrock's Converse API.
 *
 * plato speaks one wire format end to end: the Anthropic Messages shape
 * (`{ max_tokens, system, messages }` in, `{ content, usage, stop_reason }` out,
 * `content_block_delta` events while streaming). The client parses that shape in
 * `client/js/api.js` and nothing else.
 *
 * Non-Anthropic models on Bedrock are only reachable through Converse /
 * ConverseStream — the legacy `InvokeModel` path does NOT reject them, it
 * returns HTTP 200 with an OpenAI-shaped body, so callers silently read
 * `undefined` instead of text. Rather than teach every caller a second dialect,
 * this module keeps the Anthropic shape as plato's internal lingua franca and
 * translates at the Bedrock boundary.
 *
 * Keeping the translation here (pure functions, no AWS SDK) means it is unit
 * testable without network access.
 */

/** Bedrock Converse accepts these image formats; keys are Anthropic media types. */
const IMAGE_FORMATS = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/**
 * Converse reports stop reasons in its own vocabulary. Map to the Anthropic
 * names the client checks (it warns on `max_tokens`).
 */
const STOP_REASONS = {
  end_turn: 'end_turn',
  max_tokens: 'max_tokens',
  stop_sequence: 'stop_sequence',
  tool_use: 'tool_use',
  content_filtered: 'content_filtered',
  guardrail_intervened: 'content_filtered',
};

function decodeBase64(data) {
  return Buffer.from(data, 'base64');
}

/** Convert one Anthropic content block to a Converse content block. */
function toConverseBlock(block) {
  if (typeof block === 'string') return { text: block };

  if (block.type === 'text') return { text: block.text };

  if (block.type === 'image') {
    const format = IMAGE_FORMATS[block.source?.media_type];
    if (!format) {
      throw new Error(`Unsupported image media type: ${block.source?.media_type}`);
    }
    if (block.source?.type !== 'base64') {
      throw new Error(`Unsupported image source type: ${block.source?.type}`);
    }
    return { image: { format, source: { bytes: decodeBase64(block.source.data) } } };
  }

  throw new Error(`Unsupported content block type: ${block.type}`);
}

/**
 * Claude 5.x models reject sampling settings (`temperature` is "deprecated
 * for this model"): plato's grading check asked for 0, and every such call
 * failed until it was left out (model comparison, 2026-12-06).
 */
export const rejectsSampling = (modelId) => /anthropic\.claude-[a-z]+-5/.test(String(modelId));
/**
 * Models whose Bedrock prompt cache plato uses: the system prompt (the agent's
 * instructions, the program knowledge base and the lesson list) is the same on
 * every call to an agent, and 80–93% of input was read from cache in the
 * evaluations (Claude only; Qwen has no prompt cache on Bedrock).
 */
export const cachesPrompt = (modelId) => /anthropic\.claude/.test(String(modelId));
/**
 * Claude 5.x reasons before it answers, and Bedrock counts the reasoning
 * against `maxTokens`. plato's limits were set for the visible reply (the
 * Claim Check asks for 5 tokens), so on Haiku 5.5 a short limit left nothing
 * to read: an empty yes/no, a cut-off profile (agent evaluations, 2026-12-07).
 * The reasoning gets this much room on top of the reply's limit.
 */
export const REASONING_ROOM = 4096;
export const reasonsFirst = (modelId) => /anthropic\.claude-[a-z]+-5/.test(String(modelId));

/**
 * Translate an Anthropic-shaped request body into Converse command input.
 *
 * @param {string} modelId  Bedrock model ID (already resolved).
 * @param {object} body     `{ max_tokens, system?, messages }`.
 */
export function toConverseRequest(modelId, body, { reasoning = false } = {}) {
  const { max_tokens: maxTokens, system, messages, temperature, stop_sequences: stopSequences } = body;

  const input = {
    modelId,
    messages: (messages || []).map((msg) => ({
      role: msg.role,
      content: Array.isArray(msg.content)
        ? msg.content.map(toConverseBlock)
        : [{ text: msg.content }],
    })),
    inferenceConfig: {
      maxTokens: (maxTokens || 1024) + (reasonsFirst(modelId) ? REASONING_ROOM : 0),
      ...(temperature != null && !rejectsSampling(modelId) ? { temperature } : {}),
      ...(stopSequences ? { stopSequences } : {}),
    },
  };

  // plato always sends `system` as a plain string; Converse wants blocks.
  if (system) {
    input.system = typeof system === 'string' ? [{ text: system }] : system;
    if (cachesPrompt(modelId)) input.system = [...input.system, { cachePoint: { type: 'default' } }];
  }

  // Claude 5.x leaves its reasoning out of the reply unless asked for a
  // summary. Only a Trace request asks: the summary costs output tokens and
  // can delay the first visible text.
  if (reasoning && reasonsFirst(modelId)) {
    input.additionalModelRequestFields = { thinking: { type: 'adaptive', display: 'summarized' } };
  }

  return input;
}

/**
 * Converse usage in the Anthropic shape. With a prompt cache, `inputTokens`
 * counts only the uncached input; what was read from or written to the cache
 * is reported beside it, under the Anthropic names.
 */
function toUsage(u) {
  return {
    input_tokens: u?.inputTokens ?? 0,
    output_tokens: u?.outputTokens ?? 0,
    ...(u?.cacheReadInputTokens ? { cache_read_input_tokens: u.cacheReadInputTokens } : {}),
    ...(u?.cacheWriteInputTokens ? { cache_creation_input_tokens: u.cacheWriteInputTokens } : {}),
  };
}

/** The text of a reasoning block or delta, in either shape Converse uses. */
function reasoningText(r) {
  const text = r?.reasoningText?.text ?? r?.text;
  return typeof text === 'string' ? text : '';
}

/**
 * Translate a Converse response into the Anthropic response shape. With
 * `reasoning` (a Trace request), the model's reasoning is returned beside the
 * reply as `reasoning`; it never joins `content`.
 */
export function fromConverseResponse(response, { reasoning = false } = {}) {
  const blocks = response?.output?.message?.content || [];
  const thought = reasoning ? blocks.map((b) => reasoningText(b.reasoningContent)).join('') : '';
  const text = blocks
    .filter((b) => typeof b.text === 'string')
    .map((b) => b.text)
    .join('');

  return {
    // `reasoningContent` blocks (thinking models) are deliberately dropped —
    // plato's prompts parse literal `[PROGRESS: n]`-style tags out of visible
    // text, and reasoning traces are not part of that contract.
    content: [{ type: 'text', text }],
    stop_reason: STOP_REASONS[response?.stopReason] || response?.stopReason || null,
    usage: toUsage(response?.usage),
    ...(thought ? { reasoning: thought } : {}),
  };
}

/**
 * Translate one ConverseStream event into the Anthropic SSE event the client
 * expects, or `null` for events with no Anthropic equivalent.
 *
 * Verified against Bedrock: Converse streams the same event order for both
 * Anthropic and open-weight models — messageStart → contentBlockDelta* →
 * contentBlockStop → messageStop → metadata.
 */
export function fromConverseStreamEvent(event, { reasoning = false } = {}) {
  if (event.messageStart) {
    return { type: 'message_start', message: { role: event.messageStart.role, content: [] } };
  }

  if (event.contentBlockDelta) {
    const text = event.contentBlockDelta.delta?.text;
    if (typeof text !== 'string') {
      // Reasoning and tool deltas. A Trace request gets the reasoning as its
      // own delta type, which the chat ignores.
      const thought = reasoning ? reasoningText(event.contentBlockDelta.delta?.reasoningContent) : '';
      if (!thought) return null;
      return { type: 'content_block_delta', index: event.contentBlockDelta.contentBlockIndex ?? 0, delta: { type: 'reasoning_delta', text: thought } };
    }
    return {
      type: 'content_block_delta',
      index: event.contentBlockDelta.contentBlockIndex ?? 0,
      delta: { type: 'text_delta', text },
    };
  }

  if (event.contentBlockStop) {
    return { type: 'content_block_stop', index: event.contentBlockStop.contentBlockIndex ?? 0 };
  }

  if (event.messageStop) {
    return {
      type: 'message_delta',
      delta: { stop_reason: STOP_REASONS[event.messageStop.stopReason] || event.messageStop.stopReason || null },
    };
  }

  if (event.metadata) {
    return {
      type: 'message_stop',
      usage: toUsage(event.metadata.usage),
    };
  }

  return null;
}
