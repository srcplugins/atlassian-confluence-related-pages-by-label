import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confluenceContract } from './support/confluence-contract.mjs';
import { assertEnvelopeReader, assertResolversCalled } from './support/contracts.mjs';
const { registerResolvers: register } = await import('../src/resolvers.ts');
const { readRelated } = await import('../src/client.ts');
// A development installation without a license object; tests/license.test.mjs covers every state.
const development = { environmentType: 'DEVELOPMENT' };
const registerResolvers = (sdk) => register({ ...sdk, appContext: () => development });

// The spec's acceptance fixture: host H (100) in space KB with labels a, b, c.
const base = 'https://confluence.example/wiki';
const context = (extension = {}) => ({
  accountId: 'synthetic-user',
  extension: {
    type: 'macro',
    isEditing: false,
    content: { id: '100', type: 'page' },
    space: { id: '7', key: 'KB' },
    ...extension,
  },
});
const labels = (...names) => ({
  expect: { path: /^\/wiki\/api\/v2\/pages\/100\/labels\?/ },
  body: {
    results: names.map((name, i) => ({ id: `${i + 1}`, prefix: 'global', name })),
    _links: {},
  },
});
const page = (id, title, names, when, space = 'Knowledge base') => ({
  id,
  type: 'page',
  status: 'current',
  title,
  metadata: {
    labels: {
      results: names.map((n) =>
        n.includes(':')
          ? { prefix: n.split(':')[0], name: n.split(':')[1] }
          : { prefix: 'global', name: n },
      ),
    },
  },
  space: { key: 'KB', name: space },
  history: { lastUpdated: { when } },
  _links: { webui: `/spaces/KB/pages/${id}` },
});
const search = (results, next) => ({
  expect: { path: /^\/wiki\/rest\/api\/content\/search\?/ },
  body: { results, size: results.length, _links: { base, ...(next ? { next } : {}) } },
});
const searchParams = (call) => new URL(call.path, 'https://x').searchParams;
const list = (pages, more = {}) => ({
  ok: true,
  value: {
    state: 'list',
    pages,
    scanned: 0,
    scanBound: false,
    labelBound: false,
    skipped: false,
    ...more,
  },
});
const shown = (id, title, shared, updated, space = 'Knowledge base') => ({
  id,
  title,
  url: `${base}/spaces/KB/pages/${id}`,
  space,
  shared,
  updated,
});

const P3 = page('203', 'P3', ['a', 'b', 'c'], '2026-11-01T10:00:00.000Z');
const P2 = page('202', 'P2', ['a', 'b'], '2026-11-03T10:00:00.000Z');
const P2old = page('201', 'P2-old', ['a', 'b'], '2026-10-01T10:00:00.000Z');
const P1 = page('204', 'P1', ['c', 'my:a'], '2026-11-04T10:00:00.000Z');

test('ranks by shared labels, then latest update, reading labels and one search as the viewer', async () => {
  // Search order (newest first) differs from the expected rank.
  const sdk = confluenceContract(labels('a', 'b', 'c'), search([P1, P2, P3, P2old]));
  const result = await registerResolvers(sdk).related({ context: context() });
  assert.deepEqual(
    result,
    list(
      [
        shown('203', 'P3', 3, '2026-11-01T10:00:00.000Z'),
        shown('202', 'P2', 2, '2026-11-03T10:00:00.000Z'),
        shown('201', 'P2-old', 2, '2026-10-01T10:00:00.000Z'),
        // P1's private my:a neither matches nor counts.
        shown('204', 'P1', 1, '2026-11-04T10:00:00.000Z'),
      ],
      { scanned: 4 },
    ),
  );
  assert.equal(sdk.calls.length, 2);
  for (const call of sdk.calls) {
    assert.equal(call.actor, 'asUser');
    assert.equal(call.method, 'GET');
  }
  assert.equal(sdk.calls[0].path, '/wiki/api/v2/pages/100/labels?prefix=global&limit=250');
  const params = searchParams(sdk.calls[1]);
  assert.equal(
    params.get('cql'),
    'type = page AND label IN ("a", "b", "c") AND id != 100 AND space = "KB" ORDER BY lastmodified DESC',
  );
  assert.equal(params.get('limit'), '50');
  assert.equal(params.get('expand'), 'metadata.labels,space,history.lastUpdated');
  assert.equal(params.get('cursor'), null);
  sdk.assertDrained();
});

