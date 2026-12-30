// A journaled run for Related Pages by Label's journeys: disposable pages in the marked fixture
// space and in the administrator's personal space, some holding the macro.
// Every page is in the run's FixtureRun journal before the request that makes it, and cleanup
// rechecks each page's marker and space and purges it; labels and restrictions live on the run's
// pages and go with them. Labels are run-unique, so the only pages that share them are the run's.
import { randomUUID } from 'node:crypto';
import { FixtureRun, isRunMarker, markers } from '@srcplugins/atlassian-forge-test-framework/core';
import {
  changeLabel,
  confluenceTarget,
  expect,
  findSpace,
  installation,
  journalFile,
  pageAdapter,
  personalSpace,
  restrictPage,
} from '@srcplugins/atlassian-forge-test-framework/confluence';

const app = 'related-pages-by-label';
const moduleKey = 'related-pages-by-label-macro';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The macro's extension key names the app and the environment under test (its installation). */
function extensionKey() {
  const { appId, environmentId } = installation(app);
  return `${appId}/${environmentId}/static/${moduleKey}`;
}

/** ADF for a page holding the macro with the given options (`guestParams`, as the panel saves). */
function macroAdf(text, config) {
  const key = extensionKey();
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text }] },
      {
        type: 'extension',
        attrs: {
          extensionType: 'com.atlassian.ecosystem',
          extensionKey: key,
          parameters: {
            localId: randomUUID(),
            extensionId: `ari:cloud:ecosystem::extension/${key}`,
            extensionTitle: 'Related pages by label',
            ...(config ? { guestParams: config } : {}),
          },
          layout: 'default',
          localId: randomUUID(),
        },
      },
    ],
  };
}

/** The framework's page adapter, but creating the page with the macro in an ADF body. */
function macroPages(call, space, runId) {
  const base = pageAdapter(call, space, runId);
  return {
    ...base,
    async create(expected) {
      if (
        !isRunMarker(expected?.marker, runId) ||
        !expected.title.startsWith(`${expected.marker} `)
      )
        throw Error('Unmarked page fixture.');
      const { status, body } = await call('/wiki/api/v2/pages', 'POST', {
        spaceId: space.id,
        status: 'current',
        title: expected.title,
        body: {
          representation: 'atlas_doc_format',
          value: JSON.stringify(macroAdf('Synthetic data only.', expected.config)),
        },
      });
      if (status < 200 || status > 299) {
        throw Object.assign(Error(`Confluence page create refused (HTTP ${status}).`), {
          definitiveRejection: [400, 401, 403, 404, 409].includes(status),
        });
      }
      return { id: body?.id };
    },
  };
}

/** Space templates whose name starts with the run's marker, with a storage body and labels. */
function templates(call, space, runId) {
  const owned = (e) => isRunMarker(e?.marker, runId) && e.title?.startsWith(`${e.marker} `);
  const read = async (id) => {
    const { status, body } = await call(`/wiki/rest/api/template/${id}`);
    if (status === 404) return null;
    if (status !== 200) throw Error(`Template read refused (HTTP ${status}).`);
    return body;
  };
  const find = async (expected) => {
    const { status, body } = await call(
      `/wiki/rest/api/template/page?spaceKey=${space.key}&limit=200`,
    );
    if (status !== 200) throw Error(`Template list refused (HTTP ${status}).`);
    return (body?.results ?? [])
      .filter((t) => t.name === expected.title)
      .map((t) => ({ id: t.templateId }));
  };
  return {
    async create(expected) {
      if (!owned(expected)) throw Error('Unmarked template fixture.');
      const { status, body } = await call('/wiki/rest/api/template', 'POST', {
        name: expected.title,
        templateType: 'page',
        description: 'Synthetic data only.',
        space: { key: space.key },
        body: { storage: { value: expected.storage, representation: 'storage' } },
        labels: expected.labels.map((name) => ({ prefix: 'global', name })),
      });
      if (status < 200 || status > 299) {
        throw Object.assign(Error(`Template create refused (HTTP ${status}).`), {
          definitiveRejection: [400, 401, 403, 404, 409].includes(status),
        });
      }
      return { id: body?.templateId };
    },
    find,
    absent: async (e) => (await find(e)).length === 0,
    read,
    async verify(entry, current) {
      const t = current ?? (await read(entry.id));
      if (!owned(entry.expected) || t?.name !== entry.expected.title || t?.space?.key !== space.key)
        throw Error('Template ownership mismatch');
    },
    async remove(entry) {
      const { status } = await call(`/wiki/rest/api/template/${entry.id}`, 'DELETE');
      if (![200, 204].includes(status)) throw Error(`Template delete refused (HTTP ${status}).`);
    },
  };
}

