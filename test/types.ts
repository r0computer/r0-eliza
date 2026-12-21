import type { Plugin } from '@elizaos/core';
import r0Plugin, { createR0Plugin } from '@r0computer/eliza';
export const plugins: Plugin[] = [r0Plugin, createR0Plugin({ onReceipt: (r) => { r.receiptHash; } })];
// @ts-expect-error a wrong option is refused
createR0Plugin({ onReciept: () => {} });
