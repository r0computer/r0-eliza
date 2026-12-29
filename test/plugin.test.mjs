// With the real ElizaOS runtime. With an r0 gateway in demo mode: R0_TEST_API=<address>/api node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { AgentRuntime, ModelType, createCharacter, isModelProviderFallbackError } from '@elizaos/core';
import { R0 } from '@r0computer/sdk';
import { createR0Plugin, clientOptions, toMessages, R0Error, R0Refusal } from '../src/index.mjs';

// R0_TEST_CODE (optional): a credit code with a few uses (tools/make-code.sh 20 --uses 3 on the r0 server; one use per client the tests make) pays the live
// calls, so a run against r0 itself does not use up that address's free credits.
const api = process.env.R0_TEST_API, live = { skip: !api, timeout: 40_000 };
const pay = process.env.R0_TEST_CODE ? { R0_CODE: process.env.R0_TEST_CODE, R0_CREDITS_FILE: path.join(os.tmpdir(), `r0-eliza-test-${process.pid}.json`) } : { R0_FREE: '1' };
const receipt = { receiptHash: '0x' + '1f'.repeat(32), content: { answer: 'Four.' } }, r0 = { verification: { state: 'verified', provider: 'p' }, receipt };
/** A client that answers with `create`, and what it was asked. */
const fake = (create) => { const seen = []; return { seen, client: { chat: { completions: { create: async (b, o) => { seen.push(b); return create ? create(b, o) : { model: 'm/one', choices: [{ message: { content: 'Four.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 }, r0 }; } } } } }; };
/** The runtime writes a log of each model call to its database; here it goes nowhere. */
const adapter = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : async () => []) });
async function agent(plugin, others = [], settings = {}) {
  const rt = new AgentRuntime({ character: createCharacter({ name: 'T', settings }), logLevel: 'fatal', adapter });
  for (const p of [plugin, ...others]) await rt.registerPlugin(p);
  return rt;
}

test('settings: one way to pay, never repeated in an error', () => {
  const rt = (o) => ({ getSetting: (k) => o[k] ?? null });
  assert.deepEqual(clientOptions(rt({ R0_FREE: '1' })), { free: true }); assert.deepEqual(clientOptions(rt({ R0_CREDITS_FILE: '/c' })), { credits: true, creditsFile: '/c' });
  for (const o of [clientOptions(rt({ R0_PRIVATE_KEY: 'ab'.repeat(32), R0_STRICT: 'true' })), { free: true }]) new R0(o);
  assert.deepEqual(clientOptions(rt({ R0_CODE: 'r0c-ABCDEFGHJKMNPQRSTVWXYZ2345' })), { code: 'r0c-ABCDEFGHJKMNPQRSTVWXYZ2345' }); new R0({ code: 'r0c-ABCDEFGHJKMNPQRSTVWXYZ2345', creditsFile: false });
  assert.throws(() => clientOptions(rt({ R0_CODE: 'r0c-ABCDEFGHJKMNPQRSTVWXYZ2345', R0_FREE: '1' })), /only one/);
  assert.throws(() => clientOptions(rt({})), /R0_PRIVATE_KEY_FILE/); assert.throws(() => clientOptions(rt({ R0_FREE: '1', R0_PRIVATE_KEY: 'SECRET' })), (e) => !e.message.includes('SECRET'));
});
test('a real answer through the runtime, plain and streamed, with receipts that check out', live, async () => {
  const got = [], plugin = createR0Plugin({ onReceipt: (r) => { got.push(r); } }), rt = await agent(plugin, [], { ...pay, R0_API: api });
  const text = await rt.useModel(ModelType.TEXT_LARGE, { prompt: 'Say hello' }); assert.equal(typeof text, 'string'); assert.ok(text.length > 5);
  let s = ''; const t2 = await rt.useModel(ModelType.TEXT_SMALL, { prompt: 'Say hello', stream: true, onStreamChunk: (c) => { s += c; } });
  assert.equal(s, t2); assert.equal(got.length, 2); assert.equal(got[1].content.answer, t2);
  for (const r of got) assert.equal((await plugin.verifyReceipt(rt, r.receiptHash)).ok, true);
});
test('every text model of ElizaOS is there; sizes have their own model; bookkeeping is told', async () => {
  const f = fake(), rt = await agent(createR0Plugin(f), [], { R0_SMALL_MODEL: 'a/small', R0_LARGE_MODEL: 'a/large' }), used = [];
  rt.registerEvent('MODEL_USED', async (e) => { used.push(e); });
  await rt.useModel(ModelType.TEXT_SMALL, { prompt: 'x' }); await rt.useModel(ModelType.TEXT_LARGE, { prompt: 'x' });
  assert.deepEqual(f.seen.map((b) => b.model), ['a/small', 'a/large']); await new Promise((r) => setTimeout(r, 20)); assert.equal(used[0].tokens.total, 3); assert.equal(used[0].provider, 'r0');
  for (const t of ['TEXT_NANO', 'TEXT_MEDIUM', 'TEXT_MEGA', 'RESPONSE_HANDLER', 'ACTION_PLANNER', 'REASONING_SMALL', 'REASONING_LARGE', 'TEXT_COMPLETION']) assert.equal(await rt.useModel(t, { prompt: 'x' }), 'Four.');
});
test('a request that r0 refuses or cannot answer never reaches another model plugin', async () => {
  const errors = [['not sent: failed checks: Chip signature', 'r0_verification_failed', 503], ['not sent: failed checks: report timed out', 'r0_verification_failed', 503], ['fetch failed', 'r0_error', 502], ['r0 is busy: too many requests', 'r0_error', 429], ['gateway timeout', 'r0_error', 504], ['the answer ended early', 'r0_error']];
  for (const stream of [false, true]) for (const [m, t, st] of errors) {
    const e = new R0Error(m, t, st), f = fake(async () => { if (!stream) throw e; return (async function* () { throw e; })(); });
    let leaked = 0; const other = { name: 'other', description: '', models: { [ModelType.TEXT_LARGE]: async () => { leaked++; return 'leak'; }, [ModelType.TEXT_SMALL]: async () => { leaked++; return 'leak'; } } };
    const rt = await agent(createR0Plugin(f), [other]);
    for (const type of [ModelType.TEXT_LARGE, ModelType.TEXT_SMALL]) await assert.rejects(rt.useModel(type, { prompt: 'x', ...(stream ? { stream, onStreamChunk: () => {} } : {}) }), (x) => { assert.equal(isModelProviderFallbackError(x, type), false); return /^r0 (sent nothing|did not answer)/.test(x.message); });
    assert.equal(leaked, 0, m);
    if (!stream && st) { const open = await agent(createR0Plugin(f), [other], { R0_ALLOW_FALLBACK: '1' }); assert.equal(await open.useModel(ModelType.TEXT_LARGE, { prompt: 'x' }), 'leak'); }
  }
  const fr = new R0Refusal(new R0Error("Today's free credits are used up. They reset at 00:00 UTC. You can also use a code or buy credits. Nothing was sent. To go on now, pass the `code` option (a credit code, r0c-...) or a Base Sepolia test `privateKey` instead of `free: true`: https://docs.r0.computer/build.html#options", 'r0_error', 429));
  assert.match(fr.message, /^r0 did not answer: Today's free credits are used up\..*Nothing was sent\. To go on now, add R0_CODE .*R0_PRIVATE_KEY_FILE .*agents\.html#elizaos$/); assert.ok(!fr.message.includes('privateKey')); // NIGHT-4a
  const r = new R0Refusal(new R0Error('not sent: failed checks: Chip signature', 'r0_verification_failed', 503)); assert.match(r.message, /Chip signature/); assert.equal(r.reason.status, 503);
});
test('tools: definitions and choice go out, calls come back, plain and streamed', async () => {
  const call = { index: 0, id: 'c1', type: 'function', function: { name: 'add', arguments: '{"a":1' } };
  const f = fake(async (b) => (b.stream ? (async function* () { yield { model: 'm', choices: [{ delta: { tool_calls: [call] }, finish_reason: null }] }; yield { model: 'm', choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '}' } }] }, finish_reason: 'tool_calls' }], r0 }; yield { model: 'm', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }; })()
    : { model: 'm', choices: [{ message: { content: null, tool_calls: [{ ...call, function: { name: 'add', arguments: '{"a":1}' } }] }, finish_reason: 'tool_calls' }], r0 }));
  const rt = await agent(createR0Plugin(f)), p = { messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'add', description: 'adds', parameters: { type: 'object' } }], toolChoice: { type: 'tool', name: 'add' } };
  for (const extra of [{}, { stream: true, onStreamChunk: () => {} }]) { const r = await rt.useModel(ModelType.TEXT_LARGE, { ...p, ...extra }); assert.deepEqual(r.toolCalls, [{ id: 'c1', name: 'add', arguments: { a: 1 } }]); assert.equal(r.finishReason, 'tool-calls'); assert.equal(r.providerMetadata.r0.receipt, receipt.receiptHash); }
  assert.deepEqual(f.seen[0].tool_choice, { type: 'function', function: { name: 'add' } }); assert.equal(f.seen[0].tools[0].function.name, 'add');
});
test('messages: one system message first, no two of a role in a row, tool results with their calls', () => {
  const m = toMessages({ system: 'S', messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'a' }, { role: 'user', content: [{ type: 'text', text: 'b' }] }, { role: 'system', content: 'T' }, { role: 'assistant', content: 'c', toolCalls: [{ id: '1', name: 'f', arguments: { x: 1 } }] }, { role: 'tool', toolCallId: '1', content: 'r' }, { role: 'tool', toolCallId: 'lost', content: 'q' }, { role: 'user', content: 'd' }] });
  assert.deepEqual(m, [{ role: 'system', content: 'S\n\nT' }, { role: 'user', content: 'a\n\nb' }, { role: 'assistant', content: 'c', tool_calls: [{ id: '1', type: 'function', function: { name: 'f', arguments: '{"x":1}' } }] }, { role: 'tool', tool_call_id: '1', content: 'r' }, { role: 'user', content: '[tool result]\nq\n\nd' }]);
  const i = toMessages({ prompt: 'p', attachments: [{ mediaType: 'image/png', data: new Uint8Array([1]) }] }); assert.deepEqual(i[0].content, [{ type: 'text', text: 'p' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AQ==' } }]);
  assert.throws(() => toMessages({ prompt: 'p', attachments: [{ mediaType: 'image/png', data: 'https://x/y.png' }] }), R0Error); assert.throws(() => toMessages({ prompt: 'p', attachments: [{ mediaType: 'video/mp4', data: 'x' }] }), R0Error);
});
test('a caller that reads the stream itself gets it; a stopped request stays a stop', async () => {
  const f = fake(async () => (async function* () { yield { model: 'm', choices: [{ delta: { content: 'Fo' }, finish_reason: null }] }; yield { model: 'm', choices: [{ delta: { content: 'ur.' }, finish_reason: 'stop' }], r0 }; })());
  const rt = await agent(createR0Plugin(f)), s = await rt.useModel(ModelType.TEXT_LARGE, { prompt: 'x', stream: true });
  let t = ''; if (typeof s === 'string') t = s; else for await (const c of s.textStream) t += c; assert.equal(t, 'Four.');
  const ac = new AbortController(), w = fake((_b, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(o.signal.reason)))), rt2 = await agent(createR0Plugin(w));
  setTimeout(() => ac.abort(), 30); await assert.rejects(rt2.useModel(ModelType.TEXT_LARGE, { prompt: 'x', signal: ac.signal }), (e) => e.name === 'AbortError');
});
test('NIGHT-4ag: a model id r0 does not list is named with the setting it came from', async () => {
  const nf = () => { throw new R0Error('r0 does not list that model now: r0 lists only models whose enclave passed its attestation check. See GET /v1/models (r0.models.list() in the SDK). Did you mean Qwen/Qwen3.6-35B-A3B-FP8?', 'invalid_request_error', 404, 'model_not_found'); };
  const { client } = fake(nf), rt = await agent(createR0Plugin({ client }), [], { R0_FREE: '1', R0_LARGE_MODEL: 'Qwen3.6-35B' });
  for (const type of [ModelType.TEXT_LARGE, ModelType.TEXT_SMALL]) await assert.rejects(rt.useModel(type, { prompt: 'x' }), (x) => { assert.match(x.message, /^r0 did not answer: r0 does not list the model "Qwen3\.6-35B" \(from R0_LARGE_MODEL\) now: .* Did you mean Qwen\/Qwen3\.6-35B-A3B-FP8\?$/); return true; });
  const rt2 = await agent(createR0Plugin({ client }), [], { R0_FREE: '1', R0_LARGE_MODEL: 'a', R0_SMALL_MODEL: 'b' });
  await assert.rejects(rt2.useModel(ModelType.TEXT_SMALL, { prompt: 'x' }), /model "b" \(from R0_SMALL_MODEL\)/);
  await assert.rejects(rt2.useModel(ModelType.TEXT_SMALL, { prompt: 'x', model: 'c' }), /model "c" \(from the model option of useModel\)/);
  const other = new R0Refusal(new R0Error('r0 does not list that model now', 'invalid_request_error', 404, 'model_not_found')); assert.match(other.message, /that model/); // no id known: as it was
});
