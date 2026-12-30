import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { confluenceContract } from './support/confluence-contract.mjs';
import { licenseStates } from './support/license-states.mjs';
const { registerResolvers } = await import('../src/resolvers.ts');

const context = {
  accountId: 'synthetic-user',
  extension: { content: { id: '100', type: 'page' }, space: { id: '7', key: 'KB' } },
};
const labels = { body: { results: [], _links: {} } };
const refusal = /has no active subscription on this site\. A site administrator can subscribe/;

test('the macro resolver runs only for a licensed installation, and checks before it reads', async () => {
  for (const [state, app, allowed] of licenseStates) {
    const sdk = confluenceContract(labels);
    const result = await registerResolvers({
      ...sdk,
      appContext: () => structuredClone(app),
    }).related({ context });
    if (allowed) assert.deepEqual(result, { ok: true, value: { state: 'no-labels' } }, state);
    else {
      assert.equal(result.ok, false, state);
      assert.match(result.error, refusal, state);
      assert.equal(sdk.calls.length, 0, state);
    }
  }
});
