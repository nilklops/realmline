// The minimal node:crypto typing the tests use (avoids adding @types/node).
declare module 'node:crypto' {
  export function createHash(algorithm: 'sha256'): {
    update(data: Uint8Array | string): { digest(encoding: 'hex'): string };
  };
}
