import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Inline,
  Label,
  Link,
  List,
  ListItem,
  LoadingButton,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import { events, invoke } from '@forge/bridge';
import { readRelated, type Related, type RelatedPage } from './client';
import { finalRefusals } from './messages';
import { PublicResponseError } from './shared/response.mjs';

// Dates follow the viewer's Confluence language and time zone once the product context loads.
// An unknown zone keeps the language; an unknown language keeps the browser's.
function dateFormat(locale: unknown, timeZone: unknown) {
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' };
  const language = typeof locale === 'string' && locale ? locale.replace('_', '-') : undefined;
  const zone = typeof timeZone === 'string' && timeZone ? { timeZone } : {};
  for (const [lang, more] of [
    [language, zone],
    [language, {}],
  ] as const)
    try {
      return new Intl.DateTimeFormat(lang, { ...options, ...more });
    } catch {
      // Try the next, smaller choice.
    }
  return new Intl.DateTimeFormat(undefined, options);
}

type View =
  | { step: 'loading' }
  | { step: 'failed'; message: string; retrying: boolean }
  | { step: 'done'; related: Related };

/** Refusals of the page the macro is on: reading again won't change them. */
const refused = /^Confluence refused the request \(HTTP \d+\)\./;
/** A settings change in the editor reads again once the author pauses. */
const settingsPause = 500;

const sharedText = (n: number) => (n === 1 ? '1 shared label' : `${n} shared labels`);

function Result({ page, format }: { page: RelatedPage; format: Intl.DateTimeFormat }) {
  const parts = [
    page.space,
    sharedText(page.shared),
    page.updated === null ? '' : `Updated ${format.format(new Date(page.updated))}`,
  ].filter(Boolean);
  return (
    <ListItem>
      <Inline space="space.100" shouldWrap testId="related-page">
        <Link href={page.url}>{page.title}</Link>
        <Text>{parts.join(' · ')}</Text>
      </Inline>
    </ListItem>
  );
}

function Message({ text }: { text: string }) {
  return <Text testId="related-pages-message">{text}</Text>;
}

function Done({ related, format }: { related: Related; format: Intl.DateTimeFormat }) {
  switch (related.state) {
    case 'template':
      return <Message text="Related pages show here on pages created from this template." />;
    case 'not-page':
      return <Message text="Related pages by label works on pages only." />;
    case 'no-labels':
      return <Message text="Add labels to this page to see related pages." />;
    case 'list': {
      // The notes say what the list couldn't cover, also when it is empty; an empty list claims
      // that no page shares a label only when nothing was left out.
      const partial = related.scanBound || related.labelBound || related.skipped;
      return (
        <Stack space="space.100" testId="related-pages">
          {related.pages.length ? (
            <List type="unordered">
              {related.pages.map((page) => (
                <Result key={page.id} page={page} format={format} />
              ))}
            </List>
          ) : (
            <Message
              text={
                partial ? 'No related pages to list.' : "No other pages share this page's labels."
              }
            />
          )}
          {related.scanBound ? (
            <Text testId="related-pages-note">
              Ranked among the {related.scanned} most recently updated pages that share a label.
            </Text>
          ) : null}
          {related.labelBound ? (
            <Text testId="related-pages-note">Matched on 50 of this page&apos;s labels.</Text>
          ) : null}
          {related.skipped ? (
            <Text testId="related-pages-note">
              Some pages that share a label couldn&apos;t be read and aren&apos;t listed.
            </Text>
          ) : null}
        </Stack>
      );
    }
  }
}

function Macro() {
  const context = useProductContext();
  const [view, setView] = useState<View>({ step: 'loading' });
  const [reads, setReads] = useState(0);
  // Only the latest read may set the view: a settings change can start one while another runs.
  const latest = useRef(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const subscription = events.on('FORGE_CORE_MACRO_CONFIG_CHANGED', () => {
      clearTimeout(timer);
      timer = setTimeout(() => setReads((n) => n + 1), settingsPause);
    });
    return () => {
      clearTimeout(timer);
      void subscription.then((s) => s.unsubscribe());
    };
  }, []);
  useEffect(() => {
    const request = ++latest.current;
    // Try again keeps its button, busy, so keyboard focus stays on it.
    setView((current) =>
      current.step === 'failed' && current.retrying ? current : { step: 'loading' },
    );
    invoke<unknown>('related').then(
      (response) => {
        if (request !== latest.current) return;
        try {
          setView({ step: 'done', related: readRelated(response) });
        } catch (error) {
          setView({
            step: 'failed',
            retrying: false,
            message:
              error instanceof PublicResponseError
                ? error.message
                : 'Confluence returned an unexpected answer.',
          });
        }
      },
      () => {
        if (request === latest.current)
          setView({ step: 'failed', retrying: false, message: 'Connection failed. Try again.' });
      },
    );
  }, [reads]);

  if (view.step === 'loading') return <Spinner label="Loading related pages…" />;
  if (view.step === 'failed') {
    // Settings, license and sign-in refusals are states of their own, not load failures.
    if (finalRefusals.includes(view.message)) return <Message text={view.message} />;
    const retry = !refused.test(view.message);
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error" title="Related pages couldn't be loaded.">
          <Text testId="related-pages-error">{view.message}</Text>
        </SectionMessage>
        {retry ? (
          <Inline>
            <LoadingButton
              isLoading={view.retrying}
              onClick={() => {
                setView({ ...view, retrying: true });
                setReads((n) => n + 1);
              }}
            >
              Try again
            </LoadingButton>
          </Inline>
        ) : null}
      </Stack>
    );
  }
  return <Done related={view.related} format={dateFormat(context?.locale, context?.timezone)} />;
}

const spaces = [
  { label: 'This space', value: 'current' },
  { label: 'All spaces', value: 'all' },
];
const maximums = ['5', '10', '15', '20', '25'].map((n) => ({ label: n, value: n }));

// The side panel's options, saved in the macro (the resolver reads them from its context).
function Config() {
  return (
    <>
      <Label labelFor="related-space">Space</Label>
      <Select inputId="related-space" name="space" options={spaces} defaultValue={spaces[0]} />
      <Label labelFor="related-ignore">Labels to ignore</Label>
      {/* Pages made from a template all carry its labels; ignoring them keeps the ranking topical. */}
      <Textfield
        id="related-ignore"
        name="ignore"
        placeholder="The template's own labels, such as kb, how-to"
      />
      <Label labelFor="related-max">Maximum results</Label>
      <Select inputId="related-max" name="max" options={maximums} defaultValue={maximums[1]} />
    </>
  );
}

ForgeReconciler.render(<Macro />);
ForgeReconciler.addConfig(<Config />);
