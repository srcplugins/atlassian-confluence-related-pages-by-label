// Related pages for the page a macro sits on: its global labels, minus the ignored ones, matched
// against Confluence's label search as the viewer, ranked by how many labels each page shares.
import { UserError } from './shared/confluence.mjs';
import { isRecord } from './shared/response.mjs';
import { bounds, invalidOptions, notOnPage, signIn } from './messages';
export { UserError };

/** Bounds from the spec's Behavior and limits. */
const limits = { labels: 50, searchPage: 50, searches: 5 } as const;
const maximums = ['5', '10', '15', '20', '25'];
const decimalId = /^[1-9]\d{0,19}$/;

export interface Options {
  allSpaces: boolean;
  ignore: string[];
  max: number;
}

export interface RelatedPage {
  id: string;
  title: string;
  url: string;
  space: string;
  shared: number;
  /** Null when Confluence gave no valid update time. */
  updated: string | null;
}

export type Related =
  | { state: 'template' }
  | { state: 'not-page' }
  | { state: 'no-labels' }
  | {
      state: 'list';
      pages: RelatedPage[];
      /** Search results read: the window the ranking covers. */
      scanned: number;
      scanBound: boolean;
      labelBound: boolean;
      /** Results that matched but couldn't be read (no ID, title, link or labels). */
      skipped: boolean;
    };

export interface Confluence {
  labels(pageId: string): Promise<unknown>;
  search(query: { cql: string; limit: number; cursor?: string | undefined }): Promise<unknown>;
}

/** A config value as the side panel saved it: a string, or a selected option's value. */
function configValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (isRecord(value) && typeof value.value === 'string') return value.value;
  throw new UserError(invalidOptions);
}

