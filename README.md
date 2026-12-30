# @r0computer/eliza

A model provider for ElizaOS. Your agent's text models run in verified hardware: before a conversation leaves the
agent's process, the hardware report of the model's enclave and r0's public key log are checked, and the conversation is
encrypted to that enclave. If a check fails, nothing is sent. Every answer has a signed receipt.

Status: test network. Payment uses test USDC on Base Sepolia, which has no value.

## Install

```sh
npm install @r0computer/eliza
```

Node.js 24 or newer and ElizaOS 2 (`@elizaos/core` 2 needs Node.js 24; check with `node -v` before installing). On
Node.js 22, npm quietly installs old releases instead: `@r0computer/eliza` 0.1.11 (with an old SDK) and the old
database plugin (`@elizaos/plugin-sql` 1.x), and the agent stops at the start with "getAgentsByIds is not a function".
If `npm ls @r0computer/eliza` shows 0.1.11, switch to Node.js 24 and run `npm install @r0computer/eliza@latest`.
Add the plugin to your character and choose how to pay:

```json
{
  "name": "Teller",
  "plugins": ["@elizaos/plugin-sql", "@r0computer/eliza"],
  "settings": { "secrets": { "R0_PRIVATE_KEY_FILE": "~/.r0/test-wallet.key" } }
}
```

Or in code: `await runtime.registerPlugin(r0Plugin)`, with `import { r0Plugin } from '@r0computer/eliza'`.

## Settings

In the character's settings or the environment. One of the first three is needed.

| Setting | Meaning |
|---|---|
| `R0_PRIVATE_KEY_FILE` | A file with the key of a Base Sepolia **test** wallet that holds test USDC. It buys 100 credits (0.10 test USDC) when they run out. `R0_PRIVATE_KEY` takes the key itself. |
| `R0_CODE` | A credit code from r0 (`r0c-...`), claimed once; the credits are ordinary blind credits r0 cannot link to the code. |
| `R0_CREDITS_FILE` | Where unspent credits are kept. Without a wallet key, only these are spent. |
| `R0_FREE` | `1`: the free tier, a few requests a day. An agent uses them up quickly. |
| `R0_SMALL_MODEL`, `R0_LARGE_MODEL` | Model ids for ElizaOS's small and large text models (the list: https://app.r0.computer/api/v1/models). Default: the cheapest model. An id r0 does not list stops the call with that id, this setting's name and the closest listed ids. |
| `R0_STRICT` | `1`: refuse when a check only warns, too. |
| `R0_RELAY_URL` | Send through someone else's relay. |
| `R0_ALLOW_FALLBACK` | `1`: let ElizaOS try another model plugin when r0 fails. See below. |

## Privacy: read this

- **No silent fallback.** When a model provider fails, ElizaOS hands the same request to the next model plugin. That one
  would get the conversation without r0's protection. This plugin's errors stop that. `R0_ALLOW_FALLBACK=1` turns
  ElizaOS's behaviour back on.
- **Embeddings are not covered.** r0 has text models only here. ElizaOS makes embeddings of messages and documents with
  whichever plugin offers them, and that provider reads the text. Use one that runs on your own machine.
- **Your agent keeps its own records.** ElizaOS writes conversations and model calls to the agent's database.
- Connectors (Discord, Telegram and others) and other plugins see what passes through them.

## Receipts

```js
import { createR0Plugin } from '@r0computer/eliza';
const r0 = createR0Plugin({ onReceipt: (receipt, runtime) => { /* store it */ } });
```

`r0.receipts` holds the last 100 by hash; `await r0.verifyReceipt(runtime, hash)` checks one. With native results, the
hash is in `providerMetadata.r0.receipt`. Receipts contain the conversation: keep them private.

## Limits

- Tool calls and JSON answers are new, and not every model handles them well. On 2026-12-25 the example agent below ran
  from a clean folder on a live model in a verified enclave (ElizaOS 2.0.5, Node.js 24): one tool call, a correct answer,
  and both receipts checked out. The automatic tests use a simulated enclave.
- Images are sent if the model reads them; other files are refused. Such messages get no receipt.
- `topK`, `minP`, `repetitionPenalty` and grammars are not passed on.
- A hardware check shows which code and chip run the model. It does not make the answer correct.

## Example agent

[examples/agent.mjs](https://github.com/r0computer/r0-eliza/blob/main/examples/agent.mjs) answers a question about Base
Sepolia with a tool and checks its receipts.

## Tests

`npm install`, then `node --test --test-force-exit test/*.test.mjs`; with an r0 gateway: `R0_TEST_API=<address>/api`
before it.

Full guide: https://docs.r0.computer/agents.html

## Licence

Apache-2.0
