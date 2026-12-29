// r0 as a model provider for ElizaOS. Text models only: they run through the r0 client in the agent's process, which
// checks the model's enclave, encrypts the conversation to it and sends nothing when a check fails.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isModelProviderFallbackError } from '@elizaos/core';
import { R0, R0Error } from '@r0computer/sdk';
export { R0Error };

const NAME = 'r0', KEEP = 100;
const SMALL = ['TEXT_NANO', 'TEXT_SMALL', 'TEXT_MEDIUM', 'RESPONSE_HANDLER'];
const LARGE = ['TEXT_LARGE', 'TEXT_MEGA', 'ACTION_PLANNER', 'REASONING_SMALL', 'REASONING_LARGE', 'TEXT_COMPLETION'];
const KEYS = ['R0_FREE', 'R0_CODE', 'R0_PRIVATE_KEY', 'R0_PRIVATE_KEY_FILE', 'R0_CREDITS_FILE', 'R0_SMALL_MODEL', 'R0_LARGE_MODEL', 'R0_STRICT', 'R0_RELAY_URL', 'R0_ALLOW_FALLBACK', 'R0_API'];
const home = (p) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
const setting = (rt, k) => { const v = rt.getSetting?.(k) ?? process.env[k]; return v === null || v === undefined || String(v).trim() === '' ? undefined : String(v).trim(); };
const on = (rt, k) => /^(1|true|yes)$/i.test(setting(rt, k) ?? '');

export const FREE_HINT = " To go on now, add R0_CODE (a credit code, r0c-...) or R0_PRIVATE_KEY_FILE (a Base Sepolia test wallet key file) to the character's secrets or the environment: https://docs.r0.computer/agents.html#elizaos";

/** ElizaOS hands a request that failed with a server error, a time-out or a rate limit to the next model plugin, which
 *  would then get the conversation without r0's protection. R0Refusal carries nothing that starts this, whatever the
 *  reason was; `reason` holds the original error. */
export class R0Refusal extends Error {
  constructor(e, { model, from } = {}) {
    const type = e?.type ?? 'r0_error', head = type === 'r0_verification_failed' ? 'r0 sent nothing' : 'r0 did not answer';
    let m = String(e?.message ?? 'unknown error').replace(/^not sent: /, '');
    // NIGHT-4ag: an unlisted id named with the setting it came from, so the agent's owner knows what to change.
    if (e?.code === 'model_not_found' && model) m = m.replace(/^r0 does not list that model now/, `r0 does not list the model ${JSON.stringify(model)} (from ${from}) now`);
    // NIGHT-4a: the SDK's hint names its options; an agent sets these instead.
    super(`${head}: ${e?.status === 429 && / To go on now, pass the `code` option/.test(m) ? m.replace(/ To go on now, pass the `code` option[^]*$/, '') + FREE_HINT : m}`);
    this.name = 'R0Refusal'; this.type = type;
    Object.defineProperty(this, 'reason', { value: e, enumerable: false }); // not `cause`: that is searched for status codes
    if (isModelProviderFallbackError(this, 'TEXT_LARGE')) this.message = `${head} (the details are in this error's reason)`; // some words alone start it, such as "timeout"
  }
}

/** The r0 client's options from the agent's settings (character secrets or environment). */
export function clientOptions(rt) {
  const file = setting(rt, 'R0_PRIVATE_KEY_FILE'), credits = setting(rt, 'R0_CREDITS_FILE');
  const privateKey = setting(rt, 'R0_PRIVATE_KEY') ?? (file ? fs.readFileSync(home(file), 'utf8').trim() : undefined);
  const code = setting(rt, 'R0_CODE');
  if ([privateKey, code, on(rt, 'R0_FREE')].filter(Boolean).length > 1) throw new Error('set only one of a wallet key, R0_CODE and R0_FREE');
  if (!privateKey && !code && !credits && !on(rt, 'R0_FREE')) throw new Error('r0 needs R0_PRIVATE_KEY_FILE (a Base Sepolia test wallet), R0_CODE (a credit code from r0), R0_CREDITS_FILE (credits you have) or R0_FREE=1 (a few requests a day)');
  const relayUrl = setting(rt, 'R0_RELAY_URL'), api = setting(rt, 'R0_API');
  return { ...(privateKey ? { privateKey } : code ? { code } : on(rt, 'R0_FREE') ? { free: true } : { credits: true }), ...(credits ? { creditsFile: home(credits) } : {}), ...(on(rt, 'R0_STRICT') ? { strict: true } : {}), ...(relayUrl ? { relayUrl } : {}), ...(api ? { api } : {}) };
}

