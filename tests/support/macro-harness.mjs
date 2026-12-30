// Runs the real src/macro.tsx through the real
// @forge/react reconciler against a fake host bridge, offline:
// - Node strips types from .ts but can't read .tsx, so a load hook transpiles .tsx with the
//   project's TypeScript (classic JSX: the file imports React).
// - Forge bundles the resource; the bundler gives `import ForgeReconciler from '@forge/react'`
//   the package's `exports.default`. A resolve hook applies that rule to the @forge packages the
//   .tsx file imports.
// - The host bridge is `globalThis.__bridge.callBridge`, which @forge/bridge captures at load:
//   `reconcile` (the rendered tree), `getContext`, `invoke` and `on` (event subscription).
import { registerHooks, createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const bundled = (name) => {
  const names = Object.keys(require(name)).filter(
    (k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== 'default',
  );
  return `data:text/javascript,${encodeURIComponent(`
    import { createRequire } from 'node:module';
    const m = createRequire(${JSON.stringify(import.meta.url)})(${JSON.stringify(name)});
    export default m && m.__esModule ? m.default : m;
    ${names.map((k) => `export const ${k} = m[${JSON.stringify(k)}];`).join('\n')}
  `)}`;
};

let session = null;
Object.assign(globalThis, { self: globalThis });
globalThis.__bridge = {
  callBridge: (cmd, data) => {
    if (!session) throw Error(`bridge call outside a session: ${cmd}`);
    return session.bridge(cmd, data);
  },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? '';
    if (/\.tsx(\?.*)?$/.test(parent)) {
      if (/^@forge\/(react|bridge)$/.test(specifier))
        return { url: bundled(specifier), shortCircuit: true };
      if (/^\.{1,2}\/[^.]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!/\.tsx(\?.*)?$/.test(url)) return nextLoad(url, context);
    const source = readFileSync(fileURLToPath(url.replace(/\?.*$/, '')), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    });
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const walk = (node, visit) => {
  if (!node) return;
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
};
let runs = 0;

/**
 * Mounts the macro. `answer(n)` is what the n-th `invoke('related')` (1-based) returns: a value,
 * a promise, or a function result; every call is recorded in `ui.invokes`. `productContext` is
 * what `view.getContext()` gives the UI (locale, timezone).
 * @param {{ answer: (n: number) => unknown, productContext?: object, macro?: string }} options
 */
export async function mount({ answer, productContext = {}, macro = '../../src/macro.tsx' }) {
  const ui = { doc: null, config: null, invokes: [], listeners: [], unsubscribed: 0, errors: [] };
  ui.bridge = async (cmd, data) => {
    if (cmd === 'reconcile') {
      if (data.forgeDoc.type === 'MacroConfig') ui.config = data.forgeDoc;
      else ui.doc = data.forgeDoc;
      return undefined;
    }
    if (cmd === 'getContext') return structuredClone(productContext);
    if (cmd === 'invoke') {
      ui.invokes.push({ functionKey: data.functionKey, payload: data.payload });
      return answer(ui.invokes.length);
    }
    if (cmd === 'on') {
      const listener = { event: data.event, callback: data.callback, active: true };
      ui.listeners.push(listener);
      return {
        unsubscribe: () => {
          listener.active = false;
          ui.unsubscribed++;
        },
      };
    }
    if (cmd === 'onError') {
      ui.errors.push(data?.error);
      return undefined;
    }
    throw Error(`Unexpected bridge call: ${cmd}`);
  };
  session = ui;
  await import(`${new URL(macro, import.meta.url).href}?run=${++runs}`);
  await tick(5);

  ui.all = (type, root = ui.doc) => {
    const found = [];
    walk(root, (node) => node.type === type && found.push(node));
    return found;
  };
  ui.textOf = (node) => {
    let text = '';
    walk(node, (x) => x.type === 'String' && (text += x.props.text));
    return text;
  };
  /** Text of the nodes carrying this test ID, in document order. */
  ui.byTestId = (id) => {
    const found = [];
    walk(ui.doc, (node) => node.props?.testId === id && found.push(ui.textOf(node)));
    return found;
  };
  /** Fires a host event to the subscribers still subscribed. */
  ui.emit = async (event, payload) => {
    for (const l of ui.listeners) if (l.active && l.event === event) l.callback(payload);
    await tick(5);
  };
  /** What a person sees, by state. */
  ui.shown = () => {
    const spinner = ui.all('Spinner')[0];
    const failure = ui.all('SectionMessage')[0];
    return {
      loading: spinner ? spinner.props.label : null,
      failure: failure
        ? {
            appearance: failure.props.appearance,
            title: failure.props.title,
            text: ui.byTestId('related-pages-error')[0] ?? null,
            buttons: ui
              .all('LoadingButton')
              .map((b) => (b.props.isLoading ? `${ui.textOf(b)} (busy)` : ui.textOf(b))),
          }
        : null,
      message: ui.byTestId('related-pages-message')[0] ?? null,
      rows: ui.all('ListItem').map((item) => {
        const link = ui.all('Link', item)[0];
        return {
          title: link ? ui.textOf(link) : null,
          href: link?.props.href ?? null,
          text: ui.textOf(ui.all('Text', item)[0]),
        };
      }),
      notes: ui.byTestId('related-pages-note'),
    };
  };
  ui.press = async (label) => {
    const button = ui.all('LoadingButton').find((b) => ui.textOf(b) === label);
    if (!button) throw Error(`No button "${label}"`);
    button.props.onClick();
    await tick(5);
  };
  return ui;
}

/** A promise the test settles by hand, for answers that arrive out of order. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
