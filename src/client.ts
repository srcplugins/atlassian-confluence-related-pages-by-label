// Reader for the `related` resolver's response: the UI renders only values of the expected shape.
import { bounds } from './messages';
import { isRecord, isText, unwrapResponse } from './shared/response.mjs';

export interface RelatedPage {
  id: string;
  title: string;
  url: string;
  space: string;
  shared: number;
  updated: string | null;
}

export type Related =
  | { state: 'template' | 'not-page' | 'no-labels' }
  | {
      state: 'list';
      pages: RelatedPage[];
      scanned: number;
      scanBound: boolean;
      labelBound: boolean;
      skipped: boolean;
    };

const invalid = () => Error('Invalid response');

function readPage(value: unknown): RelatedPage {
  if (
    !isRecord(value) ||
    !isText(value.id, 20) ||
    !/^[1-9]\d*$/.test(value.id) ||
    !isText(value.title, bounds.text) ||
    !isText(value.url, bounds.url) ||
    !value.url.startsWith('https://') ||
    !isText(value.space, bounds.text) ||
    typeof value.shared !== 'number' ||
    !Number.isInteger(value.shared) ||
    value.shared < 1 ||
    value.shared > 50 ||
    (value.updated !== null &&
      (!isText(value.updated, 40) || Number.isNaN(Date.parse(value.updated))))
  )
    throw invalid();
  return {
    id: value.id,
    title: value.title,
    url: value.url,
    space: value.space,
    shared: value.shared,
    updated: value.updated,
  };
}

/** The related pages the macro shows. A malformed envelope or value throws. */
export function readRelated(response: unknown): Related {
  const value = unwrapResponse(response);
  if (!isRecord(value)) throw invalid();
  if (value.state === 'template' || value.state === 'not-page' || value.state === 'no-labels')
    return { state: value.state };
  if (
    value.state !== 'list' ||
    !Array.isArray(value.pages) ||
    value.pages.length > 25 ||
    typeof value.scanned !== 'number' ||
    !Number.isInteger(value.scanned) ||
    value.scanned < 0 ||
    value.scanned > 250 ||
    typeof value.scanBound !== 'boolean' ||
    typeof value.labelBound !== 'boolean' ||
    typeof value.skipped !== 'boolean'
  )
    throw invalid();
  return {
    state: 'list',
    pages: value.pages.map(readPage),
    scanned: value.scanned,
    scanBound: value.scanBound,
    labelBound: value.labelBound,
    skipped: value.skipped,
  };
}
