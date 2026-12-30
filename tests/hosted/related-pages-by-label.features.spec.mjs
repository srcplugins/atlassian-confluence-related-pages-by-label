// Hosted journeys for Related Pages by Label for Confluence on the development installation. Each
// journey makes its own disposable pages with run-unique labels in the marked fixture space
// (RP-02 and RP-07 also in the administrator's personal space), through Confluence's REST API as the
// administrator, waits for Confluence's search to show them, then opens a page holding the macro
// as a person would. Expected lists come from the spec's acceptance fixture, derived by hand.
import { confluenceTarget } from '@srcplugins/atlassian-forge-test-framework/confluence';
import { test, expect } from './support/fixture.mjs';
import { ranking, readMacro, relatedWhen } from './support/app.mjs';

// Search lags label changes by up to about 30 s, and each journey makes several pages.
test.setTimeout(480_000);

/**
 * The spec's fixture, made oldest first so update times run P2-old < X2 < P2 < P3 < P1 < N: host H
 * (a, b, c) holding the macro; P3 (a, b, c), P2 and P2-old (a, b), P1 (c), N (d); X2 (a, b) in
 * the personal space when `x2`; `config` is the host macro's saved settings.
 * @param {any} related
 * @param {{ x2?: boolean, config?: Record<string, string> }} [options]
 */
async function fixture(related, { x2 = false, config = undefined } = {}) {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(related.label);
  const p2old = await related.page('P2-old', [a, b]);
  const x = x2 ? await related.page('X2', [a, b], { where: 'personal' }) : null;
  const p2 = await related.page('P2', [a, b]);
  const p3 = await related.page('P3', [a, b, c]);
  const p1 = await related.page('P1', [c]);
  const n = await related.page('N', [d]);
  const h = await related.host('H', [a, b, c], config);
  const all = [p2old, x, p2, p3, p1, h].filter(Boolean).map((p) => p.id);
  await related.indexed([a, b, c], all);
  return { labels: { a, b, c, d }, h, p3, p2, p2old, p1, n, x2: x };
}

test('RP-01 lists pages sharing the page’s labels, most shared first, then newest; ignored labels neither match nor count', async ({
  page,
  related,
}) => {
  const f = await fixture(related);
  const key = related.space.key;
  // This space, defaults: N shares nothing; the host never lists itself.
  await relatedWhen(page, key, f.h.id, (view) =>
    expect(ranking(view)).toEqual([
      [f.p3.title, 3],
      [f.p2.title, 2],
      [f.p2old.title, 2],
      [f.p1.title, 1],
    ]),
  );
  // Ignoring a: P3 shares b and c; the rest one each, newest first.
  await related.configure(f.h, { ignore: f.labels.a.toUpperCase() });
  const view = await relatedWhen(page, key, f.h.id, (v) =>
    expect(ranking(v)).toEqual([
      [f.p3.title, 2],
      [f.p1.title, 1],
      [f.p2.title, 1],
      [f.p2old.title, 1],
    ]),
  );
  // Each row names the page's space and when it was updated, and links to the page.
  expect(view.rows[0].text).toContain(await related.spaceName(related.space.id));
  expect(view.rows[0].text).toMatch(/· Updated /);
  // Scoped to the macro's rows: Confluence's own page tree can list the same title.
  await expect(
    page.locator('[data-testid="related-page"]').getByRole('link', { name: f.p3.title }),
  ).toHaveAttribute('href', new RegExp(`/pages/${f.p3.id}(/|$)`));
  // Every label ignored: the "add labels" message, no list.
  await related.configure(f.h, {
    ignore: [f.labels.a, f.labels.b, f.labels.c].join(', '),
  });
  await relatedWhen(page, key, f.h.id, (v) =>
    expect(v.message).toBe('Add labels to this page to see related pages.'),
  );
});

test('RP-02 All spaces adds pages from other spaces, ranked with the rest', async ({
  page,
  related,
}) => {
  const f = await fixture(related, { x2: true, config: { space: 'all' } });
  const view = await relatedWhen(page, related.space.key, f.h.id, (v) =>
    expect(ranking(v)).toEqual([
      [f.p3.title, 3],
      [f.p2.title, 2],
      [f.x2.title, 2],
      [f.p2old.title, 2],
      [f.p1.title, 1],
    ]),
  );
  const x2 = view.rows.find((r) => r.title === f.x2.title);
  expect(x2.text).toContain(await related.spaceName(related.personal.id));
  // This space again: X2 goes, the rest stay as they were.
  await related.configure(f.h, { space: 'current', max: '5' });
  await relatedWhen(page, related.space.key, f.h.id, (v) =>
    expect(ranking(v)).toEqual([
      [f.p3.title, 3],
      [f.p2.title, 2],
      [f.p2old.title, 2],
      [f.p1.title, 1],
    ]),
  );
});