/**
 * Unpublished drafts the run's browser made from its template, recorded before the browser makes
 * them; the ID comes from the editor's address. Cleanup deletes the draft by that ID once it is
 * confirmed to be a draft in the fixture space.
 */
function drafts(call, space) {
  const read = async (id) => {
    const { status, body } = await call(`/wiki/api/v2/pages/${id}?status=draft`);
    if (status === 404) return null;
    if (status !== 200) throw Error(`Draft read refused (HTTP ${status}).`);
    return body;
  };
  return {
    // A draft without a known ID can't be found by its marker: Confluence titles it "Untitled".
    find: async () => [],
    read,
    async verify(entry, current) {
      const d = current ?? (await read(entry.id));
      if (d?.status !== 'draft' || String(d.spaceId) !== space.id)
        throw Error('Draft ownership mismatch');
    },
    async remove(entry) {
      const { status } = await call(`/wiki/api/v2/pages/${entry.id}?draft=true`, 'DELETE');
      if (![200, 204].includes(status)) throw Error(`Draft delete refused (HTTP ${status}).`);
    },
  };
}

async function accountId(call) {
  const { status, body } = await call('/wiki/rest/api/user/current');
  if (status !== 200 || typeof body?.accountId !== 'string') throw Error('Account unavailable.');
  return body.accountId;
}