test('All spaces drops the space clause; ignored labels neither match nor count', async () => {
  const X2 = page('301', 'X2', ['a', 'b'], '2026-11-02T10:00:00.000Z', 'Other space');
  const sdk = confluenceContract(labels('a', 'b', 'c'), search([P1, P2, X2, P3, P2old]));
  const result = await registerResolvers(sdk).related({
    context: context({ config: { space: 'all', ignore: 'A, zzz' } }),
  });
  // Ignoring a: P3 shares b, c; P2, X2, P2-old and P1 share one each, newest first.
  assert.deepEqual(
    result,
    list(
      [
        shown('203', 'P3', 2, '2026-11-01T10:00:00.000Z'),
        shown('204', 'P1', 1, '2026-11-04T10:00:00.000Z'),
        shown('202', 'P2', 1, '2026-11-03T10:00:00.000Z'),
        shown('301', 'X2', 1, '2026-11-02T10:00:00.000Z', 'Other space'),
        shown('201', 'P2-old', 1, '2026-10-01T10:00:00.000Z'),
      ],
      { scanned: 5 },
    ),
  );
  assert.equal(
    searchParams(sdk.calls[1]).get('cql'),
    'type = page AND label IN ("b", "c") AND id != 100 ORDER BY lastmodified DESC',
  );
});

test('a maximum keeps exactly the highest-ranked pages, ties broken by page ID', async () => {
  // 12 pages: ids 401..412; 401-404 share two labels, the rest one; all updated at once.
  const when = '2026-11-05T10:00:00.000Z';
  const results = Array.from({ length: 12 }, (_, i) =>
    page(`${412 - i}`, `M${412 - i}`, 412 - i <= 404 ? ['a', 'b'] : ['a'], when),
  );
  // A selected option may be saved as the option object.
  const sdk = confluenceContract(labels('a', 'b'), search(results));
  const result = await registerResolvers(sdk).related({
    context: context({ config: { max: { label: '10', value: '10' } } }),
  });
  assert.deepEqual(
    result.value.pages.map((p) => [p.id, p.shared]),
    [
      ['401', 2],
      ['402', 2],
      ['403', 2],
      ['404', 2],
      ['405', 1],
      ['406', 1],
      ['407', 1],
      ['408', 1],
      ['409', 1],
      ['410', 1],
    ],
  );
  // Longer IDs are larger numbers.
  const ids = confluenceContract(
    labels('a'),
    search([page('1000', 'Long', ['a'], when), page('999', 'Short', ['a'], when)]),
  );
  const ordered = await registerResolvers(ids).related({ context: context() });
  assert.deepEqual(
    ordered.value.pages.map((p) => p.id),
    ['999', '1000'],
  );
});

test('the template, a missing page ID and other content show their message with no request', async () => {
  for (const [extension, state] of [
    [{ template: { id: '55' } }, 'template'],
    [{ content: undefined }, 'template'],
    [{ content: { id: '0', type: 'page' } }, 'template'],
    [{ content: { id: '12a', type: 'page' } }, 'template'],
    [{ content: { id: '100', type: 'blogpost' } }, 'not-page'],
    [{ content: { id: '100', type: 'page', subtype: 'live' } }, 'not-page'],
  ]) {
    const sdk = confluenceContract();
    assert.deepEqual(await registerResolvers(sdk).related({ context: context(extension) }), {
      ok: true,
      value: { state },
    });
    assert.equal(sdk.calls.length, 0, JSON.stringify(extension));
  }
});

test('no labels, or every label ignored, shows "add labels" without searching', async () => {
  for (const [names, config] of [
    [[], undefined],
    [['kb', 'how-to'], { ignore: 'KB how-to' }],
  ]) {
    const sdk = confluenceContract(labels(...names));
    assert.deepEqual(await registerResolvers(sdk).related({ context: context({ config }) }), {
      ok: true,
      value: { state: 'no-labels' },
    });
    assert.equal(sdk.calls.length, 1);
  }
});

test('no other page sharing a label is the empty list, and the host never lists itself', async () => {
  const host = page('100', 'H', ['zzz'], '2026-11-05T10:00:00.000Z');
  // A result whose labels changed after search indexed it shares none now.
  const stale = page('205', 'Stale', ['other'], '2026-11-05T10:00:00.000Z');
  const sdk = confluenceContract(labels('zzz'), search([host, stale]));
  assert.deepEqual(
    await registerResolvers(sdk).related({ context: context() }),
    list([], { scanned: 2 }),
  );
});

