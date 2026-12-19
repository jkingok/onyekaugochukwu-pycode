// isomorphic-git uses Node's Buffer; browsers don't have one.
import { Buffer } from 'buffer';
(globalThis as any).Buffer ??= Buffer;
export {};