/** Opens a run; `calls` are `confluenceCall`s as the administrator and the member. */
export async function relatedRun({ admin, member }) {
  const runId = randomUUID();
  const journal = journalFile(runId);
  const space = await findSpace(admin, app);
  if (!space) throw Error('Fixture space missing: run forge-test prepare.');
  const personal = await personalSpace(admin);
  const run = FixtureRun.create({
    app,
    site: confluenceTarget().host,
    projectId: space.id,
    save: journal.save,
    adapters: {
      page: pageAdapter(admin, space, runId),
      macroPage: macroPages(admin, space, runId),
      personalMacroPage: macroPages(admin, personal, runId),
      personalPage: pageAdapter(admin, personal, runId),
      template: templates(admin, space, runId),
      draft: drafts(admin, space),
    },
    runId,
  });
  let count = 0;
  const tag = runId.slice(0, 8);
  const accounts = { admin: await accountId(admin), member: await accountId(member) };
  // Pages made in the same second would tie on their update time, so creates are a second apart.
  let lastCreate = 0;
  const create = async (kind, name, more = {}) => {
    await sleep(Math.max(0, lastCreate + 1100 - Date.now()));
    const marker = markers.runMarker(runId, ++count);
    const entry = await run.create(kind, { marker, title: `${marker} ${name}`, ...more });
    lastCreate = Date.now();
    return { id: entry.id, title: entry.expected.title };
  };
  const self = {
    run,
    space,
    personal,
    accounts,
    calls: { admin, member },
    /** A space's name, read as the administrator. */
    async spaceName(id) {
      const { status, body } = await admin(`/wiki/api/v2/spaces/${id}`);
      if (status !== 200 || typeof body?.name !== 'string') throw Error('Space unreadable.');
      return body.name;
    },
    /** A run-unique label name. */
    label: (name) => `rp${tag}-${name}`,
    /** A page with the given labels, in the fixture space (or `where: 'personal'`). */
    async page(name, labels, { where = 'fixture' } = {}) {
      const created = await create(where === 'personal' ? 'personalPage' : 'page', name);
      for (const l of labels) await self.change(created.id, 'add', l);
      return created;
    },
    /** A page holding the macro, with its options and labels (`where: 'personal'` as above). */
    async host(name, labels, config, { where = 'fixture' } = {}) {
      const kind = where === 'personal' ? 'personalMacroPage' : 'macroPage';
      const created = await create(kind, name, config ? { config } : {});
      for (const l of labels) await self.change(created.id, 'add', l);
      return created;
    },
    /** Adds or removes a label as the administrator; never repeated. */
    async change(pageId, action, name) {
      const result = await changeLabel(admin, pageId, action, name);
      run.check(`${action} ${name} on ${pageId}`, result.outcome);
      if (result.outcome !== 'applied') throw Error(`Label ${action} not applied.`);
    },
    /**
     * Replaces a run host's macro options with one page update as the administrator, recorded
     * before it is sent and never repeated; an uncertain answer is settled by reading the page.
     */
    async configure(host, config) {
      const read = await admin(`/wiki/api/v2/pages/${host.id}`);
      if (read.status !== 200 || read.body?.title !== host.title) throw Error('Host unreadable.');
      const version = read.body.version.number + 1;
      run.check(`configure ${host.id} v${version}`, 'sending');
      let status = null;
      try {
        ({ status } = await admin(`/wiki/api/v2/pages/${host.id}`, 'PUT', {
          id: host.id,
          status: 'current',
          title: host.title,
          body: {
            representation: 'atlas_doc_format',
            value: JSON.stringify(macroAdf('Synthetic data only.', config)),
          },
          version: { number: version },
        }));
      } catch {
        // Settled by the read below.
      }
      const after = await admin(`/wiki/api/v2/pages/${host.id}`);
      run.check(`configure ${host.id} v${version}`, after.body?.version?.number ?? after.status);
      if (after.body?.version?.number !== version) throw Error(`Update not applied (${status}).`);
    },
    /**
     * A space template holding the macro, with labels: its body is the storage form Confluence
     * writes for a page holding the macro (a run page without labels).
     */
    async template(name, labels) {
      const holder = await create('macroPage', `${name} source`);
      const read = await admin(`/wiki/api/v2/pages/${holder.id}?body-format=storage`);
      const storage = read.body?.body?.storage?.value;
      if (read.status !== 200 || !storage?.includes(moduleKey))
        throw Error('Macro storage unread.');
      const marker = markers.runMarker(runId, ++count);
      const entry = await run.create('template', {
        marker,
        title: `${marker} ${name}`,
        storage,
        labels,
      });
      return { id: entry.id, title: entry.expected.title, marker };
    },
    /**
     * Records the draft the browser is about to make before it is made; `made(id)` then records
     * its ID from the editor's address.
     */
    draftIntent() {
      const entry = {
        kind: 'draft',
        expected: {},
        status: 'creating',
        id: null,
        intended: new Date().toISOString(),
      };
      run.state.resources.push(entry);
      run.persist();
      return {
        made(id) {
          entry.id = String(id);
          entry.status = 'created';
          run.persist();
        },
      };
    },
    /** Lets only the administrator view and edit the page. */
    async restrictToAdmin(pageId) {
      const result = await restrictPage(admin, pageId, { read: [accounts.admin] });
      run.check(`restrict ${pageId}`, result.outcome);
      if (result.outcome !== 'applied') throw Error('Restriction not applied.');
    },
    /**
     * Waits until Confluence's label search, as `role`, returns exactly `ids` for these labels
     * (search lags label changes by about 30 s on a quiet site; past 120 s on a busy shared one).
     */
    async indexed(labels, ids, { role = 'admin', timeoutMs = 240_000 } = {}) {
      const cql = `label in (${labels.map((l) => `"${l}"`).join(',')}) and type = page`;
      const want = [...ids].sort();
      const started = Date.now();
      let got = [];
      while (Date.now() - started < timeoutMs) {
        const params = new URLSearchParams({ cql, limit: '100' });
        const { status, body } = await self.calls[role](`/wiki/rest/api/content/search?${params}`);
        if (status === 200) got = (body?.results ?? []).map((r) => r.id).sort();
        if (JSON.stringify(got) === JSON.stringify(want)) return Date.now() - started;
        await sleep(2000);
      }
      expect(got, 'Confluence search never showed the fixture pages').toEqual(want);
    },
    cleanup: () => run.cleanup(),
  };
  return self;
}
