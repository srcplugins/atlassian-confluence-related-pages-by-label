// Handler cases a mutation pass found unpinned in
// tests/boundary.test.mjs: option bounds at n and n+1, the default maximum, label case and
// duplicates, each malformed field of a labels or search answer, time stamp forms, and that an
// unexpected error never crosses the bridge. Expected results are derived from the spec.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { confluenceContract } from './support/confluence-contract.mjs';
import {
  base,
  context,
  cql,
  development,
  labels,
  page,
  search,
} from './support/related-fixture.mjs';
const { registerResolvers: register } = await import('../src/resolvers.ts');
const registerResolvers = (sdk, appContext = () => development) => register({ ...sdk, appContext });
const view = async (extension, ...responses) => {
  const sdk = confluenceContract(...responses);
  const result = await registerResolvers(sdk).related({ context: context(extension) });
  return { result, sdk };
};
const invalidOptions = {
  ok: false,
  error: "This macro's settings aren't valid. Edit the macro to fix them.",
};
const when = '2026-11-05T10:00:00.000Z';
// 30 pages sharing one label, all updated at once: the rule orders them by page ID.
const thirty = () =>
  Array.from({ length: 30 }, (_, i) => page(`${530 - i}`, `T${530 - i}`, ['a'], when));
const firstIds = (n) => Array.from({ length: n }, (_, i) => `${501 + i}`);

test('the maximum is 10 by default and exactly 5, 10, 15, 20 or 25 when set', async () => {
  const unset = await view({}, labels('a'), search(thirty()));
  assert.deepEqual(
    unset.result.value.pages.map((p) => p.id),
    firstIds(10),
  );
  for (const max of [5, 10, 15, 20, 25]) {
    const { result } = await view({ config: { max: `${max}` } }, labels('a'), search(thirty()));
    assert.deepEqual(
      result.value.pages.map((p) => p.id),
      firstIds(max),
      `${max}`,
    );
  }
  for (const max of ['0', '1', '4', '6', '26', '30', '250', '-5', '10.5', 'ten', '']) {
    const { result, sdk } = await view({ config: { max } });
    assert.deepEqual(result, invalidOptions, JSON.stringify(max));
    assert.equal(sdk.calls.length, 0);
  }
});

test('Space is "This space" by default, and "current" names it too', async () => {
  for (const config of [undefined, {}, { space: 'current' }]) {
    const { sdk } = await view({ config }, labels('a'), search([]));
    assert.equal(
      cql(sdk.calls[1]),
      'type = page AND label IN ("a") AND id != 100 AND space = "KB" ORDER BY lastmodified DESC',
    );
  }
});

test('Labels to ignore: 2,000 characters and 255-character names are the last accepted', async () => {
  // Short names only, so the total length is the only rule in play: 'ab,' x 666 + 'ab' = 2,000.
  const atLimit = `${'ab,'.repeat(666)}ab`;
  assert.equal(atLimit.length, 2000);
  assert.equal(
    (await view({ config: { ignore: atLimit } }, labels('a'), search([]))).result.ok,
    true,
  );
  const over = await view({ config: { ignore: `${atLimit},` } });
  assert.deepEqual(over.result, invalidOptions);
  assert.equal(over.sdk.calls.length, 0);
  // One long name, well under 2,000 in total.
  const name = 'n'.repeat(255);
  assert.equal((await view({ config: { ignore: name } }, labels('a'), search([]))).result.ok, true);
  const long = await view({ config: { ignore: `${name}n` } });
  assert.deepEqual(long.result, invalidOptions);
  assert.equal(long.sdk.calls.length, 0);
});

test('ignored labels are split on commas and any white space and compared in lower case', async () => {
  const { sdk } = await view(
    { config: { ignore: ' KB,how-to\tDraft\n,, x ' } },
    labels('kb', 'how-to', 'draft', 'x', 'keep', 'kb,how-to'),
    search([]),
  );
  assert.equal(
    cql(sdk.calls[1]),
    'type = page AND label IN ("kb,how-to", "keep") AND id != 100 AND space = "KB" ORDER BY lastmodified DESC',
  );
});

test("the host's labels are matched in lower case and named once each, in name order", async () => {
  // Confluence stores labels in lower case; a differently cased answer still matches.
  const { result, sdk } = await view(
    {},
    labels('Beta', 'alpha', 'ALPHA', 'beta'),
    search([page('201', 'Both', ['Alpha', 'BETA'], when), page('202', 'One', ['alpha'], when)]),
  );
  assert.equal(
    cql(sdk.calls[1]),
    'type = page AND label IN ("alpha", "beta") AND id != 100 AND space = "KB" ORDER BY lastmodified DESC',
  );
  assert.deepEqual(
    result.value.pages.map((p) => [p.id, p.shared]),
    [
      ['201', 2],
      ['202', 1],
    ],
  );
});

