// Response shapes shared by the tests: the
// resolver context of a macro on page 100 in space KB, the v2 labels answer and the v1 search
// answer with the three expansions the app asks for.
export const base = 'https://confluence.example/wiki';
export const context = (extension = {}) => ({
  accountId: 'synthetic-user',
  extension: {
    type: 'macro',
    isEditing: false,
    content: { id: '100', type: 'page' },
    space: { id: '7', key: 'KB' },
    ...extension,
  },
});
export const labels = (...names) => ({
  expect: { path: /^\/wiki\/api\/v2\/pages\/100\/labels\?/ },
  body: {
    results: names.map((name, i) => ({ id: `${i + 1}`, prefix: 'global', name })),
    _links: {},
  },
});
/** `names` entries like `my:a` carry that prefix; the rest are global. */
export const page = (id, title, names, when, more = {}) => ({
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
  space: { key: 'KB', name: 'Knowledge base' },
  history: { lastUpdated: { when } },
  _links: { webui: `/spaces/KB/pages/${id}` },
  ...more,
});
export const search = (results, next) => ({
  expect: { path: /^\/wiki\/rest\/api\/content\/search\?/ },
  body: { results, size: results.length, _links: { base, ...(next ? { next } : {}) } },
});
export const cql = (call) => new URL(call.path, 'https://x').searchParams.get('cql');
export const development = { environmentType: 'DEVELOPMENT' };