test('RP-04 the list follows the page’s labels on the next view', async ({ page, related }) => {
  const f = await fixture(related);
  const key = related.space.key;
  await relatedWhen(page, key, f.h.id, (v) => expect(ranking(v)).toHaveLength(4));
  // Add d: N joins with one; remove c: P1 goes and P3 shares two.
  await related.change(f.h.id, 'add', f.labels.d);
  await related.change(f.h.id, 'remove', f.labels.c);
  await relatedWhen(
    page,
    key,
    f.h.id,
    (v) =>
      expect(ranking(v)).toEqual([
        [f.p3.title, 2],
        [f.p2.title, 2],
        [f.p2old.title, 2],
        [f.n.title, 1],
      ]),
    120_000,
  );
});

test('RP-05 a page the viewer can’t see is neither listed nor counted', async ({
  page,
  pages,
  related,
}) => {
  const f = await fixture(related);
  await related.restrictToAdmin(f.p3.id);
  // Confluence itself refuses P3 to the member.
  const read = await related.calls.member(`/wiki/api/v2/pages/${f.p3.id}`);
  expect([403, 404]).toContain(read.status);
  const key = related.space.key;
  const view = await relatedWhen(pages.member, key, f.h.id, (v) =>
    expect(ranking(v)).toEqual([
      [f.p2.title, 2],
      [f.p2old.title, 2],
      [f.p1.title, 1],
    ]),
  );
  expect(JSON.stringify(view)).not.toContain(f.p3.title);
  // The administrator, who can view it, still sees P3 first.
  await relatedWhen(page, key, f.h.id, (v) => expect(ranking(v)[0]).toEqual([f.p3.title, 3]));
});

test('RP-03 a page drafted from a template lists pages sharing the template’s labels', async ({
  page,
  related,
}) => {
  const [a, b, c] = ['a', 'b', 'c'].map(related.label);
  const p2old = await related.page('P2-old', [a, b]);
  const p2 = await related.page('P2', [a, b]);
  const p3 = await related.page('P3', [a, b, c]);
  const p1 = await related.page('P1', [c]);
  await related.indexed([a, b, c], [p2old.id, p2.id, p3.id, p1.id]);
  const template = await related.template('Template', [a, b]);

  // A new page in the fixture space, then the editor's Templates panel.
  const draft = related.draftIntent();
  await page.goto(
    `${confluenceTarget().site}/wiki/create-content/page?spaceKey=${related.space.key}`,
  );
  await page.waitForURL(/\/pages\/edit-v2\/\d+/, { timeout: 60_000 });
  draft.made(page.url().match(/\/edit-v2\/(\d+)/)[1]);
  const draftId = page.url().match(/\/edit-v2\/(\d+)/)[1];
  await page
    .getByRole('button', { name: 'Only necessary' })
    .click({ timeout: 5000 })
    .catch(() => {});
  const search = page.getByPlaceholder('Search author, category, topic');
  if (!(await search.isVisible().catch(() => false)))
    await page.getByRole('button', { name: 'Templates' }).first().click();
  // Choosing the template in the panel applies it to the draft.
  await search.fill(template.marker);
  await page.getByText(template.title, { exact: true }).first().click();

  // The draft lists pages sharing the template's labels, ranked; never P1 or the template.
  await expect(page.locator('[data-testid="related-pages"]')).toBeVisible({ timeout: 60_000 });
  expect(ranking(await readMacro(page))).toEqual([
    [p3.title, 2],
    [p2.title, 2],
    [p2old.title, 2],
  ]);
  // Confluence copied the template's labels to the draft, which the list used.
  const labels = await related.calls.admin(`/wiki/api/v2/pages/${draftId}/labels?limit=250`);
  expect(labels.body.results.map((l) => l.name).sort()).toEqual([a, b].sort());
});

test('RP-07 in a personal space, This space lists that space’s pages only', async ({
  page,
  related,
}) => {
  const [a, b, c] = ['a', 'b', 'c'].map(related.label);
  const personal = { where: 'personal' };
  // Y2 in the fixture space shares a and b but is in another space.
  const y2 = await related.page('Y2', [a, b]);
  const p2 = await related.page('P2', [a, b], personal);
  const p3 = await related.page('P3', [a, b, c], personal);
  const p1 = await related.page('P1', [c], personal);
  const h = await related.host('H', [a, b, c], undefined, personal);
  await related.indexed([a, b, c], [y2.id, p2.id, p3.id, p1.id, h.id]);
  const view = await relatedWhen(page, related.personal.key, h.id, (v) =>
    expect(ranking(v)).toEqual([
      [p3.title, 3],
      [p2.title, 2],
      [p1.title, 1],
    ]),
  );
  expect(view.rows[0].text).toContain(await related.spaceName(related.personal.id));
});
