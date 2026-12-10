import type { FastifyInstance } from 'fastify';
import { NotFoundError } from '../errors.js';
import { renderProductionSummary } from '../../../ingest/src/productionSummary/pdf.js';
import { summaryFileName } from '../../../ingest/src/productionSummary/data.js';
import { buildMarginReport, buildUsageReport } from './aggregate.js';
import { marginPdf } from './marginPdf.js';
import { usagePdf } from './pdf.js';
import type { ReportStore } from './types.js';
import { parseSummaryDate, parseUsageQuery } from './validate.js';

export function reportRoutes(app: FastifyInstance, store: ReportStore, now: () => Date = () => new Date()): void {
  const build = async (raw: unknown) => {
    const q = parseUsageQuery(raw as Record<string, unknown>);
    const found = await store.usageLines(q);
    if (!found) throw new NotFoundError('That invoicing account does not exist.');
    return buildUsageReport(found.account, q.from, q.to, found.lines);
  };
  app.get('/api/reports/invoicing-accounts', async () => ({ rows: await store.invoicingAccounts() }));
  app.get('/api/reports/usage', async (req) => build(req.query));
  // The production summary: the batches to be mailed on a date, for production. The same report the watcher makes each morning (Settings, Production summary).
  app.get('/api/reports/production-summary', async (req) => store.productionSummary(parseSummaryDate(req.query as Record<string, unknown>)));
  app.get('/api/reports/production-summary.pdf', async (req, reply) => {
    const summary = await store.productionSummary(parseSummaryDate(req.query as Record<string, unknown>));
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${summaryFileName(summary.mailingDate)}"`).send(Buffer.from(await renderProductionSummary(summary)));
  });
  // Internal: what it cost and the margin. Separate routes from the usage report, so costs never travel with the customer's usage report or its PDF.
  const buildMargin = async (raw: unknown) => {
    const q = parseUsageQuery(raw as Record<string, unknown>);
    const found = await store.marginLines(q);
    if (!found) throw new NotFoundError('That invoicing account does not exist.');
    return buildMarginReport(found.account, q.from, q.to, found.lines);
  };
  app.get('/api/reports/margin', async (req) => buildMargin(req.query));
  app.get('/api/reports/margin.pdf', async (req, reply) => {
    const r = await buildMargin(req.query);
    const file = `margin-${r.account.code}-${r.from}-to-${r.to}.pdf`.replace(/[^A-Za-z0-9._-]/g, '_');
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${file}"`).send(Buffer.from(await marginPdf(r, now())));
  });
  app.get('/api/reports/usage.pdf', async (req, reply) => {
    const r = await build(req.query);
    const file = `usage-${r.account.code}-${r.from}-to-${r.to}.pdf`.replace(/[^A-Za-z0-9._-]/g, '_');
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${file}"`).send(Buffer.from(await usagePdf(r, now())));
  });
}