test('live docs among the results are skipped', async () => {
  const live = { ...page('206', 'Live', ['a'], '2026-11-05T10:00:00.000Z'), subtype: 'live' };
  const sdk = confluenceContract(labels('a'), search([live, P2]));
  const result = await registerResolvers(sdk).related({ context: context() });
  assert.deepEqual(
    result.value.pages.map((p) => p.id),
    ['202'],
  );
});

test('the scan follows cursors for at most five searches and says when it stopped', async () => {
  // 300 candidates in pages of 50, newest first. The first 250 share one label; the
  // 300th (oldest, never read) would share two.
  const next = (n) => `/rest/api/content/search?cql=x&limit=50&cursor=c${n}`;
  const batch = (n) =>
    Array.from({ length: 50 }, (_, i) => {
      const k = n * 50 + i;
      return page(
        `${5000 + k}`,
        `C${k}`,
        ['a'],
        new Date(Date.UTC(2026, 10, 20) - k * 60_000).toISOString(),
      );
    });
  const sdk = confluenceContract(
    labels('a', 'b'),
    ...[0, 1, 2, 3, 4].map((n) => search(batch(n), next(n + 1))),
  );
  const result = await registerResolvers(sdk).related({
    context: context({ config: { max: '25' } }),
  });
  assert.equal(result.value.scanBound, true);
  assert.equal(result.value.scanned, 250);
  assert.equal(result.value.labelBound, false);
  // The 25 newest of the 250 scanned, each sharing one label.
  assert.deepEqual(
    result.value.pages.map((p) => p.id),
    Array.from({ length: 25 }, (_, k) => `${5000 + k}`),
  );
  assert.equal(sdk.calls.length, 6);
  assert.deepEqual(
    sdk.calls.slice(1).map((c) => searchParams(c).get('cursor')),
    [null, 'c1', 'c2', 'c3', 'c4'],
  );
  sdk.assertDrained();
});

test('a scan that ends on its fifth search is complete', async () => {
  const next = (n) => `/rest/api/content/search?cursor=c${n}`;
  const sdk = confluenceContract(
    labels('a'),
    search([P2], next(1)),
    search([P2old], next(2)),
    search([P3], next(3)),
    search([P1], next(4)),
    search([]),
  );
  const result = await registerResolvers(sdk).related({ context: context() });
  assert.equal(result.value.scanBound, false);
  sdk.assertDrained();
});

test('more than 50 labels: the search names the first 50 by name and says so', async () => {
  const names = Array.from({ length: 60 }, (_, i) => `l${String(i).padStart(2, '0')}`);
  const sdk = confluenceContract(labels(...[...names].reverse()), search([]));
  const result = await registerResolvers(sdk).related({ context: context() });
  assert.deepEqual(result, list([], { labelBound: true }));
  const expected = `label IN (${names
    .slice(0, 50)
    .map((n) => `"${n}"`)
    .join(', ')})`;
  assert.ok(searchParams(sdk.calls[1]).get('cql').includes(expected));
});

test('labels and the space key are quoted with " and \\ escaped', async () => {
  const sdk = confluenceContract(labels('x"y', 'p\\q'), search([]));
  await registerResolvers(sdk).related({
    context: context({ space: { id: '7', key: '~a"b\\c' } }),
  });
  assert.equal(
    searchParams(sdk.calls[1]).get('cql'),
    'type = page AND label IN ("p\\\\q", "x\\"y") AND id != 100 AND space = "~a\\"b\\\\c" ORDER BY lastmodified DESC',
  );
});

test('the page and space come only from context; any payload is refused before reading', async () => {
  for (const payload of [{ pageId: '999' }, { spaceKey: 'OTHER' }, null, 'x']) {
    const sdk = confluenceContract();
    const result = await registerResolvers(sdk).related({ context: context(), payload });
    assert.equal(result.ok, false);
    assert.equal(sdk.calls.length, 0);
  }
  const sdk = confluenceContract(labels('a'), search([]));
  assert.equal(
    (await registerResolvers(sdk).related({ context: context(), payload: {} })).ok,
    true,
  );
});

