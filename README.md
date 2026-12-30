# Related Pages by Label for Confluence

[![Check](https://github.com/srcplugins/atlassian-confluence-related-pages-by-label/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/srcplugins/atlassian-confluence-related-pages-by-label/actions/workflows/check.yml?query=branch%3Amain)

**Related pages for every page made from a template.**

Stop editing a related pages macro on every page. Place Related pages by label once in a template, and every page created from it lists the other pages that share its labels, the ones sharing the most first. Each reader sees only pages they can view, and the list follows the page's labels when they change.

[Website](https://srcplugins.com/plugins/atlassian/related-pages-by-label-for-confluence/)

## Features

- **One macro for every page.** Insert **Related pages by label** in the editor (type `/`), on a page or in a template. Each page reads its own labels when it's viewed, so pages made from the template need no setup of their own.
- **Ranked by shared labels.** Pages that share more of the page's labels come first, then the most recently updated. Each row shows the page's title as a link, its space, how many labels it shares and when it was last updated.
- **Set it once in the side panel.** **Space**: This space (default) or All spaces. **Labels to ignore**: label names, separated by commas or spaces, left out of matching. **Maximum results**: 5, 10 (default), 15, 20 or 25.

In a template, list the template's own labels under **Labels to ignore**. Confluence copies a template's labels to every page made from it, so otherwise every page from the template shares those labels, and the list fills with the most recently updated of them instead of the pages that share a topic.

Only pages and global labels count; blog posts, live docs and personal (`my:`) labels don't. The ranking covers up to 250 of the most recently updated pages that share a label, and at most 50 of the page's labels; when either limit is reached, the macro says so under the list. A label change shows on the next view, once Confluence's search has it.

For usage, limits and troubleshooting, see the [website documentation](https://srcplugins.com/plugins/atlassian/related-pages-by-label-for-confluence/).

## Changes to Confluence

- **Installation:** adds the **Related pages by label** macro to the editor.
- **Uninstallation:** pages and templates keep the macro and its settings in their content, but it no longer shows a list.

The app never changes pages, labels, templates or spaces. The macro's settings are saved in the page or template by Confluence when someone edits the macro.

## Permissions

| Scope | Purpose |
| --- | --- |
| `read:label:confluence` | Read the global labels of the page the macro is on, as you. |
| `read:page:confluence` | Read the global labels of the page the macro is on, as you. |
| `search:confluence` | Find the pages that share those labels, with their labels, space and last update, as you. |

Every request runs as the person viewing the page, so the list shows only pages they can view, and pages they can't view are never listed or counted. Seeing the macro needs **View** permission for the page's space and access to the page. The macro isn't supported for guests and anonymous viewers.

## Data

On each view the app reads the page's global labels and searches for pages that share them. Labels, titles, space names and update times are held only to answer that view. The app has no app storage; the macro's settings are stored in the page or template as the macro's parameters, with the page's versions. The app declares no external network access, and its logs hold no labels, titles or page IDs.

## Support

For questions, bug reports, or feature requests, email **support@srcplugins.com** or open an issue on [**GitHub**](https://github.com/srcplugins/atlassian-confluence-related-pages-by-label/issues).

## License

Licensed under the [Apache License 2.0](LICENSE.md).

Third-party components and licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
