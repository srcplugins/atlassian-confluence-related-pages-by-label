// Regression tests for defects found by review: each failed
// before its fix. Each says which sentence of the spec or which invariant it holds the code to.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { confluenceContract } from './support/confluence-contract.mjs';
import { mount } from './support/macro-harness.mjs';
import { context, development, labels, page, search } from './support/related-fixture.mjs';
const { registerResolvers: register } = await import('../src/resolvers.ts');
const { readRelated } = await import('../src/client.ts');
const view = async (extension, ...responses) => {
  const sdk = confluenceContract(...responses);
  const result = await register({ ...sdk, appContext: () => development }).related({
    context: context(extension),
  });
  return { result, sdk };
};
const when = '2026-11-05T10:00:00.000Z';
const scanNote = 'Ranked among the 250 most recently updated pages that share a label.';
const labelNote = "Matched on 50 of this page's labels.";

// Spec, Behavior and limits: "At the scan bound ... the list shows the best of the 250 scanned
// and [the note]". Invariant: when the ranking isn't over all matching pages the macro says so.
// When none of the 250 scanned can be listed (live docs, which `type = page` returns and the app
// skips), the macro must neither claim that no other page shares the labels nor drop the note.
test('an empty list at the scan bound keeps the scan note and claims no absence', async () => {
  const next = (n) => `/rest/api/content/search?cursor=c${n}`;
  const liveDocs = (n) =>
    Array.from({ length: 50 }, (_, i) =>
      page(`${7000 + n * 50 + i}`, 'Live', ['a'], when, { subtype: 'live' }),
    );
  const { result } = await view(
    {},
    labels('a'),
    ...[0, 1, 2, 3, 4].map((n) => search(liveDocs(n), next(n + 1))),
  );
  // The resolver's answer is honest: nothing listed, scan incomplete.
  assert.deepEqual(result, {
    ok: true,
    value: {
      state: 'list',
      pages: [],
      scanned: 250,
      scanBound: true,
      labelBound: false,
      skipped: false,
    },
  });
  const ui = await mount({ answer: () => result });
  const shown = ui.shown();
  assert.deepEqual(
    { message: shown.message, notes: shown.notes },
    { message: 'No related pages to list.', notes: [scanNote] },
  );
});

// The same for the label bound: with 60 labels only the first 50 by name were searched, so the
// macro can't say that no other page shares "this page's labels".
test('an empty list past the label bound keeps the label note and claims no absence', async () => {
  const names = Array.from({ length: 60 }, (_, i) => `l${String(i).padStart(2, '0')}`);
  const { result } = await view({}, labels(...names), search([]));
  assert.deepEqual(result.value, {
    state: 'list',
    pages: [],
    scanned: 0,
    scanBound: false,
    labelBound: true,
    skipped: false,
  });
  const ui = await mount({ answer: () => result });
  assert.deepEqual(
    { message: ui.shown().message, notes: ui.shown().notes },
    { message: 'No related pages to list.', notes: [labelNote] },
  );
});

// Server and client validation must agree: the client reader refuses a URL over 2,000
// characters, and one such row would turn the whole macro into "Confluence returned an
// unexpected answer." A Confluence title holds 255 characters, and a non-Latin one
// percent-encodes to 9 characters each in `_links.webui` (assumed from Confluence's page URLs,
// not measured here): 255 x 9 = 2,295.
test('one result with a long non-Latin title still leaves a list the client reads', async () => {
  const title = '関'.repeat(255);
  const webui = `/spaces/KB/pages/201/${encodeURIComponent(title)}`;
  assert.ok(webui.length > 2000);
  const { result } = await view(
    {},
    labels('a'),
    search([
      page('201', title, ['a'], when, { _links: { webui } }),
      page('202', 'Short', ['a'], when),
    ]),
  );
  assert.equal(result.ok, true);
  assert.equal(result.value.pages.length, 2);
  assert.doesNotThrow(() => readRelated(result), 'what the resolver answers, the client must read');
});

// Spec, How a view is read: "`metadata.labels` expands up to 200 labels per result; a result with
// more counts from those." A page the search matched whose shared labels sit past the 200 is
// would be counted 0 and dropped as if search were lagging. The search matched it on a label, so
// it is listed with at least 1. The truncated shape (limit, size and a next link inside
// `metadata.labels`) is Confluence's usual collection shape, assumed here, not measured.
test('a result whose label expansion is cut at 200 is still listed', async () => {
  const first200 = Array.from({ length: 200 }, (_, i) => `aaa-${String(i).padStart(3, '0')}`);
  const truncated = page('201', 'Tagged with everything', first200, when);
  Object.assign(truncated.metadata.labels, {
    start: 0,
    limit: 200,
    size: 200,
    _links: { next: '/rest/api/content/201/label?start=200' },
  });
  const { result } = await view({}, labels('zebra'), search([truncated]));
  assert.deepEqual(
    result.value.pages.map((p) => [p.id, p.shared]),
    [['201', 1]],
  );
});

// Spec, Features 2 and Verified APIs: "Maximum results: 5, 10 (default), 15, 20 or 25", values
// "stored as strings", "any other invalid value fails the view". `Number()` also accepts other
// spellings of those numbers.
test('a maximum that is not one of the five stored strings is refused', async () => {
  for (const max of ['0x19', '1e1', ' 10 ', '10.0', '+5', '0b101']) {
    const { result, sdk } = await view({ config: { max } });
    assert.deepEqual(
      result,
      { ok: false, error: "This macro's settings aren't valid. Edit the macro to fix them." },
      JSON.stringify(max),
    );
    assert.equal(sdk.calls.length, 0);
  }
});

// A next link that repeats the cursor it was reached with can't advance. Following it would send
// the same search five times and report the scan bound, as if 250 pages had been ranked.
test('a next link that repeats its cursor fails the view after the second search', async () => {
  const same = '/rest/api/content/search?cursor=same';
  const one = [page('201', 'Only', ['a'], when)];
  const sdk = confluenceContract(labels('a'), ...[0, 1, 2, 3, 4].map(() => search(one, same)));
  const result = await register({ ...sdk, appContext: () => development }).related({
    context: context(),
  });
  assert.deepEqual(result, { ok: false, error: 'Confluence returned invalid search results.' });
  assert.equal(sdk.calls.length, 3);
});
