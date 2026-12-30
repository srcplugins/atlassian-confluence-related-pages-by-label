// The Playwright fixture for Related Pages by Label's journeys. `related` opens a journaled run
// (support/related.mjs) and always cleans it up, also when an assertion failed.
//
// The test's own `page` and `confluence` act as the administrator (the API account);
// `pages.member` is the member's saved session as a browser page.
import {
  test as base,
  expect,
  confluenceCall,
  confluenceTarget,
} from '@srcplugins/atlassian-forge-test-framework/confluence';
import { relatedRun } from './related.mjs';

export const test = base.extend({
  sessions: async ({ browser }, use) => {
    const member = await browser.newContext({
      storageState: `${confluenceTarget().authDirectory}/member.json`,
      viewport: { width: 1440, height: 1100 },
    });
    try {
      await use({ member });
    } finally {
      await member.close();
    }
  },
  pages: async ({ sessions }, use) => {
    const member = await sessions.member.newPage();
    member.setDefaultTimeout(15_000);
    await use({ member });
  },
  related: async ({ confluence, sessions, page }, use, info) => {
    const related = await relatedRun({
      admin: confluence,
      member: confluenceCall(sessions.member.request),
    });
    const started = Date.now();
    try {
      await use(related);
    } finally {
      related.run.state.title = info.title;
      related.run.state.exerciseMs = Date.now() - started;
      related.run.state.testStatus = info.status;
      related.run.persist();
      if (info.status !== info.expectedStatus)
        await page
          .screenshot({ path: `${confluenceTarget().runs}/${related.run.state.runId}-failure.png` })
          .catch(() => {});
      await related.cleanup();
    }
  },
});
export { expect };
