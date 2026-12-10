// The minimal process typing the tests use (avoids adding @types/node).
declare const process: { env: Record<string, string | undefined> };