test('an anonymous or missing context is refused before reading', async () => {
  for (const request of [null, {}, { context: { extension: context().extension } }]) {
    const sdk = confluenceContract();
    assert.equal((await registerResolvers(sdk).related(request)).ok, false);
    assert.equal(sdk.calls.length, 0);
  }
});

test('invalid options fail the view with the settings message and no request', async () => {
  for (const config of [
    { space: 'other' },
    { max: '7' },
    { max: 10 },
    { ignore: 'x'.repeat(2001) },
    { ignore: ['a'] },
    'space=all',
  ]) {
    const sdk = confluenceContract();
    assert.deepEqual(await registerResolvers(sdk).related({ context: context({ config }) }), {
      ok: false,
      error: "This macro's settings aren't valid. Edit the macro to fix them.",
    });
    assert.equal(sdk.calls.length, 0, JSON.stringify(config));
  }
});

// Expected text by outcome, from the shared reader: a refusal is about access and never says to
// try again; throttling and outages do; malformed data is never reported as an empty list.
const refused = /^Confluence refused the request \(HTTP \d+\)\. Check your Confluence access\.$/;
const failures = [
  [{ status: 401 }, refused],
  [{ status: 403 }, refused],
  [{ status: 404 }, refused],
  // The app's quota can reset hourly: only Confluence's own Retry-After names a wait.
  [{ status: 429 }, /^Confluence is busy \(HTTP 429\)\. Try again later\.$/],
  [{ status: 429, headers: { 'Retry-After': '120' } }, /Try again in 2 minutes\.$/],
  [{ status: 503 }, /^Confluence is unavailable \(HTTP 503\)\. Try again later\.$/],
  [{ invalidJson: true }, /^Confluence returned unreadable data\.$/],
  [Error('PRIVATE'), /^Confluence connection failed\. Try again\.$/],
];

test('each failure of the labels read is its own outcome, never an empty list', async () => {
  for (const [response, expected] of [
    ...failures,
    [{ body: null }, /^Confluence returned invalid labels\.$/],
    [
      { body: { results: [{ prefix: 'my', name: 'a' }] } },
      /^Confluence returned invalid labels\.$/,
    ],
  ]) {
    const sdk = confluenceContract(response);
    const result = await registerResolvers(sdk).related({ context: context() });
    assert.equal(result.ok, false, JSON.stringify(response));
    assert.match(result.error, expected, JSON.stringify(response));
    assert.equal(sdk.calls.length, 1);
  }
});

test('each failure of a search is its own outcome, never an empty or partial list', async () => {
  const bad = /^Confluence returned invalid search results\.$/;
  for (const [response, expected] of [
    ...failures,
    [{ body: null }, bad],
    [{ body: { results: [P2] } }, bad], // no base for its link
    [search([{ ...P2, type: 'blogpost' }]), bad],
    [search([P2], 42), bad],
    [search([P2], '/rest/api/content/search?nocursor=1'), bad],
  ]) {
    const sdk = confluenceContract(labels('a', 'b'), response);
    const result = await registerResolvers(sdk).related({ context: context() });
    assert.equal(result.ok, false, JSON.stringify(response));
    assert.match(result.error, expected, JSON.stringify(response));
    assert.equal(sdk.calls.length, 2);
  }
  // A later search failing fails the view too.
  const sdk = confluenceContract(labels('a'), search([P2], '/x?cursor=c1'), { status: 503 });
  assert.equal((await registerResolvers(sdk).related({ context: context() })).ok, false);
});

test("a result that can't be listed is left out and the list says so; one without a space or date is listed", async () => {
  // Confluence's schema requires only `status` and `type` on a result.
  for (const odd of [
    { id: 'x' },
    { title: undefined },
    { metadata: {} },
    { metadata: null },
    { _links: { webui: 'javascript:alert(1)' } },
    { _links: {} },
  ]) {
    const sdk = confluenceContract(labels('a', 'b'), search([P2old, { ...P2, ...odd }]));
    const result = await registerResolvers(sdk).related({ context: context() });
    assert.deepEqual(
      result,
      list([shown('201', 'P2-old', 2, '2026-10-01T10:00:00.000Z')], { scanned: 2, skipped: true }),
      JSON.stringify(odd),
    );
  }
  // No space name or update time: the row stays with that part blank, after dated ties.
  const sdk = confluenceContract(
    labels('a', 'b'),
    search([
      { ...P2, space: null, history: null },
      {
        ...P2old,
        metadata: {
          labels: [
            { prefix: 'global', name: 'a' },
            { prefix: 'global', name: 'b' },
          ],
        },
      },
    ]),
  );
  assert.deepEqual(
    await registerResolvers(sdk).related({ context: context() }),
    list(
      [
        shown('201', 'P2-old', 2, '2026-10-01T10:00:00.000Z'),
        { ...shown('202', 'P2', 2, null), space: '' },
      ],
      { scanned: 2 },
    ),
  );
});