const str = (x) => (typeof x === 'string' ? x : x === null || x === undefined ? '' : JSON.stringify(x));
const dataUrl = (d, type) => {
  if (d instanceof Uint8Array) return `data:${type};base64,${Buffer.from(d).toString('base64')}`;
  const s = String(d);
  if (/^data:/.test(s)) return s;
  if (/^https?:/.test(s)) throw new R0Error('an image given as a web address is not loaded: give its data', 'invalid_request_error');
  return `data:${type};base64,${s}`;
};
function content(c) {
  if (!Array.isArray(c)) return str(c);
  const parts = c.filter((p) => !['reasoning', 'thinking', 'tool-call'].includes(p?.type)).map((p) => {
    if (p?.type === 'text') return { type: 'text', text: str(p.text) };
    if (p?.type === 'image') return { type: 'image_url', image_url: { url: dataUrl(p.image, p.mediaType ?? 'image/png') } };
    if (p?.type === 'file' && /^image\//.test(p.mediaType ?? '')) return { type: 'image_url', image_url: { url: dataUrl(p.data, p.mediaType) } };
    throw new R0Error(`r0 cannot send a part of type ${str(p?.type)}`, 'invalid_request_error');
  });
  return parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n') : parts;
}
const asParts = (c) => (typeof c === 'string' ? (c ? [{ type: 'text', text: c }] : []) : c);
const args = (a) => (typeof a === 'string' ? a : JSON.stringify(a ?? {}));

/** ElizaOS's messages as the r0 client takes them: one system message at the start, and no two of the same role in a
 *  row for user and assistant, because the chat templates of some open models refuse those. */
export function toMessages(p) {
  const system = [], out = [], seen = new Set();
  if (p.system?.trim()) system.push(p.system);
  const list = p.messages?.length ? p.messages : [{ role: 'user', content: p.prompt ?? '' }];
  for (const m of list) {
    if (m.role === 'system' || m.role === 'developer') { const t = str(content(m.content)); if (t.trim() && !system.includes(t)) system.push(t); continue; }
    if (m.role === 'tool') {
      // a result can also come as parts: [{ type: 'tool-result', toolCallId, output: { value } }]
      const parts = Array.isArray(m.content) && m.content.some((x) => x?.type === 'tool-result') ? m.content : [{ toolCallId: m.toolCallId, output: { value: m.content } }];
      for (const r of parts) {
        const id = r.toolCallId ?? m.toolCallId, text = str(r.output?.value ?? r.output ?? r.result);
        if (seen.has(id)) out.push({ role: 'tool', tool_call_id: id, content: text }); else push({ role: 'user', content: `[tool result]\n${text}` });
      }
      continue;
    }
    if (m.role === 'assistant') {
      const calls = [...(m.toolCalls ?? []), ...(Array.isArray(m.content) ? m.content.filter((x) => x?.type === 'tool-call') : [])]
        .map((c) => ({ id: c.id ?? c.toolCallId, type: 'function', function: { name: c.name ?? c.toolName, arguments: args(c.arguments ?? c.input) } }));
      for (const c of calls) seen.add(c.id);
      if (calls.length) out.push({ role: 'assistant', content: str(content(m.content)), tool_calls: calls }); else push({ role: 'assistant', content: content(m.content) });
      continue;
    }
    push({ role: 'user', content: content(m.content) });
  }
  function push(m) {
    const last = out.at(-1);
    if (last?.role !== m.role || last.tool_calls) return out.push(m);
    last.content = typeof last.content === 'string' && typeof m.content === 'string' ? [last.content, m.content].filter(Boolean).join('\n\n') : [...asParts(last.content), ...asParts(m.content)];
  }
  if (p.attachments?.length) {
    const extra = p.attachments.map((a) => { if (!/^image\//.test(a.mediaType)) throw new R0Error(`r0 cannot send an attachment of type ${a.mediaType}`, 'invalid_request_error'); return { type: 'image_url', image_url: { url: dataUrl(a.data, a.mediaType) } }; });
    push({ role: 'user', content: extra });
  }
  return [...(system.length ? [{ role: 'system', content: system.join('\n\n') }] : []), ...out];
}

function request(p, model) {
  const b = { model, messages: toMessages(p) }, put = (k, v) => { if (v !== undefined && v !== null) b[k] = v; };
  if (!p.omitMaxTokens) put('max_tokens', p.maxTokens);
  put('temperature', p.temperature); put('top_p', p.topP); put('seed', p.seed); put('frequency_penalty', p.frequencyPenalty); put('presence_penalty', p.presencePenalty);
  if (p.stopSequences?.length) b.stop = p.stopSequences.slice(0, 4);
  if (p.tools?.length) {
    b.tools = p.tools.map((t) => ({ type: 'function', function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.parameters ?? { type: 'object', properties: {} } } }));
    const c = p.toolChoice, name = c?.name ?? c?.function?.name;
    if (c) b.tool_choice = name ? { type: 'function', function: { name } } : c;
  }
  const f = typeof p.responseFormat === 'string' ? p.responseFormat : p.responseFormat?.type;
  if (p.responseSchema) b.response_format = { type: 'json_schema', json_schema: { name: 'answer', schema: p.responseSchema } };
  else if (f === 'json_object') b.response_format = { type: 'json_object' };
  return b;
}
const usageOf = (u) => (u ? { promptTokens: u.prompt_tokens ?? 0, completionTokens: u.completion_tokens ?? 0, totalTokens: u.total_tokens ?? 0 } : undefined);
const FINISH = { tool_calls: 'tool-calls' };

/** Makes the plugin. `onReceipt(receipt, runtime)` gets every receipt; `client` replaces the r0 client (for tests). */
export function createR0Plugin({ onReceipt, client: given } = {}) {
  const clients = new WeakMap(), receipts = new Map();
  const clientOf = (rt) => { if (given) return given; if (!clients.has(rt)) clients.set(rt, new R0(clientOptions(rt))); return clients.get(rt); };

  async function run(rt, type, p, onText) {
    const order = [SMALL.includes(type) ? 'R0_SMALL_MODEL' : 'R0_LARGE_MODEL', 'R0_LARGE_MODEL', 'R0_SMALL_MODEL'];
    const from = p.model ? 'the model option of useModel' : order.find((k) => setting(rt, k));
    const model = p.model ?? (from ? setting(rt, from) : undefined);
    let text = '', finish = 'stop', usage, used = model, r0; const calls = [];
    try {
      const b = request(p, model), o = { signal: p.signal };
      if (onText) {
        for await (const c of await clientOf(rt).chat.completions.create({ ...b, stream: true, stream_options: { include_usage: true } }, o)) {
          used = c.model || used; usage = c.usage ?? usage; r0 = c.r0 ?? r0;
          const ch = c.choices[0]; if (!ch) continue;
          finish = ch.finish_reason ?? finish;
          for (const d of ch.delta.tool_calls ?? []) { const t = calls[d.index] ??= { id: '', name: '', arguments: '' }; t.id = d.id ?? t.id; t.name += d.function?.name ?? ''; t.arguments += d.function?.arguments ?? ''; }
          if (ch.delta.content) { text += ch.delta.content; await onText(ch.delta.content); }
        }
      } else {
        const res = await clientOf(rt).chat.completions.create(b, o), ch = res.choices[0];
        text = ch.message.content ?? ''; finish = ch.finish_reason; usage = res.usage; used = res.model; r0 = res.r0;
        for (const t of ch.message.tool_calls ?? []) calls.push({ id: t.id, name: t.function.name, arguments: t.function.arguments });
      }
    } catch (e) {
      if (p.signal?.aborted || e?.name === 'AbortError') throw p.signal?.reason instanceof Error ? p.signal.reason : e;
      throw on(rt, 'R0_ALLOW_FALLBACK') ? e : new R0Refusal(e, { model, from });
    }
    const receipt = r0?.receipt;
    if (receipt) {
      receipts.set(receipt.receiptHash, receipt);
      if (receipts.size > KEEP) receipts.delete(receipts.keys().next().value);
      try { await onReceipt?.(receipt, rt); } catch (e) { rt.logger?.warn?.({ src: 'plugin:r0' }, `onReceipt failed: ${e?.message}`); }
    }
    const u = usageOf(usage);
    if (u) {
      const event = { runtime: rt, source: NAME, provider: NAME, type, model: used, modelName: used, modelLabel: type, tokens: { prompt: u.promptTokens, completion: u.completionTokens, total: u.totalTokens } };
      Promise.resolve(rt.emitEvent?.('MODEL_USED', event)).catch(() => {}); // bookkeeping: never the end of an answer
    }
    const parsed = calls.filter(Boolean).map((c) => { let a = c.arguments; try { a = JSON.parse(a || '{}'); } catch { /* as the model wrote it */ } return { id: c.id, name: c.name, arguments: a }; });
    return { text, toolCalls: parsed, finishReason: FINISH[finish] ?? finish, ...(u ? { usage: u } : {}),
      providerMetadata: { provider: NAME, modelName: used, r0: { verification: r0?.verification, receipt: receipt?.receiptHash } } };
  }

  const handler = (type) => async (rt, p) => {
    const native = !!(p.messages || p.tools || p.toolChoice || p.responseSchema);
    if (p.stream && !p.onStreamChunk) return streamed((onText) => run(rt, type, p, onText), native);
    const res = await run(rt, type, p, p.stream ? (t) => p.onStreamChunk(t) : undefined);
    return native ? res : res.text;
  };
  const types = [...SMALL, ...LARGE];
  return {
    name: NAME, packageName: '@r0computer/eliza',
    description: 'Text models in verified hardware: the enclave is checked and the conversation encrypted in this process, answers have signed receipts',
    autoEnable: { envKeys: ['R0_PRIVATE_KEY', 'R0_PRIVATE_KEY_FILE', 'R0_CREDITS_FILE', 'R0_FREE'] },
    config: Object.fromEntries(KEYS.filter((k) => k !== 'R0_PRIVATE_KEY').map((k) => [k, process.env[k] ?? null])),
    async init(_config, rt) { if (!given) clientOf(rt); }, // wrong settings are an error at the start, not at the first message
    models: Object.fromEntries(types.map((t) => [t, handler(t)])),
    modelMetadata: Object.fromEntries(types.map((t) => [t, { streamable: true, displayModelSettings: SMALL.includes(t) ? ['R0_SMALL_MODEL', 'R0_LARGE_MODEL'] : ['R0_LARGE_MODEL', 'R0_SMALL_MODEL'], displayModelDefault: 'r0, cheapest model' }])),
    /** The last 100 receipts, by hash (providerMetadata.r0.receipt). They hold the conversation. */
    receipts,
    /** Checks a receipt: signatures, conversation, and the record on Base Sepolia. */
    verifyReceipt: (rt, r) => clientOf(rt).receipts.verify(typeof r === 'string' ? receipts.get(r) : r),
  };
}

/** For callers that read the stream themselves. The request starts at once and does not wait for a reader. */
function streamed(start, native) {
  const parts = []; let wake = () => {}, over = false, failure;
  const all = start((t) => { parts.push(t); wake(); }).then((r) => { over = true; wake(); return r; }, (e) => { over = true; failure = e; wake(); throw e; });
  const of = (f) => { const p = all.then(f); p.catch(() => {}); return p; };
  return {
    textStream: (async function* () {
      for (let i = 0; ;) {
        if (i < parts.length) { yield parts[i++]; continue; }
        if (failure) throw failure;
        if (over) return;
        await new Promise((r) => { wake = r; });
      }
    })(),
    text: of((r) => r.text), usage: of((r) => r.usage), finishReason: of((r) => r.finishReason), ...(native ? { toolCalls: of((r) => r.toolCalls) } : {}),
    providerMetadata: { provider: NAME },
  };
}

export const r0Plugin = createR0Plugin();
export default r0Plugin;
