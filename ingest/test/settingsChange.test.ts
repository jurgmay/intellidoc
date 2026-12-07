import { describe, expect, it } from 'vitest';
import { checkSettingsChange } from '../src/watcher/settingsChange.js';
import type { RuntimeSettings } from '../src/mssql/runtime.js';

const started: RuntimeSettings = { folderIn: '/d/in', folderOut: '/d/out', folderHold: '/d/hold', folderProcessed: '/d/done', bluecrestNetworkPath: '', bluecrestInputFolder: '', ghostscriptPath: '', checkPostcodes: false };
const exists = (...there: string[]) => async (p: string) => there.some((t) => p.replace(/\\/g, '/').endsWith(t));

describe('checkSettingsChange', () => {
  it('does nothing when the settings are as they were', async () => {
    expect(await checkSettingsChange(started, { ...started }, {}, exists())).toEqual({ kind: 'same' });
  });
  it('asks for a restart when a folder that exists is chosen, naming what changed', async () => {
    const c = await checkSettingsChange(started, { ...started, folderIn: '/d/in2' }, {}, exists('/d/in2'));
    expect(c).toEqual({ kind: 'restart', changed: ["'In' folder"] });
  });
  it('asks for a restart for Ghostscript and the postcode check, which need no folder', async () => {
    const c = await checkSettingsChange(started, { ...started, ghostscriptPath: 'C:\\gs\\gswin64c.exe', checkPostcodes: true }, {}, exists());
    expect(c).toEqual({ kind: 'restart', changed: ['Ghostscript path', 'Check postcodes against the PDF'] });
  });
  it('keeps the old folders, and says what is wrong, when the new folder cannot be reached', async () => {
    const c = await checkSettingsChange(started, { ...started, folderIn: '/d/typo' }, {}, exists());
    expect(c.kind).toBe('blocked');
    if (c.kind === 'blocked') { expect(c.problem).toMatch(/cannot reach: 'In' folder \(.*typo\)/); expect(c.problem).toMatch(/keeps using the folders it started with/); expect(c.signature).toContain('typo'); }
  });
  it('only checks folders that changed, so an unchanged one that is down does not block a Ghostscript change', async () => {
    expect((await checkSettingsChange(started, { ...started, ghostscriptPath: 'gs' }, {}, exists())).kind).toBe('restart');
  });
  it('is blocked, not a crash, when a required folder is cleared', async () => {
    const c = await checkSettingsChange(started, { ...started, folderIn: '' }, {}, exists());
    expect(c.kind).toBe('blocked');
    if (c.kind === 'blocked') expect(c.problem).toMatch(/'In' folder is not set/);
  });
  it('checks the Out and Bluecrest Input folders too', async () => {
    const c = await checkSettingsChange(started, { ...started, folderOut: '/d/out2', bluecrestInputFolder: '/bc/input' }, {}, exists('/d/out2'));
    expect(c.kind).toBe('blocked');
    if (c.kind === 'blocked') expect(c.problem).toMatch(/cannot reach: Bluecrest 'Input' folder \(/);   // the Out folder exists, so only the Bluecrest one is named
  });
});
