// The real src/macro.tsx, rendered by the real
// @forge/react reconciler against a fake host bridge (tests/support/macro-harness.mjs). Expected
// texts are the spec's States table and Behavior and limits, copied by hand.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { confluenceContract } from './support/confluence-contract.mjs';
import { deferred, mount, tick } from './support/macro-harness.mjs';
import { context, development, labels, search } from './support/related-fixture.mjs';
const { registerResolvers } = await import('../src/resolvers.ts');

const ok = (value) => ({ ok: true, value });
const row = (id, title, shared, updated = '2026-11-01T10:00:00.000Z') => ({
  id,
  title,
  url: `https://confluence.example/wiki/spaces/KB/pages/${id}`,
  space: 'Knowledge base',
  shared,
  updated,
});
const list = (pages, more = {}) =>
  ok({
    state: 'list',
    pages,
    scanned: pages.length,
    scanBound: false,
    labelBound: false,
    skipped: false,
    ...more,
  });
// A settings change reads again once the author pauses for half a second.
const settled = () => tick(550);
const nothing = { loading: null, failure: null, message: null, rows: [], notes: [] };
const english = { locale: 'en-US', timezone: 'UTC' };

test('while the read runs the macro shows the spinner, and sends no payload', async () => {
  const pending = deferred();
  const ui = await mount({ answer: () => pending.promise });
  assert.deepEqual(ui.shown(), { ...nothing, loading: 'Loading related pages…' });
  assert.deepEqual(ui.invokes, [{ functionKey: 'related', payload: undefined }]);
  pending.resolve(ok({ state: 'no-labels' }));
});

test('each state without a list shows its message from the spec', async () => {
  for (const [value, message] of [
    [{ state: 'template' }, 'Related pages show here on pages created from this template.'],
    [{ state: 'not-page' }, 'Related pages by label works on pages only.'],
    [{ state: 'no-labels' }, 'Add labels to this page to see related pages.'],
    [
      { state: 'list', pages: [], scanned: 0, scanBound: false, labelBound: false, skipped: false },
      "No other pages share this page's labels.",
    ],
  ]) {
    const ui = await mount({ answer: () => ok(value) });
    assert.deepEqual(ui.shown(), { ...nothing, message }, value.state);
    assert.equal(ui.invokes.length, 1);
  }
});

test('a list shows each page in the given order: linked title, space, shared count, date', async () => {
  const ui = await mount({
    answer: () =>
      list([
        row('203', 'P3', 3, '2026-11-01T10:00:00.000Z'),
        row('202', 'P2 <b>', 2, '2026-10-03T10:00:00.000Z'),
        row('204', 'P1', 1, '2026-01-04T10:00:00.000Z'),
      ]),
    productContext: english,
  });
  assert.deepEqual(ui.shown(), {
    ...nothing,
    rows: [
      {
        title: 'P3',
        href: 'https://confluence.example/wiki/spaces/KB/pages/203',
        text: 'Knowledge base · 3 shared labels · Updated Nov 1, 2026',
      },
      {
        title: 'P2 <b>',
        href: 'https://confluence.example/wiki/spaces/KB/pages/202',
        text: 'Knowledge base · 2 shared labels · Updated Oct 3, 2026',
      },
      {
        title: 'P1',
        href: 'https://confluence.example/wiki/spaces/KB/pages/204',
        text: 'Knowledge base · 1 shared label · Updated Jan 4, 2026',
      },
    ],
  });
});

test('the scan, label and skipped notes show only when they apply, with the spec wording', async () => {
  const scan = 'Ranked among the 250 most recently updated pages that share a label.';
  const label = "Matched on 50 of this page's labels.";
  const skipped = "Some pages that share a label couldn't be read and aren't listed.";
  for (const [more, notes] of [
    [{}, []],
    [{ scanBound: true, scanned: 250 }, [scan]],
    // The scanned count comes from the answer: a smaller search page scans fewer.
    [
      { scanBound: true, scanned: 125 },
      ['Ranked among the 125 most recently updated pages that share a label.'],
    ],
    [{ labelBound: true }, [label]],
    [{ skipped: true }, [skipped]],
    [{ scanBound: true, scanned: 250, labelBound: true, skipped: true }, [scan, label, skipped]],
  ]) {
    const ui = await mount({ answer: () => list([row('203', 'P3', 3)], more) });
    assert.deepEqual(ui.shown().notes, notes, JSON.stringify(more));
    assert.equal(ui.shown().rows.length, 1);
  }
});

