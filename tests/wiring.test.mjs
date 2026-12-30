// The deployed entry point, src/index.ts, with the
// real @forge/resolver dispatch and the real @forge/api (its `route` and `asUser()`) over a fake
// Forge runtime. It pins what tests/boundary.test.mjs and tests/license.test.mjs cannot, because
// they inject `appContext` and the SDK double: that the manifest's handler exists, that the
// license checked is the one Forge reports for each invocation, that both reads leave as the
// user with the exact encoded path, and that a cursor survives Forge's real `route`.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { licenseStates } from './support/license-states.mjs';
import { runtime } from './support/forge-entry.mjs';

const manifest = parse(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
const licensedProduction = { environmentType: 'PRODUCTION', license: { active: true } };
const refusal = /has no active subscription on this site/;

// What Forge hands the function for the UI's `invoke('related')` (no payload) on page 100.
const invocation = (more = {}) => ({
  call: { functionKey: 'related' },
  context: {
    extension: { type: 'macro', content: { id: '100', type: 'page' }, space: { key: 'KB' } },
  },
  ...more,
});
const signedIn = { principal: { accountId: 'synthetic-user' } };
const hostLabels = (...names) => ({
  body: { results: names.map((name) => ({ prefix: 'global', name })), _links: {} },
});
const wikiBase = 'https://confluence.example/wiki';
const result = (id, names) => ({
  id,
  type: 'page',
  title: `T${id}`,
  metadata: { labels: { results: names.map((name) => ({ prefix: 'global', name })) } },
  space: { key: 'KB', name: 'Knowledge base' },
  history: { lastUpdated: { when: '2026-11-01T10:00:00.000Z' } },
  _links: { webui: `/spaces/KB/pages/${id}` },
});
const found = (results, next) => ({
  body: { results, _links: { base: wikiBase, ...(next ? { next } : {}) } },
});
// `type = page AND label IN ("a") AND id != 100 AND space = "KB" ORDER BY lastmodified DESC`,
// form-encoded by hand: space is +, and = ( ) " ! , are %3D %28 %29 %22 %21 %2C.
const searchPath =
  '/wiki/rest/api/content/search?cql=type+%3D+page+AND+label+IN+%28%22a%22%29+AND+id+%21%3D+100' +
  '+AND+space+%3D+%22KB%22+ORDER+BY+lastmodified+DESC&limit=50' +
  '&expand=metadata.labels%2Cspace%2Chistory.lastUpdated';

// The runtime exists before the module loads, as in Forge; getAppContext() outside it throws.
runtime(licensedProduction);
const entry = await import('../src/index.ts');

test('the manifest names the entry point, the macro, its configuration, licensing and scopes', () => {
  const [fn] = manifest.modules.function;
  const [file, name] = fn.handler.split('.');
  assert.equal(file, 'index');
  assert.equal(typeof entry[name], 'function', `src/index.ts exports no ${name}`);
  const [macro] = manifest.modules.macro;
  assert.equal(manifest.modules.macro.length, 1);
  assert.equal(macro.resolver.function, fn.key);
  // The side panel (spec, Features 2) needs classic configuration.
  assert.equal(macro.config, true);
  const resource = manifest.resources.find((r) => r.key === macro.resource);
  assert.ok(existsSync(new URL(`../${resource.path}`, import.meta.url)), resource.path);
  assert.equal(manifest.app.licensing.enabled, true);
  // Spec, Verified APIs and scopes: these three, no write scope.
  assert.deepEqual(manifest.permissions.scopes, [
    'read:page:confluence',
    'read:label:confluence',
    'search:confluence',
  ]);
  assert.deepEqual(Object.keys(manifest.modules).sort(), ['function', 'macro']);
});

test('a licensed view makes the two reads as the user, with the exact encoded paths', async () => {
  const requests = runtime(licensedProduction, hostLabels('a'), found([result('201', ['a'])]));
  assert.deepEqual(await entry.handler(invocation(), signedIn), {
    ok: true,
    value: {
      state: 'list',
      pages: [
        {
          id: '201',
          title: 'T201',
          url: `${wikiBase}/spaces/KB/pages/201`,
          space: 'Knowledge base',
          shared: 1,
          updated: '2026-11-01T10:00:00.000Z',
        },
      ],
      scanned: 1,
      scanBound: false,
      labelBound: false,
      skipped: false,
    },
  });
  assert.deepEqual(requests, [
    {
      provider: 'user',
      remote: 'confluence',
      path: '/wiki/api/v2/pages/100/labels?prefix=global&limit=250',
      method: 'GET',
    },
    { provider: 'user', remote: 'confluence', path: searchPath, method: 'GET' },
  ]);
});

test('the license checked is the one Forge reports for each invocation, before any request', async () => {
  for (const [state, app, allowed] of licenseStates) {
    const requests = runtime(structuredClone(app), hostLabels());
    const answer = await entry.handler(invocation(), signedIn);
    if (allowed) {
      assert.deepEqual(answer, { ok: true, value: { state: 'no-labels' } }, state);
      assert.equal(requests.length, 1, state);
    } else {
      assert.equal(answer.ok, false, state);
      assert.match(answer.error, refusal, state);
      assert.equal(requests.length, 0, `${state}: nothing is read without a license`);
    }
  }
});

test('nothing a client can send stands in for the license or the viewer', async () => {
  const unlicensed = { environmentType: 'PRODUCTION', license: { active: false } };
  for (const request of [
    invocation({
      call: {
        functionKey: 'related',
        payload: { license: { active: true }, environmentType: 'DEVELOPMENT' },
      },
    }),
    { ...invocation(), context: { ...invocation().context, license: { active: true } } },
  ]) {
    const requests = runtime(unlicensed, hostLabels());
    // The license in the function's second argument is the resolver context's, not the check's.
    const answer = await entry.handler(request, { ...signedIn, license: { active: true } });
    assert.equal(answer.ok, false);
    assert.match(answer.error, refusal);
    assert.equal(requests.length, 0);
  }
  // An accountId in the front-end context is not the signed-in user: Forge's principal is.
  const requests = runtime(licensedProduction, hostLabels());
  const forged = { ...invocation(), context: { ...invocation().context, accountId: 'forged' } };
  assert.deepEqual(await entry.handler(forged, {}), {
    ok: false,
    error: 'Sign in to Confluence to see related pages.',
  });
  assert.equal(requests.length, 0);
});

test('a payload sent to the real dispatch is refused before any request', async () => {
  const requests = runtime(licensedProduction, hostLabels());
  const answer = await entry.handler(
    invocation({ call: { functionKey: 'related', payload: { pageId: '999' } } }),
    signedIn,
  );
  assert.deepEqual(answer, { ok: false, error: 'This macro does not accept custom inputs.' });
  assert.equal(requests.length, 0);
});

test("Forge's missing-consent error leaves the handler uncaught, so Forge can prompt", async () => {
  const requests = runtime(licensedProduction, {
    status: 401,
    proxyError: 'NEEDS_AUTHENTICATION_ERR',
  });
  await assert.rejects(entry.handler(invocation(), signedIn), { name: 'NEEDS_AUTHENTICATION_ERR' });
  assert.equal(requests.length, 1, 'not retried, and no search is made');
});

test('a page ID that is not a decimal string never reaches a request', async () => {
  for (const id of ['100/../../../rest/api/user', '100?expand=x', '100 OR 1=1', '１００']) {
    const requests = runtime(licensedProduction, hostLabels());
    const answer = await entry.handler(
      {
        call: { functionKey: 'related' },
        context: { extension: { content: { id, type: 'page' }, space: { key: 'KB' } } },
      },
      signedIn,
    );
    assert.deepEqual(answer, { ok: true, value: { state: 'template' } }, id);
    assert.equal(requests.length, 0, id);
  }
});

// The cursor in a next link is form-encoded; what goes back must decode to the same value.
// Left: the next link's raw cursor. Right: the cursor as the second search sends it, derived by
// hand (a raw + is a space in a form-encoded query, so it goes back as +).
const cursors = [
  ['_f_NTA%3D_sa_WyJcdDEyMyBcIl0%3D', '_f_NTA%3D_sa_WyJcdDEyMyBcIl0%3D'],
  ['a%2Bb%2Fc%3D%3D', 'a%2Bb%2Fc%3D%3D'],
  ['a/b==', 'a%2Fb%3D%3D'],
  ['a+b', 'a+b'],
  ['100%25', '100%25'],
  ['a%26b%3Dc', 'a%26b%3Dc'],
];
test('a cursor with +, /, = or % goes back to Confluence unchanged in value', async () => {
  for (const [raw, sent] of cursors) {
    const next = `/rest/api/content/search?cql=x&limit=50&cursor=${raw}&expand=y`;
    const requests = runtime(
      licensedProduction,
      hostLabels('a'),
      found([result('201', ['a'])], next),
      found([result('202', ['a'])]),
    );
    const answer = await entry.handler(invocation(), signedIn);
    assert.deepEqual(
      answer.value.pages.map((p) => p.id),
      ['201', '202'],
      raw,
    );
    assert.equal(requests.length, 3);
    assert.equal(requests[1].path, searchPath);
    assert.equal(requests[2].path, `${searchPath}&cursor=${sent}`, raw);
  }
});
