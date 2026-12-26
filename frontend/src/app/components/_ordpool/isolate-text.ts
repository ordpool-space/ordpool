/**
 * Text someone else chose, kept apart from the text around it, so its
 * direction (a right-to-left override, for example) ends with it: Unicode's
 * FIRST STRONG ISOLATE before and POP DIRECTIONAL ISOLATE after it. `<bdi>`
 * does the same in a template and is the choice there; this one is for a
 * plain string and for a translated block, whose id depends on its elements.
 */
export function isolateText(text: string | null | undefined): string {
  return text ? `\u2068${text}\u2069` : '';
}