test("dates follow the viewer's Confluence language and time zone", async () => {
  // 2026-11-01T12:30Z is 2 November in Auckland (UTC+13) and 1 November in Los Angeles.
  const page = row('203', 'P3', 3, '2026-11-01T12:30:00.000Z');
  for (const [productContext, date] of [
    [{ locale: 'en-US', timezone: 'Pacific/Auckland' }, 'Nov 2, 2026'],
    [{ locale: 'en-US', timezone: 'America/Los_Angeles' }, 'Nov 1, 2026'],
    [{ locale: 'en-GB', timezone: 'Pacific/Auckland' }, '2 Nov 2026'],
    [{ locale: 'de-DE', timezone: 'Pacific/Auckland' }, '02.11.2026'],
    // Confluence reports locales with an underscore.
    [{ locale: 'fr_FR', timezone: 'UTC' }, '1 nov. 2026'],
    [{ locale: 'ja_JP', timezone: 'Asia/Tokyo' }, '2026/11/01'],
  ]) {
    const ui = await mount({ answer: () => list([page]), productContext });
    assert.equal(
      ui.shown().rows[0].text,
      `Knowledge base · 3 shared labels · Updated ${date}`,
      JSON.stringify(productContext),
    );
  }
});

test('an unknown time zone or language still shows the list', async () => {
  for (const productContext of [
    { locale: 'en-US', timezone: 'Mars/Olympus' },
    { locale: 'not a locale', timezone: 'UTC' },
    {},
  ]) {
    const ui = await mount({ answer: () => list([row('203', 'P3', 3)]), productContext });
    assert.equal(ui.shown().rows.length, 1, JSON.stringify(productContext));
    assert.match(ui.shown().rows[0].text, /^Knowledge base · 3 shared labels · Updated \S/);
    assert.deepEqual(ui.errors, []);
  }
  // An unknown zone keeps the viewer's language.
  const ui = await mount({
    answer: () => list([row('203', 'P3', 3, '2026-11-01T12:30:00.000Z')]),
    productContext: { locale: 'de_DE', timezone: 'Mars/Olympus' },
  });
  assert.match(ui.shown().rows[0].text, /Updated \d{2}\.\d{2}\.2026$/);
});

test('a row without a space name or update time leaves that part out', async () => {
  const ui = await mount({
    answer: () => list([{ ...row('203', 'P3', 3), space: '', updated: null }]),
  });
  assert.equal(ui.shown().rows[0].text, '3 shared labels');
});

const failure = (text) => ({
  ...nothing,
  failure: {
    appearance: 'error',
    title: "Related pages couldn't be loaded.",
    text,
    buttons: ['Try again'],
  },
});

test('a refusal of the page shows its text as a failure without Try again, never an empty list', async () => {
  const refused = 'Confluence refused the request (HTTP 404). Check your Confluence access.';
  const ui = await mount({ answer: () => ({ ok: false, error: refused }) });
  assert.deepEqual(ui.shown(), {
    ...nothing,
    failure: { ...failure(refused).failure, buttons: [] },
  });
});

test('settings, license and sign-in refusals are messages of their own, not load failures', async () => {
  for (const message of [
    "This macro's settings aren't valid. Edit the macro to fix them.",
    'Related Pages by Label for Confluence has no active subscription on this site. A site administrator can subscribe in Atlassian Administration.',
    'Sign in to Confluence to see related pages.',
    'Open this macro on a Confluence page.',
  ]) {
    const ui = await mount({ answer: () => ({ ok: false, error: message }) });
    assert.deepEqual(ui.shown(), { ...nothing, message }, message);
  }
});