test("a link too long for the macro is replaced by the page's own link", async () => {
  const title = '関'.repeat(255);
  const long = {
    ...P2,
    title,
    _links: { webui: `/spaces/KB/pages/202/${encodeURIComponent(title)}` },
  };
  const sdk = confluenceContract(labels('a'), search([long]));
  const result = await registerResolvers(sdk).related({ context: context() });
  assert.equal(result.value.pages[0].url, `${base}/pages/viewpage.action?pageId=202`);
  assert.equal(result.value.pages[0].title, title);
  assert.doesNotThrow(() => readRelated(result));
});

test('a result whose labels Confluence cut short counts at least one shared label', async () => {
  const many = Array.from({ length: 200 }, (_, i) => `x${String(i).padStart(3, '0')}`);
  const cut = page('205', 'Many labels', many, '2026-11-05T10:00:00.000Z');
  cut.metadata.labels = { ...cut.metadata.labels, start: 0, limit: 200, size: 200 };
  const sdk = confluenceContract(labels('zebra'), search([cut]));
  const result = await registerResolvers(sdk).related({ context: context() });
  assert.deepEqual(
    result.value.pages.map((p) => [p.id, p.shared]),
    [['205', 1]],
  );
});

test('a host with more labels than one read holds uses those read and says so', async () => {
  const sdk = confluenceContract(
    { body: { results: [{ prefix: 'global', name: 'a' }], _links: { next: '/x?cursor=1' } } },
    search([P2]),
  );
  const result = await registerResolvers(sdk).related({ context: context() });
  assert.deepEqual(result.value.labelBound, true);
  assert.deepEqual(
    result.value.pages.map((p) => p.id),
    ['202'],
  );
  assert.equal(sdk.calls.length, 2);
});

test("Forge's missing-access error leaves the resolver so Forge can prompt for access", async () => {
  // Shape from @forge/api: NeedsAuthenticationError sets this name (out/api/errors.js).
  const consent = Object.assign(new Error('Authentication Required'), {
    name: 'NEEDS_AUTHENTICATION_ERR',
  });
  const sdk = confluenceContract(consent);
  await assert.rejects(
    registerResolvers(sdk).related({ context: context() }),
    (error) => error === consent,
  );
});

test('the UI reads only a well-formed related-pages envelope', () => {
  const valid = {
    state: 'list',
    pages: [shown('203', 'P3', 3, '2026-11-01T10:00:00.000Z')],
    scanned: 1,
    scanBound: false,
    labelBound: true,
    skipped: false,
  };
  assertEnvelopeReader(readRelated, valid, { scanBound: 'no' });
  for (const bad of [{ scanned: -1 }, { scanned: 251 }, { scanned: 1.5 }, { skipped: 1 }])
    assert.throws(
      () => readRelated({ ok: true, value: { ...valid, ...bad } }),
      JSON.stringify(bad),
    );
  for (const state of ['template', 'not-page', 'no-labels'])
    assert.deepEqual(readRelated({ ok: true, value: { state } }), { state });
  for (const invalid of [
    { id: 'x' },
    { url: 'javascript:alert(1)' },
    { shared: 0 },
    { shared: 1.5 },
    { updated: 'yesterday' },
    { title: 7 },
  ])
    assert.throws(() =>
      readRelated({ ok: true, value: { ...valid, pages: [{ ...valid.pages[0], ...invalid }] } }),
    );
  assert.throws(() => readRelated({ ok: true, value: { state: 'other' } }));
  assert.throws(() =>
    readRelated({ ok: true, value: { ...valid, pages: Array(26).fill(valid.pages[0]) } }),
  );
});

test('every resolver has a UI caller', () => {
  assertResolversCalled(Object.keys(registerResolvers(confluenceContract())), [
    readFileSync(new URL('../src/macro.tsx', import.meta.url), 'utf8'),
  ]);
});
