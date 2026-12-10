/** Resolve only literal occurrences inside the text actually supplied to the model. */
export function resolveQuoteRange(
  text: string,
  offset: number,
  quote: string,
  hinted: number | undefined,
  allowed: (start: number, end: number) => boolean = () => true,
) {
  if (!quote) return;
  if (
    hinted !== undefined &&
    hinted >= offset &&
    text.startsWith(quote, hinted - offset) &&
    allowed(hinted, hinted + quote.length)
  )
    return { start: hinted, end: hinted + quote.length };
  let match: number | undefined;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    const start = offset + at;
    if (!allowed(start, start + quote.length)) continue;
    if (match !== undefined) return;
    match = start;
  }
  if (match !== undefined) return { start: match, end: match + quote.length };
}
