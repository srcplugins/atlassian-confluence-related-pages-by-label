// Texts and bounds the resolver and the macro share, so both sides agree on them.

/** Refusals that reading again can't change: the macro shows them without "Try again". */
export const invalidOptions = "This macro's settings aren't valid. Edit the macro to fix them.";
export const unlicensed =
  'Related Pages by Label for Confluence has no active subscription on this site. A site administrator can subscribe in Atlassian Administration.';
export const signIn = 'Sign in to Confluence to see related pages.';
export const notOnPage = 'Open this macro on a Confluence page.';
export const finalRefusals: readonly string[] = [invalidOptions, unlicensed, signIn, notOnPage];

/** The longest link and text (title, space name) a listed page may carry. */
export const bounds = { url: 2000, text: 1000 } as const;
