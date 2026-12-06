// Input validation for user-supplied identifiers.
// A Solana pool address is base58 (alphabet excludes 0, O, I, l), 32-44
// chars. A pool address flows into a filesystem path
// (data/ohlcv/<address>-<timeframe>.json), so anything outside base58 —
// including "../" — must be REJECTED with a clear error, never silently
// sanitised (sanitising would map distinct inputs onto the same file).
export const POOL_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidPoolAddress(address) {
  return typeof address === 'string' && POOL_ADDRESS_RE.test(address);
}

export function assertValidPoolAddress(address) {
  if (!isValidPoolAddress(address)) {
    throw new Error(`invalid pool address '${String(address).slice(0, 60)}' — expected a Solana base58 address (32–44 chars)`);
  }
}
