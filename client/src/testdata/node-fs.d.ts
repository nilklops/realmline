// The minimal node:fs typing the tests use (avoids adding @types/node).
declare module 'node:fs' {
  export function readFileSync(path: string | URL): Uint8Array & { buffer: ArrayBuffer; byteOffset: number; byteLength: number };
  export function readFileSync(path: string | URL, encoding: 'utf8'): string;
  export function writeFileSync(path: string | URL, data: string): void;
  export function readdirSync(path: string | URL, options: { recursive: true }): string[];
  export function mkdirSync(path: string | URL, options?: { recursive?: boolean }): void;
}
