/** What decides whether a batch can be docketed. Both stores use it, so the tests of one hold for the other. */
export interface DocketFacts {
  status: string;
  jobStatus: string;
  pdfError: string | null;
  docketedAt: string | null;
  mailingDate: string;
  /** Today in UK time, as YYYY-MM-DD. */
  today: string;
  /** Sequence numbers of mailpieces left off its docket and not docketed yet. */
  heldSequences?: number[];
}

const dateText = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Nothing is docketed twice or after cancelling, and nothing before the job's PDF has arrived (the production gate). A batch that is not yet Enclosed is allowed, with a warning, because nothing in IntelliDoc records printing or enclosing yet. */
export function docketVerdict(f: DocketFacts): { canDocket: boolean; reason: string | null; warning: string | null } {
  if (f.status === 'Docketed' && f.heldSequences && f.heldSequences.length > 0) {
    return { canDocket: true, reason: null, warning: `Docketed on ${f.docketedAt ? dateText(f.docketedAt) : 'an earlier day'} without ${f.heldSequences.length === 1 ? 'mailpiece' : 'mailpieces'} ${formatSequences(f.heldSequences)}; docketing now puts ${f.heldSequences.length === 1 ? 'it' : 'them'} on today's docket.` };
  }
  if (f.status === 'Docketed') return { canDocket: false, reason: f.docketedAt ? `Already docketed on ${dateText(f.docketedAt)}.` : 'Already docketed.', warning: null };
  if (f.status === 'Cancelled') return { canDocket: false, reason: 'The batch was cancelled.', warning: null };
  if (f.jobStatus === 'Awaiting PDF') return { canDocket: false, reason: 'Waiting for the PDF of its job.', warning: null };
  if (f.jobStatus !== 'Received') return { canDocket: false, reason: `The PDF of its job was rejected${f.pdfError ? ` (${f.pdfError})` : ''}.`, warning: null };
  const warnings: string[] = [];
  if (f.mailingDate > f.today) warnings.push(`Its mailing date is ${dateText(f.mailingDate)}, later than today.`);
  if (f.status !== 'Enclosed') warnings.push(`It has not been recorded as enclosed (status ${f.status}).`);
  return { canDocket: true, reason: null, warning: warnings.length ? warnings.join(' ') : null };
}

/** Sequence numbers as a short list, runs written as ranges: [1, 2, 3, 7] is "1-3, 7". */
export function formatSequences(seqs: readonly number[]): string {
  const s = [...new Set(seqs)].sort((a, b) => a - b), out: string[] = [];
  for (let i = 0; i < s.length;) {
    let j = i; while (j + 1 < s.length && s[j + 1] === s[j]! + 1) j++;
    out.push(j - i >= 2 ? `${s[i]}-${s[j]}` : s.slice(i, j + 1).join(', ')); i = j + 1;
  }
  return out.join(', ');
}
