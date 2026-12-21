import type { IAgentRuntime, Plugin } from '@elizaos/core';
import type { R0, R0Options, Receipt } from '@r0computer/sdk';
export { R0Error } from '@r0computer/sdk';
export type { Receipt } from '@r0computer/sdk';
/** What a failed request throws. It does not make ElizaOS try the next model plugin. */
export declare class R0Refusal extends Error { readonly type: string; readonly reason: unknown }
export interface R0Plugin extends Plugin {
  /** The last 100 receipts, by hash. They hold the conversation: keep them private. */
  readonly receipts: Map<string, Receipt>;
  verifyReceipt(runtime: IAgentRuntime, receipt: Receipt | string): ReturnType<R0['receipts']['verify']>;
}
export interface R0PluginOptions { /** Gets every receipt. */ onReceipt?(receipt: Receipt, runtime: IAgentRuntime): void | Promise<void>; /** Another r0 client than the one from the settings. */ client?: R0 }
export declare function createR0Plugin(options?: R0PluginOptions): R0Plugin;
export declare function clientOptions(runtime: Pick<IAgentRuntime, 'getSetting'>): R0Options;
export declare const r0Plugin: R0Plugin;
export default r0Plugin;
