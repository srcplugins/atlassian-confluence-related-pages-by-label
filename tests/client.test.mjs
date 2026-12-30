// The client reader's bounds at n and n+1, and the
// envelope's. Values come from the spec's limits (25 results, 50 labels) and Confluence's ID form.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { readRelated } = await import('../src/client.ts');

const page = {
  id: '203',
  title: 'P3',
  url: 'https://confluence.example/wiki/spaces/KB/pages/203',
  space: 'Knowledge base',
  shared: 3,
  updated: '2026-11-01T10:00:00.000Z',
};
const value = (pages, more = {}) => ({
  state: 'list',
  pages,
  scanned: pages.length,
  scanBound: false,
  labelBound: false,
  skipped: false,
  ...more,
});
const read = (v) => readRelated({ ok: true, value: v });
const accepts = (change) =>
  assert.deepEqual(read(value([{ ...page, ...change }])).pages[0], { ...page, ...change });
const refuses = (change) =>
  assert.throws(
    () => read(value([{ ...page, ...change }])),
    /Invalid response/,
    JSON.stringify(change).slice(0, 80),
  );

test('a result row is read at each bound and refused one past it', () => {
  accepts({ id: '9'.repeat(20) });
  refuses({ id: '9'.repeat(21) });
  refuses({ id: '0203' });
  accepts({ title: 't'.repeat(1000) });
  refuses({ title: 't'.repeat(1001) });
  accepts({ url: `https://${'u'.repeat(1992)}` });
  refuses({ url: `https://${'u'.repeat(1993)}` });
  refuses({ url: 'http://confluence.example/wiki/x' });
  accepts({ space: 's'.repeat(1000) });
  refuses({ space: 's'.repeat(1001) });
  accepts({ shared: 1 });
  accepts({ shared: 50 });
  refuses({ shared: 51 });
  refuses({ shared: 0 });
  refuses({ shared: '3' });
  refuses({ updated: '2026-11-01T10:00:00.000Z'.padEnd(41, ' ') });
  // No update time or space name: the row shows without them.
  accepts({ updated: null });
  accepts({ space: '' });
  refuses({ updated: undefined });
});

test('a list is read with up to 25 rows, both flags as booleans, and nothing extra', () => {
  assert.equal(read(value(Array.from({ length: 25 }, () => page))).pages.length, 25);
  assert.throws(() => read(value(Array.from({ length: 26 }, () => page))), /Invalid response/);
  assert.deepEqual(read(value([page], { scanBound: true })), value([page], { scanBound: true }));
  assert.deepEqual(read(value([page], { labelBound: true })), value([page], { labelBound: true }));
  assert.deepEqual(read(value([page], { skipped: true })), value([page], { skipped: true }));
  assert.equal(read(value([page], { scanned: 250 })).scanned, 250);
  for (const more of [
    { labelBound: 'yes' },
    { labelBound: undefined },
    { scanBound: 1 },
    { skipped: undefined },
    { scanned: 251 },
    { scanned: -1 },
    { scanned: '50' },
  ])
    assert.throws(() => read(value([page], more)), /Invalid response/, JSON.stringify(more));
  // A list-shaped value under another state is not a list.
  assert.throws(() => read(value([page], { state: 'done' })), /Invalid response/);
  // Fields the UI doesn't show never pass through.
  assert.deepEqual(read(value([{ ...page, secret: 'x' }], { secret: 'y' })), value([page]));
  assert.deepEqual(read({ state: 'no-labels', pages: [page] }), { state: 'no-labels' });
});

test("a resolver's error text is shown up to 500 characters, and nothing longer", () => {
  assert.throws(() => readRelated({ ok: false, error: 'e'.repeat(500) }), {
    message: 'e'.repeat(500),
  });
  assert.throws(
    () => readRelated({ ok: false, error: 'e'.repeat(501) }),
    /^Error: Invalid response$/,
  );
});