test('a malformed answer is a failure with fixed text, never an empty list', async () => {
  for (const answer of [
    null,
    'list',
    { ok: true },
    { ok: true, value: { state: 'list' } },
    { ok: true, value: { state: 'list', pages: [{}], scanBound: false, labelBound: false } },
    { ok: true, value: { state: 'unknown' } },
    { ok: false, error: { message: 'PRIVATE' } },
    { ok: false, error: '   ' },
  ]) {
    const ui = await mount({ answer: () => answer });
    assert.deepEqual(
      ui.shown(),
      failure('Confluence returned an unexpected answer.'),
      JSON.stringify(answer),
    );
  }
});

test('a lost invocation is a failure whose text never repeats the transport error', async () => {
  const ui = await mount({ answer: () => Promise.reject(Error('PRIVATE gateway detail')) });
  assert.deepEqual(ui.shown(), failure('Connection failed. Try again.'));
});

test('Try again reads again, stays in place busy meanwhile, then shows the new answer', async () => {
  const second = deferred();
  const ui = await mount({
    answer: (n) =>
      n === 1 ? { ok: false, error: 'Confluence is busy (HTTP 429).' } : second.promise,
    productContext: english,
  });
  assert.equal(ui.shown().failure.text, 'Confluence is busy (HTTP 429).');
  await ui.press('Try again');
  assert.equal(ui.invokes.length, 2);
  assert.deepEqual(ui.invokes[1], { functionKey: 'related', payload: undefined });
  // The pressed button stays, busy, so keyboard focus stays on it.
  assert.deepEqual(ui.shown(), {
    ...nothing,
    failure: {
      ...failure('Confluence is busy (HTTP 429).').failure,
      buttons: ['Try again (busy)'],
    },
  });
  second.resolve(list([row('203', 'P3', 3)]));
  await tick(5);
  assert.deepEqual(
    ui.shown().rows.map((r) => r.title),
    ['P3'],
  );
  assert.equal(ui.shown().failure, null);
});

test('a settings change in the editor reads again and replaces the list', async () => {
  const ui = await mount({
    answer: (n) => list([row(`${200 + n}`, `Answer ${n}`, 1)]),
  });
  assert.deepEqual(
    ui.shown().rows.map((r) => r.title),
    ['Answer 1'],
  );
  assert.deepEqual(
    ui.listeners.map((l) => l.event),
    ['FORGE_CORE_MACRO_CONFIG_CHANGED'],
  );
  await ui.emit('FORGE_CORE_MACRO_CONFIG_CHANGED', { space: 'all' });
  assert.equal(ui.invokes.length, 1, 'not before the pause');
  await settled();
  assert.equal(ui.invokes.length, 2);
  // The new settings travel in the resolver context, never in a payload.
  assert.equal(ui.invokes[1].payload, undefined);
  assert.deepEqual(
    ui.shown().rows.map((r) => r.title),
    ['Answer 2'],
  );
  // Another event, another read; no event, no read.
  await ui.emit('FORGE_CORE_MACRO_CONFIG_CHANGED', {});
  await ui.emit('SOME_OTHER_EVENT', {});
  await settled();
  assert.equal(ui.invokes.length, 3);
});

test('a burst of settings changes, such as typing, reads once after the pause', async () => {
  const ui = await mount({ answer: (n) => list([row(`${200 + n}`, `Answer ${n}`, 1)]) });
  for (let i = 0; i < 10; i++) await ui.emit('FORGE_CORE_MACRO_CONFIG_CHANGED', {});
  await settled();
  assert.equal(ui.invokes.length, 2);
  assert.deepEqual(
    ui.shown().rows.map((r) => r.title),
    ['Answer 2'],
  );
});

test('only the latest read sets the view: a late earlier answer is ignored', async () => {
  const first = deferred();
  const second = deferred();
  const ui = await mount({ answer: (n) => (n === 1 ? first.promise : second.promise) });
  await ui.emit('FORGE_CORE_MACRO_CONFIG_CHANGED', {});
  await settled();
  assert.equal(ui.invokes.length, 2);
  // The second (current settings) answers first, then the first arrives late.
  second.resolve(list([row('302', 'Current settings', 2)]));
  await tick(5);
  first.resolve(list([row('301', 'Old settings', 1)]));
  await tick(5);
  assert.deepEqual(
    ui.shown().rows.map((r) => r.title),
    ['Current settings'],
  );
});