/** The macro's options; a missing option means its default, anything else invalid fails. */
function readOptions(config: unknown): Options {
  if (config !== undefined && config !== null && !isRecord(config))
    throw new UserError(invalidOptions);
  const c = isRecord(config) ? config : {};
  const space = configValue(c.space) ?? 'current';
  if (space !== 'current' && space !== 'all') throw new UserError(invalidOptions);
  const max = configValue(c.max) ?? '10';
  if (!maximums.includes(max)) throw new UserError(invalidOptions);
  const ignoreText = configValue(c.ignore) ?? '';
  if (ignoreText.length > 2000) throw new UserError(invalidOptions);
  const ignore = [
    ...new Set(
      ignoreText
        .split(/[\s,]+/)
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (ignore.some((l) => l.length > 255)) throw new UserError(invalidOptions);
  return { allSpaces: space === 'all', ignore, max: Number(max) };
}

type Host = { state: 'template' } | { state: 'not-page' } | { id: string; spaceKey: string };

/**
 * The page the macro is on, from Forge's trusted context only. A saved template (`template.id`)
 * or a context without a page ID is the template placeholder; a blog post or live doc isn't a page.
 */
function hostPage(context: unknown): Host {
  if (!isRecord(context) || typeof context.accountId !== 'string' || !context.accountId.trim())
    throw new UserError(signIn);
  const extension = isRecord(context.extension) ? context.extension : {};
  if (isRecord(extension.template) && extension.template.id !== undefined)
    return { state: 'template' };
  const content = isRecord(extension.content) ? extension.content : {};
  if (typeof content.id !== 'string' || !decimalId.test(content.id)) return { state: 'template' };
  if (content.type !== 'page' || (content.subtype !== undefined && content.subtype !== null))
    return { state: 'not-page' };
  const space = isRecord(extension.space) ? extension.space : {};
  if (typeof space.key !== 'string' || !space.key.trim() || space.key.length > 255)
    throw new UserError(notOnPage);
  return { id: content.id, spaceKey: space.key };
}

const invalidLabels = () => new UserError('Confluence returned invalid labels.');
const invalidSearch = () => new UserError('Confluence returned invalid search results.');

/**
 * The host page's global label names, lower case, and whether it has more than one read returns:
 * only the first read's labels are used then, and the list says so.
 */
function hostLabels(body: unknown): { names: string[]; more: boolean } {
  if (!isRecord(body) || !Array.isArray(body.results)) throw invalidLabels();
  const names = body.results.map((label) => {
    if (!isRecord(label) || typeof label.name !== 'string' || !label.name) throw invalidLabels();
    if (label.prefix !== 'global') throw invalidLabels();
    return label.name.toLowerCase();
  });
  return { names, more: isRecord(body._links) && Boolean(body._links.next) };
}

/** CQL string literal: double quotes, with `\` and `"` escaped. */
const quote = (value: string) => `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`;

/**
 * A result's labels as `{ prefix, name }` records, in either form Confluence's schema allows (a
 * collection or a plain array), and whether the expansion was cut short (it holds at most 200).
 */
function resultLabels(metadata: unknown): { results: unknown[]; cut: boolean } | null {
  const labels = isRecord(metadata) ? metadata.labels : undefined;
  if (Array.isArray(labels)) return { results: labels, cut: false };
  if (!isRecord(labels) || !Array.isArray(labels.results)) return null;
  const cut =
    (isRecord(labels._links) && Boolean(labels._links.next)) ||
    (typeof labels.limit === 'number' && labels.results.length >= labels.limit) ||
    (typeof labels.size === 'number' && labels.results.length < labels.size);
  return { results: labels.results, cut };
}

/**
 * One search result: a page, 'skip' for one that can't be listed (no ID, title, link or labels),
 * or null for one that isn't a candidate (a live doc). A missing space name or update time leaves
 * that part blank. The link is the page's own when Confluence's would be too long for the macro.
 */
function candidate(
  result: unknown,
  base: string,
  labels: Set<string>,
): RelatedPage | 'skip' | null {
  if (!isRecord(result)) throw invalidSearch();
  if (result.type !== 'page') throw invalidSearch();
  if (result.subtype === 'live') return null;
  const read = resultLabels(result.metadata);
  const webui = isRecord(result._links) ? result._links.webui : undefined;
  if (
    typeof result.id !== 'string' ||
    !decimalId.test(result.id) ||
    typeof result.title !== 'string' ||
    !read ||
    typeof webui !== 'string' ||
    !webui.startsWith('/')
  )
    return 'skip';
  const space =
    isRecord(result.space) && typeof result.space.name === 'string' ? result.space.name : '';
  const history = isRecord(result.history) ? result.history : null;
  const when = history && isRecord(history.lastUpdated) ? history.lastUpdated.when : undefined;
  const updated = typeof when === 'string' && !Number.isNaN(Date.parse(when)) ? when : null;
  let shared = 0;
  for (const label of read.results) {
    if (!isRecord(label) || typeof label.name !== 'string') return 'skip';
    if (label.prefix === 'global' && labels.has(label.name.toLowerCase())) shared++;
  }
  // The search matched it on a label, so a cut expansion shares at least one past the cut.
  if (read.cut) shared = Math.max(shared, 1);
  const url = [base + webui, `${base}/pages/viewpage.action?pageId=${result.id}`].find(
    (link) => link.length <= bounds.url,
  );
  if (url === undefined) return 'skip';
  return {
    id: result.id,
    title: result.title.slice(0, bounds.text),
    url,
    space: space.slice(0, bounds.text),
    shared,
    updated: updated === null ? null : new Date(updated).toISOString(),
  };
}

const time = (updated: string | null) => (updated === null ? -Infinity : Date.parse(updated));

/** Most shared labels first, then the latest update (none last), then the lowest page ID. */
function rank(a: RelatedPage, b: RelatedPage) {
  if (a.shared !== b.shared) return b.shared - a.shared;
  const ta = time(a.updated);
  const tb = time(b.updated);
  if (ta !== tb) return tb > ta ? 1 : -1;
  return a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The cursor of a next link, or null when there is none. */
function nextCursor(body: Record<string, unknown>): string | null {
  const next = isRecord(body._links) ? body._links.next : undefined;
  if (next === undefined || next === null || next === '') return null;
  if (typeof next !== 'string') throw invalidSearch();
  const cursor = new URL(next, 'https://confluence.invalid').searchParams.get('cursor');
  if (!cursor) throw invalidSearch();
  return cursor;
}

export function createService({ confluence }: { confluence: Confluence }) {
  return {
    async related(context: unknown, payload?: unknown): Promise<Related> {
      if (payload !== undefined && (!isRecord(payload) || Object.keys(payload).length))
        throw new UserError('This macro does not accept custom inputs.');
      const host = hostPage(context);
      if ('state' in host) return host;
      const extension = isRecord(context) && isRecord(context.extension) ? context.extension : {};
      const options = readOptions(extension.config);

      const ignored = new Set(options.ignore);
      const read = hostLabels(await confluence.labels(host.id));
      const remaining = [...new Set(read.names)].filter((l) => !ignored.has(l)).sort();
      if (!remaining.length) return { state: 'no-labels' };
      const labels = remaining.slice(0, limits.labels);
      const wanted = new Set(labels);

      const cql = [
        'type = page',
        `label IN (${labels.map(quote).join(', ')})`,
        `id != ${host.id}`,
        ...(options.allSpaces ? [] : [`space = ${quote(host.spaceKey)}`]),
      ].join(' AND ');
      const query = `${cql} ORDER BY lastmodified DESC`;

      const found = new Map<string, RelatedPage>();
      let cursor: string | undefined;
      let scanned = 0;
      let scanBound = false;
      let skipped = false;
      for (let i = 0; i < limits.searches; i++) {
        const body = await confluence.search({ cql: query, limit: limits.searchPage, cursor });
        if (!isRecord(body) || !Array.isArray(body.results)) throw invalidSearch();
        const base = isRecord(body._links) ? body._links.base : undefined;
        if (body.results.length && (typeof base !== 'string' || !/^https:\/\/[^/]+/.test(base)))
          throw invalidSearch();
        scanned += body.results.length;
        for (const result of body.results) {
          const page = candidate(result, String(base), wanted);
          if (page === 'skip') skipped = true;
          // The host never lists itself; a page whose labels changed since search indexed it
          // shares none of them now.
          else if (page && page.id !== host.id && page.shared > 0) found.set(page.id, page);
        }
        const next = nextCursor(body);
        if (!next) break;
        // A next link that can't advance would read the same results again.
        if (next === cursor) throw invalidSearch();
        if (i === limits.searches - 1) scanBound = true;
        cursor = next;
      }
      const pages = [...found.values()].sort(rank).slice(0, options.max);

      return {
        state: 'list',
        pages,
        scanned,
        scanBound,
        labelBound: read.more || remaining.length > labels.length,
        skipped,
      };
    },
  };
}
