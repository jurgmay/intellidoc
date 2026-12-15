import type { ActivityData, ActivityRow } from '../api/activity';

export type Stage = 'Making print files' | 'Processing' | 'Collecting chunks' | 'Waiting' | 'Awaiting PDF' | 'Failed' | 'Completed';
export interface ActivityLine {
  key: string; stage: Stage; /** The file this is about (shown in the Progress column). */ name: string; /** The customer's account name, when it is known (not for a file that has not been imported yet). */ account: string | null; /** Size of the PDF in bytes, when it has arrived and its size is known. */ pdfBytes: number | null; detail: string | null; progress: { done: number; total: number; unit: 'mailpieces' | 'items' } | null;
  /** When the work started and, once it has, ended (ISO); null when it has not started or the time is not known. */
  start: string | null; end: string | null;
  /** When a file arrived or a job started waiting (ISO), for how long it has been waiting; null when it is not waiting. */
  waitingSince: string | null;
  stalled: boolean;
  /** For a job waiting for more chunks: when its wait ends (ms, this computer's clock). */
  endsAt?: number;
  /**
   * The file name without its extension, lower case: what "Do next" is asked for. Only on lines that are waiting (in the inbox, awaiting the PDF, or waiting for print files).
   * `prioritised` is the place in the queue (1 = first) once it has been asked for; `prioritiseBlocked` says why it cannot be asked for.
   */
  stem?: string; prioritised?: number; prioritiseBlocked?: string;
  /** A job waiting for more chunks: its key (what Start now is asked for), and whether Start now has been pressed. */
  collectKey?: string; starting?: boolean;
  /** On a job that is still waiting (no print files yet, or no PDF yet): its number, which an administrator can delete it by. */
  deleteJobId?: number;
  /** On a failed row that can be tried again: the activity row and what it was. */
  retry?: { id: number; kind: 'Import' | 'PDF check' | 'Print files'; jobId: number | null; /** Every failed row this line stands for (the newest first), so a retry can clear them all. */ ids: number[] };
  /** On a failed row that stands for several failed attempts at the same work: each attempt, newest first (shown when the row is expanded). Absent for a single failure. */
  attempts?: { id: number; detail: string | null; start: string; end: string }[];
}

export const ORDER: Stage[] = ['Making print files', 'Processing', 'Collecting chunks', 'Waiting', 'Awaiting PDF', 'Failed', 'Completed'];
const FAILED_SHOWN_FOR_MS = 6 * 3_600_000;

/**
 * One list, in the order the work happens: what is running now, what is waiting in the inbox (in the order the watcher takes it), jobs whose XML
 * is in but whose PDF has not arrived, recent failures, and finished jobs at the bottom, newest first.
 */
const stemOf = (name: string): string => name.replace(/\.[^.]+$/, '').toLowerCase();