test('past 50 labels, only the 50 named in the search count', async () => {
  const names = Array.from({ length: 60 }, (_, i) => `l${String(i).padStart(2, '0')}`);
  // l00 and l49 are named; l50 and l59 are not.
  const { result } = await view(
    {},
    labels(...names),
    search([
      page('201', 'Named twice', ['l00', 'l49', 'l50', 'l59'], when),
      page('202', 'Named once', ['l49', 'l55'], when),
    ]),
  );
  assert.deepEqual(result.value.labelBound, true);
  assert.deepEqual(
    result.value.pages.map((p) => [p.id, p.shared]),
    [
      ['201', 2],
      ['202', 1],
    ],
  );
  // Exactly 50 is not past the bound.
  const fifty = await view({}, labels(...names.slice(0, 50)), search([]));
  assert.equal(fifty.result.value.labelBound, false);
});

test('a viewer without an account, or a page without a space, is refused before any read', async () => {
  for (const accountId of [undefined, null, '', '   ', 7]) {
    const sdk = confluenceContract();
    const result = await registerResolvers(sdk).related({
      context: { ...context(), accountId },
    });
    assert.deepEqual(result, { ok: false, error: 'Sign in to Confluence to see related pages.' });
    assert.equal(sdk.calls.length, 0);
  }
  for (const space of [
    undefined,
    {},
    { key: '' },
    { key: '  ' },
    { key: 7 },
    { key: 'K'.repeat(256) },
  ]) {
    const { result, sdk } = await view({ space });
    assert.equal(result.ok, false, JSON.stringify(space));
    assert.equal(sdk.calls.length, 0);
  }
});

test('a page whose context carries subtype null or an empty template record is a page', async () => {
  for (const extension of [
    { content: { id: '100', type: 'page', subtype: null } },
    { template: {} },
    { template: null },
  ]) {
    const { result, sdk } = await view(extension, labels());
    assert.deepEqual(
      result,
      { ok: true, value: { state: 'no-labels' } },
      JSON.stringify(extension),
    );
    assert.equal(sdk.calls.length, 1);
  }
});

test('each malformed part of the labels answer fails the view', async () => {
  for (const body of [
    {},
    { results: 'a' },
    { results: ['a'] },
    { results: [{ prefix: 'global' }] },
    { results: [{ prefix: 'global', name: '' }] },
    { results: [{ prefix: 'global', name: 7 }] },
    { results: [{ name: 'a' }] },
    { results: [{ prefix: 'team', name: 'a' }] },
  ]) {
    const { result, sdk } = await view({}, { body });
    assert.deepEqual(
      result,
      { ok: false, error: 'Confluence returned invalid labels.' },
      JSON.stringify(body),
    );
    assert.equal(sdk.calls.length, 1);
  }
});

test('a malformed search answer fails the view, never a shorter list', async () => {
  const good = page('201', 'Good', ['a'], when);
  for (const [what, broken] of [
    ['no results array', { body: { _links: { base } } }],
    ['results not an array', { body: { results: {}, _links: { base } } }],
    [
      'http base',
      { body: { results: [good], _links: { base: 'http://confluence.example/wiki' } } },
    ],
    ['relative base', { body: { results: [good], _links: { base: '/wiki' } } }],
    ['not a record', search([good, 'x'])],
  ]) {
    const { result, sdk } = await view({}, labels('a'), broken);
    assert.deepEqual(
      result,
      { ok: false, error: 'Confluence returned invalid search results.' },
      what,
    );
    assert.equal(sdk.calls.length, 2, what);
  }
});

test('a result without an ID, title, link or labels is left out, and the list says so', async () => {
  const good = page('201', 'Good', ['a'], when);
  const bad = page('202', 'Bad', ['a'], when);
  const label = (entry) => ({ ...bad, metadata: { labels: { results: [entry] } } });
  for (const [what, broken] of [
    ['title', { ...bad, title: 7 }],
    ['no title', { ...bad, title: undefined }],
    ['no link', { ...bad, _links: {} }],
    ['absolute link', { ...bad, _links: { webui: 'https://evil.example/' } }],
    ['labels not expanded', { ...bad, metadata: { labels: {} } }],
    ['label entry', label('a')],
    ['label without a name', label({ prefix: 'global' })],
    ['id with a leading zero', { ...bad, id: '0202' }],
  ]) {
    const { result } = await view({}, labels('a'), search([good, broken]));
    assert.deepEqual(
      result.value.pages.map((p) => p.id),
      ['201'],
      what,
    );
    assert.equal(result.value.skipped, true, what);
  }
});

