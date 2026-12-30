// The spec's rule against an independent
// implementation, over generated fixtures: "pages (not the host) sharing at least one of the
// host's remaining global labels, ranked by shared count, then last update (newest first), then
// page ID (numerically), cut at the maximum". The oracle below never parses a time stamp or
// compares ID strings: it keeps each page's instant as the integer it was generated from and its
// ID as a BigInt. The generator is seeded, so a failure reproduces.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { confluenceContract } from './support/confluence-contract.mjs';
import { context, cql, development, labels, search } from './support/related-fixture.mjs';
const { registerResolvers: register } = await import('../src/resolvers.ts');
const { readRelated } = await import('../src/client.ts');

function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  return { next, int, pick: (list) => list[int(list.length)] };
}
const alphabet = ['kb', 'how-to', 'billing', 'api', 'sso', 'onboarding', 'release', 'faq', 'legal'];
const pad = (n, width = 2) => String(n).padStart(width, '0');
/** The same instant written the ways Confluence and ISO 8601 allow. */
function written(ms, form) {
  if (form === 0) return new Date(ms).toISOString();
  if (form === 1 && ms % 1000 === 0) return new Date(ms).toISOString().replace('.000Z', 'Z');
  const offset = form === 2 ? 11 * 60 : -(5 * 60 + 30);
  const local = new Date(ms + offset * 60_000).toISOString().slice(0, -1);
  const sign = offset < 0 ? '-' : '+';
  return `${local}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

function generate(seed) {
  const r = random(seed);
  const hostLabels = alphabet.filter(() => r.next() < 0.5);
  if (!hostLabels.length) hostLabels.push('kb');
  const ignore = hostLabels.filter(() => r.next() < 0.25);
  const max = r.pick([5, 10, 15, 20, 25]);
  // Few distinct instants, a second and a millisecond apart, so ties are common.
  const instants = [0, 1, 1000, 1001, 86_400_000, 86_401_000].map((d) => Date.UTC(2026, 9, 1) + d);
  const ids = new Set();
  const candidates = [];
  const count = r.int(140);
  while (candidates.length < count) {
    const digits = r.pick([3, 3, 4, 6, 6, 10, 16, 17, 19, 20]);
    let id = String(1 + r.int(9));
    while (id.length < digits) id += String(r.int(10));
    if (ids.has(id) || id === '100') continue;
    ids.add(id);
    const own = alphabet.filter(() => r.next() < 0.35);
    candidates.push({
      id,
      ms: r.pick(instants),
      form: r.int(4),
      global: own,
      // Private and team labels with the same names never count.
      other: alphabet.filter(() => r.next() < 0.2).map((n) => `${r.pick(['my', 'team'])}:${n}`),
      upper: r.next() < 0.2,
      live: r.next() < 0.05,
    });
  }
  return { hostLabels, ignore, max, candidates, allSpaces: r.next() < 0.5, r };
}

/** The spec's rule, independently: counts by set membership, orders by (count, instant, BigInt id). */
function oracle({ hostLabels, ignore, max, candidates }) {
  const remaining = hostLabels.filter((l) => !ignore.includes(l));
  const rows = [];
  for (const c of candidates) {
    if (c.live) continue;
    let shared = 0;
    for (const l of remaining) if (c.global.includes(l)) shared += 1;
    if (shared >= 1) rows.push({ id: c.id, shared, ms: c.ms });
  }
  // Selection by repeated maximum, so no comparator is shared with the code under test.
  const ranked = [];
  while (rows.length && ranked.length < max) {
    let best = 0;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i];
      const b = rows[best];
      const better =
        a.shared > b.shared ||
        (a.shared === b.shared && a.ms > b.ms) ||
        (a.shared === b.shared && a.ms === b.ms && BigInt(a.id) < BigInt(b.id));
      if (better) best = i;
    }
    ranked.push(rows.splice(best, 1)[0]);
  }
  return { remaining, ranked };
}

const wire = (c) => ({
  id: c.id,
  type: 'page',
  ...(c.live ? { subtype: 'live' } : {}),
  title: `Page ${c.id}`,
  metadata: {
    labels: {
      results: [
        ...c.global.map((name) => ({
          prefix: 'global',
          name: c.upper ? name.toUpperCase() : name,
        })),
        ...c.other.map((n) => ({ prefix: n.split(':')[0], name: n.split(':')[1] })),
      ],
    },
  },
  space: { key: 'KB', name: 'Knowledge base' },
  history: { lastUpdated: { when: written(c.ms, c.form) } },
  _links: { webui: `/spaces/KB/pages/${c.id}` },
});

/** One view over the fixture, the search answering in pages of 50 in the given order. */
async function view(fixture, order) {
  const { hostLabels, ignore, max, allSpaces } = fixture;
  const { remaining } = oracle(fixture);
  // Every candidate comes back, also ones sharing nothing (search lagging a label removal).
  const matching = order;
  const pages = [];
  for (let i = 0; i < Math.max(matching.length, 1); i += 50) pages.push(matching.slice(i, i + 50));
  const responses = remaining.length
    ? pages.map((batch, i) =>
        search(
          batch.map(wire),
          i < pages.length - 1 ? `/rest/api/content/search?cursor=c${i + 1}` : undefined,
        ),
      )
    : [];
  const sdk = confluenceContract(labels(...hostLabels), ...responses);
  const result = await register({ ...sdk, appContext: () => development }).related({
    context: context({
      config: { max: `${max}`, ignore: ignore.join(', '), space: allSpaces ? 'all' : 'current' },
    }),
  });
  sdk.assertDrained();
  return { result, sdk, searches: responses.length };
}

test('the list is the spec rule for 300 generated fixtures, whatever order search answers in', async () => {
  let listed = 0;
  let ties = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const fixture = generate(seed);
    const { remaining, ranked } = oracle(fixture);
    const newestFirst = [...fixture.candidates].sort((a, b) => b.ms - a.ms);
    const shuffled = [...fixture.candidates].sort(() => fixture.r.next() - 0.5);
    for (const order of [newestFirst, shuffled]) {
      const { result, sdk, searches } = await view(fixture, order);
      if (!remaining.length) {
        assert.deepEqual(result, { ok: true, value: { state: 'no-labels' } }, `seed ${seed}`);
        assert.equal(sdk.calls.length, 1);
        continue;
      }
      assert.equal(result.ok, true, `seed ${seed}`);
      assert.deepEqual(
        result.value.pages.map((p) => [p.id, p.shared, Date.parse(p.updated)]),
        ranked.map((p) => [p.id, p.shared, p.ms]),
        `seed ${seed}`,
      );
      assert.equal(result.value.scanBound, false, `seed ${seed}`);
      assert.equal(result.value.labelBound, false, `seed ${seed}`);
      // One labels read and one search per page of 50 matches; all as the viewer.
      assert.equal(sdk.calls.length, 1 + searches, `seed ${seed}`);
      assert.ok(sdk.calls.every((c) => c.actor === 'asUser' && c.method === 'GET'));
      // The exact CQL: the remaining labels in name order, the space clause only for This space.
      assert.equal(
        cql(sdk.calls[1]),
        `type = page AND label IN (${[...remaining]
          .sort()
          .map((l) => `"${l}"`)
          .join(
            ', ',
          )}) AND id != 100${fixture.allSpaces ? '' : ' AND space = "KB"'} ORDER BY lastmodified DESC`,
        `seed ${seed}`,
      );
      // Whatever the resolver answers, the client reader accepts.
      assert.deepEqual(readRelated(result), result.value, `seed ${seed}`);
    }
    listed += ranked.length;
    for (let i = 1; i < ranked.length; i++)
      if (ranked[i].shared === ranked[i - 1].shared && ranked[i].ms === ranked[i - 1].ms) ties++;
  }
  // The generator must exercise the rule: lists, and ties decided by page ID.
  assert.ok(listed > 1500, `only ${listed} rows`);
  assert.ok(ties > 300, `only ${ties} ID ties`);
});
