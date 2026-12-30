// The macro as a viewer sees it. UI Kit macros render in Confluence's own page, not in a frame,
// so the list and its messages are found by their test IDs.
import { confluenceTarget } from '@srcplugins/atlassian-forge-test-framework/confluence';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shown =
  '[data-testid="related-pages"], [data-testid="related-pages-message"], [data-testid="related-pages-error"]';

/** What the macro shows once loaded: `{ rows: [{ title, shared, text }], message, error }`. */
export async function readMacro(page) {
  await page.locator(shown).first().waitFor({ timeout: 60_000 });
  const rows = [];
  for (const row of await page.locator('[data-testid="related-page"]').all()) {
    const text = (await row.innerText()).replace(/\s+/g, ' ').trim();
    const title = (await row.getByRole('link').innerText()).trim();
    const shared = Number(text.match(/(\d+) shared labels?/)?.[1] ?? NaN);
    rows.push({ title, shared, text });
  }
  const text = async (id) => {
    const el = page.locator(`[data-testid="${id}"]`);
    return (await el.count()) ? (await el.first().innerText()).trim() : null;
  };
  return {
    rows,
    message: await text('related-pages-message'),
    error: await text('related-pages-error'),
  };
}

/** Opens a page holding the macro and reads what the macro shows. */
async function openRelated(page, spaceKey, pageId) {
  await page.goto(`${confluenceTarget().site}/wiki/spaces/${spaceKey}/pages/${pageId}`, {
    waitUntil: 'domcontentloaded',
  });
  return readMacro(page);
}

/**
 * Reopens the page until `check` passes on what the macro shows (Confluence's search lags label
 * changes), then returns it; the last failure is rethrown after `timeoutMs`. A failure shown by
 * the macro is never waited out: it fails at once with its text.
 */
export async function relatedWhen(page, spaceKey, pageId, check, timeoutMs = 90_000) {
  const started = Date.now();
  for (;;) {
    const view = await openRelated(page, spaceKey, pageId);
    if (view.error !== null) throw Error(`The macro showed a failure: ${view.error}`);
    try {
      check(view);
      return view;
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error;
      await sleep(5000);
    }
  }
}

/** Titles with their shared-label counts, as the list shows them. */
export const ranking = (view) => view.rows.map(({ title, shared }) => [title, shared]);
