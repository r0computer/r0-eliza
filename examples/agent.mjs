// A small agent on the ElizaOS runtime that thinks on r0 and can look up test ETH on Base Sepolia.
//   npm install @r0computer/eliza @elizaos/core @elizaos/plugin-sql      (Node.js 24 or newer, as ElizaOS 2 needs)
//   R0_FREE=1 node agent.mjs                                 free tier, no wallet
//   R0_PRIVATE_KEY_FILE=wallet.key node agent.mjs            a Base Sepolia test wallet that holds test USDC
import { AgentRuntime, createCharacter, ModelType } from '@elizaos/core';
import sql from '@elizaos/plugin-sql';
import { createR0Plugin, R0Refusal } from '@r0computer/eliza';

const question = process.argv[2] ?? 'How much test ETH does 0x4200000000000000000000000000000000000006 hold on Base Sepolia? One sentence.';
process.env.SECRET_SALT ??= crypto.randomUUID();          // a real agent keeps this value
process.env.PGLITE_DATA_DIR ??= 'memory://';              // and its database

const r0 = createR0Plugin();
const runtime = new AgentRuntime({ character: createCharacter({ name: 'Teller', system: 'You answer questions about Base Sepolia. Use the tool for balances.' }), logLevel: 'error', plugins: [sql, r0] });
await runtime.registerPlugin(sql);
await runtime.initialize();                               // makes the tables and the agent's own entry, then loads r0

const tools = [{ name: 'balance', description: 'Test ETH held by an address on Base Sepolia', parameters: { type: 'object', properties: { address: { type: 'string', description: '0x and 40 hex characters' } }, required: ['address'] } }];
async function balance({ address }) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address ?? '')) return { error: 'address must be 0x and 40 hex characters' };
  const res = await fetch(process.env.R0_RPC ?? 'https://sepolia.base.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] }) });
  return { eth: Number(BigInt((await res.json()).result)) / 1e18 };
}

// r0's refusals (no credits, a model it does not list, a failed check) are one sentence that says what to do: no stack.
process.on('uncaughtException', (e) => { if (!(e instanceof R0Refusal)) throw e; console.error(e.message); process.exit(1); });

const messages = [{ role: 'user', content: question }];
for (let i = 0; i < 4; i++) {
  const a = await runtime.useModel(ModelType.TEXT_LARGE, { system: runtime.character.system, messages, tools });
  if (!a.toolCalls.length) { console.log(a.text); break; }
  messages.push({ role: 'assistant', content: a.text, toolCalls: a.toolCalls });
  for (const c of a.toolCalls) messages.push({ role: 'tool', toolCallId: c.id, content: JSON.stringify(c.name === 'balance' ? await balance(c.arguments) : { error: 'no such tool' }) });
}
for (const hash of r0.receipts.keys()) console.log(`receipt ${hash}: ${(await r0.verifyReceipt(runtime, hash)).ok ? 'checks out' : 'does NOT check out'}`);
process.exit(0);
