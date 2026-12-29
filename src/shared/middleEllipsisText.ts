type MeasureText = (text: string) => number;
const mark = '…';
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

function graphemes(text: string): string[] {
  if (segmenter) return [...segmenter.segment(text)].map(value => value.segment);
  // Modern WebView2 has Intl.Segmenter; preserve common emoji/combining
  // sequences and flags even in an older browser's fallback.
  const output: string[] = [];
  let regional = 0;
  for (const code of text) {
    const previous = output.at(-1) ?? '';
    const isRegional = /^\p{Regional_Indicator}$/u.test(code);
    const joins = /^\p{Mark}$/u.test(code) || /^[\uFE0E\uFE0F\u{1F3FB}-\u{1F3FF}]$/u.test(code)
      || code === '\u200D' || previous.endsWith('\u200D') || (isRegional && regional % 2 === 1);
    if (previous && joins) output[output.length - 1] = previous + code;
    else output.push(code);
    regional = isRegional ? regional + 1 : 0;
  }
  return output;
}

function greatestFit(max: number, fits: (count: number) => boolean) {
  let lo = 0, hi = max;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Fit a full display name to the measured pixel width, retaining recognizable
 * start and finish (especially its extension). Never edit or return a path ID. */
export function middleEllipsis(text: string, width: number, measure: MeasureText): string {
  if (!text || width <= 0) return '';
  if (measure(text) <= width) return text;
  const markerWidth = measure(mark);
  if (markerWidth > width) return '';
  const parts = graphemes(text), total = parts.length;
  if (total < 2) return mark;
  const prefix = (count: number) => parts.slice(0, count).join('');
  const suffix = (count: number) => count ? parts.slice(-count).join('') : '';
  let dot = parts.lastIndexOf('.');
  // Preserve the useful compound archive extension where one is present.
  if (/\.(tar\.(gz|bz2|xz|zst|lz|lzma)|nii\.gz)$/i.test(text)) {
    dot = parts.slice(0,dot).lastIndexOf('.');
  }
  const suffixMin = dot > 0 && dot < total - 1 ? total - dot : 1;
  const budget = width - markerWidth;
  const requiredSuffix = suffix(suffixMin);
  if (measure(mark + requiredSuffix) > width) {
    // At extreme widths keeping the whole extension is physically impossible.
    // Keep as much of the true end as possible rather than overflowing the name.
    return mark + suffix(greatestFit(total - 1, n => measure(mark + suffix(n)) <= width));
  }
  const fullFit = (a: number, z: number) => a + z < total && measure(prefix(a) + mark + suffix(z)) <= width;
  // A leading grapheme is preferred whenever both it and the extension fit.
  const prefixMin = fullFit(1, suffixMin) ? 1 : 0;
  const suffixBudget = Math.max(measure(requiredSuffix), budget * 0.52);
  let a = Math.max(prefixMin, greatestFit(total - suffixMin - 1,
    n => measure(prefix(n)) <= Math.max(0, budget - suffixBudget)));
  while (a > prefixMin && !fullFit(a, suffixMin)) a--;
  let z = suffixMin + greatestFit(total - a - suffixMin - 1,
    n => fullFit(a, suffixMin + n));
  // Spend the remaining real pixels, trying the visually shorter side first.
  while (a + z < total - 1) {
    const usePrefix = measure(prefix(a)) <= measure(suffix(z));
    if (usePrefix && fullFit(a + 1, z)) a++;
    else if (fullFit(a, z + 1)) z++;
    else if (fullFit(a + 1, z)) a++;
    else break;
  }
  return prefix(a) + mark + suffix(z);
}
