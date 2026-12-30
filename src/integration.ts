import type { FetchAPI } from '@forge/api';
import { confluenceReader } from './shared/confluence.mjs';

export interface ConfluenceDeps {
  api: Pick<FetchAPI, 'asUser'>;
  route: typeof import('@forge/api').route;
}

/** The expansions a result needs: its labels to count, its space's name and its last update. */
const expand = 'metadata.labels,space,history.lastUpdated';

export function createConfluence({ api, route }: ConfluenceDeps) {
  const read = confluenceReader(api);
  return {
    labels: (pageId: string) =>
      read(route`/wiki/api/v2/pages/${pageId}/labels?prefix=global&limit=250`),
    search({ cql, limit, cursor }: { cql: string; limit: number; cursor?: string | undefined }) {
      const query = new URLSearchParams({ cql, limit: String(limit), expand });
      if (cursor) query.set('cursor', cursor);
      return read(route`/wiki/rest/api/content/search?${query}`);
    },
  };
}