test('an earlier answer arriving first never shows while the latest read runs', async () => {
  const first = deferred();
  const second = deferred();
  const ui = await mount({ answer: (n) => (n === 1 ? first.promise : second.promise) });
  await ui.emit('FORGE_CORE_MACRO_CONFIG_CHANGED', {});
  await settled();
  first.resolve(list([row('301', 'Old settings', 1)]));
  await tick(5);
  assert.deepEqual(ui.shown(), { ...nothing, loading: 'Loading related pages…' });
  second.resolve(list([row('302', 'Current settings', 2)]));
  await tick(5);
  assert.deepEqual(
    ui.shown().rows.map((r) => r.title),
    ['Current settings'],
  );
});

test('a late failure of an earlier read never replaces the latest answer', async () => {
  for (const late of [
    (d) => d.reject(Error('gone')),
    (d) =>
      d.resolve({ ok: false, error: 'Confluence is unavailable (HTTP 503). Try again later.' }),
  ]) {
    const first = deferred();
    const ui = await mount({
      answer: (n) => (n === 1 ? first.promise : list([row('302', 'Current settings', 2)])),
    });
    await ui.emit('FORGE_CORE_MACRO_CONFIG_CHANGED', {});
    await settled();
    late(first);
    await tick(5);
    assert.equal(ui.shown().failure, null);
    assert.deepEqual(
      ui.shown().rows.map((r) => r.title),
      ['Current settings'],
    );
  }
});

// The side panel and the resolver must agree: what the panel can save, the resolver accepts, and
// the panel's defaults are the resolver's.
test("the side panel's fields, options and defaults are the ones the resolver reads", async () => {
  const ui = await mount({ answer: () => ok({ state: 'no-labels' }) });
  const fields = [...ui.all('Select', ui.config), ...ui.all('Textfield', ui.config)];
  const byName = Object.fromEntries(fields.map((f) => [f.props.name, f.props]));
  assert.deepEqual(Object.keys(byName).sort(), ['ignore', 'max', 'space']);
  assert.deepEqual(
    ui.all('Label', ui.config).map((l) => ui.textOf(l)),
    ['Space', 'Labels to ignore', 'Maximum results'],
  );
  // Spec, Features 2.
  assert.deepEqual(byName.space.options, [
    { label: 'This space', value: 'current' },
    { label: 'All spaces', value: 'all' },
  ]);
  assert.deepEqual(
    byName.max.options.map((o) => o.value),
    ['5', '10', '15', '20', '25'],
  );
  assert.deepEqual(byName.space.defaultValue, { label: 'This space', value: 'current' });
  assert.deepEqual(byName.max.defaultValue, { label: '10', value: '10' });
  // A template copies its labels to every page made from it; the panel tells the author to ignore
  // them (macro config allows no help text beyond labels and placeholders). Owner, 2026-11-23.
  assert.equal(byName.ignore.placeholder, "The template's own labels, such as kb, how-to");
  // Each label is tied to its field.
  assert.deepEqual(
    ui.all('Label', ui.config).map((l) => l.props.labelFor),
    [byName.space.inputId, byName.ignore.id, byName.max.inputId],
  );

  // Every value the panel can save, as a string or as the selected option object, is accepted.
  const view = async (config) => {
    const sdk = confluenceContract(labels('a'), search([]));
    const result = await registerResolvers({ ...sdk, appContext: () => development }).related({
      context: context({ config }),
    });
    return { result, sdk };
  };
  for (const option of byName.space.options)
    for (const saved of [option.value, option]) {
      const { result, sdk } = await view({ space: saved });
      assert.equal(result.ok, true, JSON.stringify(saved));
      // "All spaces" is the one without a space clause.
      const cql = new URL(sdk.calls[1].path, 'https://x').searchParams.get('cql');
      assert.equal(/ AND space = "KB"/.test(cql), option.label === 'This space', option.label);
    }
  for (const option of byName.max.options)
    for (const saved of [option.value, option])
      assert.equal((await view({ max: saved })).result.ok, true, JSON.stringify(saved));
});