export function buildLines(d: ActivityData, now: number = Date.now()): ActivityLine[] {
  const lines: ActivityLine[] = [];
  // A finished job's own times are those of the import and PDF check that made it, found by the name they share.
  const doneByStem = new Map<string, { start: string; end: string }>();
  for (const r of d.recent.filter((x) => x.state === 'Done' && x.kind !== 'Print files' && x.finishedAt)) {
    const k = stemOf(r.label), seen = doneByStem.get(k);
    doneByStem.set(k, { start: seen && seen.start < r.startedAt ? seen.start : r.startedAt, end: seen && seen.end > r.finishedAt! ? seen.end : r.finishedAt! });
  }
  /** The size of each job's PDF, by the name its files share: from the newest finished import or PDF check that read the PDF. */
  const pdfSizes = new Map<string, number>();
  for (const r of d.recent) if (r.state === 'Done' && r.bytes !== null && r.bytes !== undefined && (r.kind === 'PDF check' || r.withPdf) && !pdfSizes.has(stemOf(r.label))) pdfSizes.set(stemOf(r.label), r.bytes);
  const pdfSizeOfJob = (j: { baseName: string } | undefined): number | null => (j ? pdfSizes.get(j.baseName.toLowerCase()) ?? null : null);
  /** The customer the watcher named from the XML before the job existed (a file that is waiting or being imported). */
  const early = (xml: string | null | undefined): string | null => (xml ? d.fileCustomers?.[xml.toLowerCase()] ?? null : null);
  const jobById = new Map(d.jobs.map((j) => [j.id, j]));
  const jobByStem = new Map(d.jobs.map((j) => [j.baseName.toLowerCase(), j]));
  /** The job an activity row is about: by its job number (print files) or by the name its XML and PDF share. */
  const jobOf = (r: { jobId: number | null; label: string }) => (r.jobId !== null ? jobById.get(r.jobId) : undefined) ?? jobByStem.get(stemOf(r.label));
  /** "Job 7: j7.pdf" is the print files row's label; the file name is what follows. */
  const fileOf = (r: { jobId: number | null; label: string }): string => (r.jobId !== null ? jobById.get(r.jobId)?.pdfFileName : undefined) ?? r.label.replace(/^Job \d+:\s*/, '');
  // Making the print files continues the job's line rather than adding one: it ends when the print files were last made.
  const printedAt = new Map<number, string>();
  for (const r of d.recent.filter((x) => x.state === 'Done' && x.kind === 'Print files' && x.jobId !== null && x.finishedAt)) {
    const seen = printedAt.get(r.jobId!);
    if (!seen || seen < r.finishedAt!) printedAt.set(r.jobId!, r.finishedAt!);
  }
  /** From the start of the import to the end of the last step: the PDF check, or making the print files when that came later. */
  const jobTimes = (jobId: number, imported: { start: string; end: string } | undefined, receivedAt: string): { start: string | null; end: string } => {
    const printed = printedAt.get(jobId);
    const end = printed && (!imported || printed > imported.end) ? printed : imported?.end ?? receivedAt;
    return { start: imported?.start ?? null, end };
  };
  const busy = new Set<string>();
  /** Jobs whose print files are being made now: the job's own line is this running line, not a second one. */
  const printingJobs = new Set<number>();
  for (const r of d.running) {
    busy.add(r.label.toLowerCase());
    const printing = r.kind === 'Print files';
    const printingJob = printing ? jobOf(r) : undefined;
    // Only one running line can be the job's row; a second one for the same job (two runs overlapping) is its own row, so no two rows share a key.
    const takesJobRow = !!printingJob && printingJob.status !== 'Awaiting PDF' && !printingJobs.has(printingJob.id);
    if (printingJob && printingJob.status !== 'Awaiting PDF') printingJobs.add(printingJob.id);
    // The running line keeps the job's own key, so the row waiting for its print files becomes the row making them.
    lines.push({ key: takesJobRow ? `c${printingJob!.id}` : `r${r.id}`, stage: printing ? 'Making print files' : 'Processing', name: fileOf(r), account: jobOf(r)?.customerName ?? early(r.label) ?? null, pdfBytes: printing ? pdfSizeOfJob(jobOf(r)) : r.withPdf || r.kind === 'PDF check' ? r.bytes ?? null : null, detail: r.stalled ? 'No progress for a while; the program doing this may have stopped.' : r.detail ?? (printing ? 'Starting.' : r.kind === 'PDF check' ? 'Checking the PDF.' : 'Importing the data.'),
      progress: r.total ? { done: r.done ?? 0, total: r.total, unit: printing ? 'mailpieces' : 'items' } : null, start: r.startedAt, end: null, waitingSince: null, stalled: r.stalled });
  }
  for (const c of d.collecting ?? []) {
    const left = Math.max(0, Math.round(((c.endsAt ?? now + c.secondsLeft * 1000) - now) / 1000));
    lines.push({ key: `w${c.key}`, stage: 'Collecting chunks', name: `${c.chunks} chunk${c.chunks === 1 ? '' : 's'} received`, account: c.label, pdfBytes: c.pdfBytes ?? null, collectKey: c.key, starting: c.starting === true,
      detail: c.starting ? 'Starting now, as requested.' : left > 0 ? `Waiting for more chunks. The job is complete in ${countdown(left)} unless another chunk arrives.` : 'No more chunks arrived; the job is being imported.',
      progress: null, start: c.lastChunkAt, end: null, waitingSince: null, stalled: false, endsAt: c.endsAt ?? now + c.secondsLeft * 1000 });
  }
  for (const f of d.inbox) {
    if ((f.xmlName && busy.has(f.xmlName.toLowerCase())) || (f.pdfName && busy.has(f.pdfName.toLowerCase()))) continue;
    lines.push({ key: `i${f.stem}`, stem: f.stem.toLowerCase(), stage: 'Waiting', name: f.xmlName ?? f.pdfName ?? f.stem, account: jobByStem.get(f.stem.toLowerCase())?.customerName ?? early(f.xmlName) ?? null, pdfBytes: f.pdfBytes, detail: f.xmlName ? (f.pdfName ? 'Ready' : 'Waiting for the PDF') + '.' : 'Waiting for the data.', progress: null, start: null, end: null, waitingSince: f.modifiedAt, stalled: false });
  }
  for (const j of d.jobs.filter((x) => x.status === 'Awaiting PDF')) {
    lines.push({ key: `j${j.id}`, deleteJobId: j.id, stem: j.baseName.toLowerCase(), stage: 'Awaiting PDF', name: j.pdfFileName, account: j.customerName, pdfBytes: null, detail: 'Data imported; waiting for the PDF file.', progress: null, start: null, end: null, waitingSince: j.receivedAt, stalled: false });
  }
  // The same work can fail again and again (the automatic print file maker tries a failed job every few minutes), so every failed row for the same
  // job, or the same file, becomes one line, newest attempt first, with the earlier attempts kept under it.
  /** The failed rows of one piece of work share a key: the job for print files, the file for an import or PDF check. */
  const workKey = (r: { kind: string; jobId: number | null; label: string }): string => (r.kind === 'Print files' ? `print:${r.jobId ?? r.label.toLowerCase()}` : `${r.kind}:${r.label.toLowerCase()}`);
  /** The job a row is about, when it is known: its job number, or the job whose file name it shares. */
  const jobIdOf = (r: { jobId: number | null; label: string }): number | null => jobOf(r)?.id ?? r.jobId;
  // A failure is only news until the same work has started again or succeeded. A newer row clears it when it is for the same work and is running or Done,
  // or when it is for the same job and is running (any step) or a PDF check that is Done (the PDF a failed job was waiting for has arrived).
  const newer = [...d.running, ...d.recent.filter((x) => x.state === 'Done')];
  const resolved = (f: ActivityRow): boolean => newer.some((x) => x.id > f.id && (workKey(x) === workKey(f) || (jobIdOf(f) !== null && jobIdOf(x) === jobIdOf(f) && (x.state === 'Running' || x.kind === 'PDF check'))));
  const failed = new Map<string, typeof d.recent>();
  for (const r of d.recent.filter((x) => x.state === 'Failed' && now - Date.parse(x.finishedAt ?? x.updatedAt) < FAILED_SHOWN_FOR_MS)) {
    if (resolved(r)) continue;
    const k = workKey(r);
    failed.set(k, [...(failed.get(k) ?? []), r]);
  }
  for (const [k, rows] of failed) {
    const r = rows.reduce((a, b) => (b.id > a.id ? b : a));   // the newest attempt
    const newestFirst = [...rows].sort((a, b) => b.id - a.id);
    lines.push({ key: `f:${k}`, stage: 'Failed', retry: { id: r.id, kind: r.kind, jobId: r.jobId, ids: newestFirst.map((x) => x.id) }, name: fileOf(r), account: jobOf(r)?.customerName ?? early(r.label) ?? null, pdfBytes: r.kind === 'PDF check' || r.withPdf ? r.bytes ?? pdfSizeOfJob(jobOf(r)) : pdfSizeOfJob(jobOf(r)), detail: r.detail, progress: null, start: r.startedAt, end: r.finishedAt ?? r.updatedAt, waitingSince: null, stalled: false,
      ...(rows.length > 1 ? { attempts: newestFirst.map((x) => ({ id: x.id, detail: x.detail, start: x.startedAt, end: x.finishedAt ?? x.updatedAt })) } : {}) });
  }
  for (const j of d.jobs.filter((x) => x.status !== 'Awaiting PDF' && !printingJobs.has(x.id)).sort((a, b) => b.id - a.id)) {
    const made = j.batchCount > 0 && j.composedBatchCount === j.batchCount;
    // Imported but no print files yet: it is still waiting, from when its last step finished.
    const waiting = j.status !== 'PDF Rejected' && j.composedBatchCount === 0;
    const times = jobTimes(j.id, doneByStem.get(j.baseName.toLowerCase()), j.receivedAt);
    lines.push({ key: `c${j.id}`, ...(waiting ? { deleteJobId: j.id, stem: j.baseName.toLowerCase(), ...(d.autoCompose === false ? { prioritiseBlocked: 'Print files are not made automatically at the moment (Settings), so there is no queue to move this up.' } : {}) } : {}), stage: j.status === 'PDF Rejected' ? 'Failed' : waiting ? 'Waiting' : 'Completed', name: j.pdfFileName, account: j.customerName, pdfBytes: pdfSizeOfJob(j), detail: j.status === 'PDF Rejected' ? `PDF rejected (${j.pdfError ?? 'no reason given'}).` : made ? 'Print files created.' : j.composedBatchCount > 0 ? `Print files created for ${j.composedBatchCount} of ${j.batchCount} batches.` : 'Waiting to create print files.',
      progress: null, start: waiting ? null : times.start, end: waiting ? null : times.end, waitingSince: waiting ? times.end : null, stalled: false });
  }
  // Work someone asked to be done next goes first within its stage, in the order asked; the rest keeps the order built above (the inbox is already in the watcher's order).
  const asked = (d.priorities ?? []).map((p) => p.toLowerCase());
  for (const l of lines) if (l.stem !== undefined && (l.stage === 'Waiting' || l.stage === 'Awaiting PDF')) { const at = asked.indexOf(l.stem); if (at >= 0) l.prioritised = at + 1; }
  const rank = (l: ActivityLine): number => l.prioritised ?? Number.MAX_SAFE_INTEGER;
  return lines.map((l, i) => ({ l, i })).sort((a, b) => ORDER.indexOf(a.l.stage) - ORDER.indexOf(b.l.stage) || rank(a.l) - rank(b.l) || a.i - b.i).map((x) => x.l);
}

/** Minutes and seconds left, e.g. 3:07. */
export const countdown = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
export const COLOUR: Record<Stage, string> = { 'Making print files': 'blue', Processing: 'blue', 'Collecting chunks': 'violet', Waiting: 'gray', 'Awaiting PDF': 'yellow', Failed: 'red', Completed: 'green' };
/** A file size the way Windows shows it: 1024-based, one decimal from KB up; blank when not known. */
export function sizeText(bytes: number | null): string {
  if (bytes === null) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 || i === 0 && v >= 10 ? 0 : 1)} ${units[i]}`;
}
export const clock = (iso: string | null): string => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
/** The Duration column: how long it has been running or waiting, or how long it took. */
export function durationText(l: ActivityLine, now: number): string {
  if (l.stage === 'Making print files' || l.stage === 'Processing') return l.start ? elapsed(l.start, now) : '';
  if (l.endsAt !== undefined) return `${countdown(Math.max(0, Math.round((l.endsAt - now) / 1000)))} left`;
  if (l.waitingSince) return `waiting ${elapsed(l.waitingSince, now)}`;
  return l.start && l.end ? elapsed(l.start, Date.parse(l.end)) : '';
}
export function elapsed(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
