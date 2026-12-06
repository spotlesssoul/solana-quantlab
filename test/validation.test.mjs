// Pool-address validation tests — security regression for the cache-path
// traversal finding (Safira audit, 6 Dec 2026): a pool address flows into
// a filesystem path (data/ohlcv/<address>-<timeframe>.json), so anything
// that is not a Solana base58 address (32–44 chars) must be rejected at
// every input boundary AND at the cache layer — never silently sanitised.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidPoolAddress, assertValidPoolAddress } from '../lib/validate.mjs';
import { loadCachedOhlcv } from '../lib/ohlcv-cache.mjs';

// Real pool addresses from the universe (44 chars each).
const FARTCOIN = 'Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw';
const SIDEEYE = '6Xhh3t7xgM21y1qF2cGDg4puunARpTAp6ezowiekE4uz';

test('valid Solana base58 pool addresses are accepted', () => {
  assert.equal(isValidPoolAddress(FARTCOIN), true);
  assert.equal(isValidPoolAddress(SIDEEYE), true);
  assert.equal(isValidPoolAddress('A'.repeat(32)), true); // shortest valid length
  assert.doesNotThrow(() => assertValidPoolAddress(FARTCOIN));
});

test('traversal and malformed addresses are rejected', () => {
  const bad = [
    '../etc/passwd',
    '../../etc/passwd',
    `${FARTCOIN}/../../etc/passwd`,
    '..\\..\\windows',
    '',
    'short',
    'A'.repeat(31), // too short
    'A'.repeat(45), // too long
    `0OIl${'A'.repeat(40)}`, // base58 excludes 0, O, I, l
    `${FARTCOIN} `, // trailing space
    `${FARTCOIN}/..`,
    `${FARTCOIN}\n`,
  ];
  for (const address of bad) {
    assert.equal(isValidPoolAddress(address), false, `should reject: ${JSON.stringify(address)}`);
    assert.throws(() => assertValidPoolAddress(address), /invalid pool address/);
  }
});

test('cache layer rejects a traversal address before touching the filesystem', () => {
  assert.throws(() => loadCachedOhlcv('../../etc/passwd', 'hour'), /invalid pool address/);
  assert.throws(() => loadCachedOhlcv('../x', 'hour'), /invalid pool address/);
  // A valid address with no cache file returns null (no throw, no read outside data/ohlcv).
  assert.equal(loadCachedOhlcv(FARTCOIN, 'minute'), null);
});
