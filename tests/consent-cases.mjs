// Inputs for the shared needs-consent contract (tests/consent.test.mjs): what reaches each host
// request. The macro reads the page's labels, then searches for pages that share them.
export const context = {
  extension: { type: 'macro', content: { id: '100', type: 'page' }, space: { key: 'KB' } },
};
export const resolvers = {
  related: {
    answers: [{ body: { results: [{ prefix: 'global', name: 'a' }], _links: {} } }],
  },
};