test('a result without a space name or update time is listed without them', async () => {
  const bad = page('202', 'Bad', ['a'], when);
  for (const [what, broken, part] of [
    ['no space', { ...bad, space: undefined }, { space: '' }],
    ['space name', { ...bad, space: { key: 'KB', name: 7 } }, { space: '' }],
    ['no update time', { ...bad, history: { lastUpdated: {} } }, { updated: null }],
    ['update time', { ...bad, history: { lastUpdated: { when: 'yesterday' } } }, { updated: null }],
  ]) {
    const { result } = await view({}, labels('a'), search([broken]));
    assert.deepEqual(
      result.value.pages,
      [
        {
          id: '202',
          title: 'Bad',
          url: `${base}/spaces/KB/pages/202`,
          space: 'Knowledge base',
          shared: 1,
          updated: when,
          ...part,
        },
      ],
      what,
    );
    assert.equal(result.value.skipped, false, what);
  }
});

test('an empty search answer needs no base link', async () => {
  const { result } = await view({}, labels('a'), { body: { results: [] } });
  assert.deepEqual(result.value.pages, []);
});

test('update times in any ISO form are compared as instants and shown in UTC', async () => {
  // 21:00 at +11:00 is 10:00Z; 05:30 at -05:00 is 10:30Z; second precision is accepted.
  const { result } = await view(
    {},
    labels('a'),
    search([
      page('201', 'Sydney', ['a'], '2026-11-01T21:00:00.000+11:00'),
      page('202', 'New York', ['a'], '2026-11-01T05:30:00.000-05:00'),
      page('203', 'Seconds', ['a'], '2026-11-01T10:15:00Z'),
    ]),
  );
  assert.deepEqual(
    result.value.pages.map((p) => [p.id, p.updated]),
    [
      ['202', '2026-11-01T10:30:00.000Z'],
      ['203', '2026-11-01T10:15:00.000Z'],
      ['201', '2026-11-01T10:00:00.000Z'],
    ],
  );
});

test('page IDs up to 20 digits order as numbers; the largest 64-bit ID is a valid result', async () => {
  const ids = ['18446744073709551615', '9007199254740993', '9007199254740992', '99', '100000'];
  const { result } = await view(
    {},
    labels('a'),
    search(ids.map((id) => page(id, id, ['a'], when))),
  );
  assert.deepEqual(
    result.value.pages.map((p) => p.id),
    ['99', '100000', '9007199254740992', '9007199254740993', '18446744073709551615'],
  );
});

test('a result with 250 labels counts the shared ones wherever they sit', async () => {
  const filler = Array.from({ length: 247 }, (_, i) => `other-${i}`);
  const many = page(
    '201',
    'Many labels',
    ['a', ...filler.slice(0, 120), 'b', ...filler.slice(120), 'c'],
    when,
  );
  assert.equal(many.metadata.labels.results.length, 250);
  const { result } = await view({}, labels('a', 'b', 'c'), search([many]));
  assert.deepEqual(
    result.value.pages.map((p) => [p.id, p.shared]),
    [['201', 3]],
  );
});

test('the license is read for each view, not once', async () => {
  const sdk = confluenceContract(labels(), labels());
  let app = { environmentType: 'PRODUCTION', license: { active: true } };
  const resolvers = registerResolvers(sdk, () => app);
  assert.equal((await resolvers.related({ context: context() })).ok, true);
  app = { environmentType: 'PRODUCTION', license: { active: false } };
  const lapsed = await resolvers.related({ context: context() });
  assert.equal(lapsed.ok, false);
  assert.match(lapsed.error, /has no active subscription on this site/);
  assert.equal(sdk.calls.length, 1);
});

test('an unexpected error shows the fixed fallback and logs one category, never its text', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (line) => logged.push(line));
  const sdk = confluenceContract();
  const result = await registerResolvers(sdk, () => {
    throw new TypeError('PRIVATE internals');
  }).related({ context: context() });
  assert.deepEqual(result, {
    ok: false,
    error: 'Request could not be completed. Refresh and check your Confluence access.',
  });
  assert.deepEqual(logged, ['{"event":"resolver_failed","category":"unexpected"}']);
  assert.equal(sdk.calls.length, 0);
});
