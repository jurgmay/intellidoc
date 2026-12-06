/** The most sequence numbers one list may name. */
export const MAX_SEQUENCES = 5000;

/**
 * Sequence numbers typed as a list: "12, 40-45, 301". Separators are commas, semicolons or spaces; a range is written with a hyphen. Gives the numbers in order, no repeats,
 * or an error in words for the operator.
 */
export function parseSequences(text: string): { sequences: number[]; error: string | null } {
  const seen = new Set<number>();
  for (const token of text.split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,9})(?:\s*[-–]\s*(\d{1,9}))?$/.exec(token);
    if (!m) return { sequences: [], error: `"${token}" is not a sequence number or a range such as 40-45.` };
    const from = Number(m[1]), to = m[2] === undefined ? from : Number(m[2]);
    if (from < 1) return { sequences: [], error: 'Sequence numbers start at 1.' };
    if (to < from) return { sequences: [], error: `"${token}" runs backwards. Write the lower number first.` };
    if (seen.size + (to - from + 1) > MAX_SEQUENCES) return { sequences: [], error: `At most ${MAX_SEQUENCES} mailpieces at a time.` };
    for (let n = from; n <= to; n++) seen.add(n);
  }
  return { sequences: [...seen].sort((a, b) => a - b), error: null };
}

/** The reverse: [1, 2, 3, 7] is "1-3, 7". */
export function formatSequences(seqs: readonly number[]): string {
  const s = [...new Set(seqs)].sort((a, b) => a - b), out: string[] = [];
  for (let i = 0; i < s.length;) {
    let j = i; while (j + 1 < s.length && s[j + 1] === s[j]! + 1) j++;
    out.push(j - i >= 2 ? `${s[i]}-${s[j]}` : s.slice(i, j + 1).join(', ')); i = j + 1;
  }
  return out.join(', ');
}
