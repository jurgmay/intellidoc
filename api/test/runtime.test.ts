import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runtimeProvider } from '../src/settings/runtime.js';
import { FsInboxReader } from '../src/activity/inbox.js';

const row = (o: Record<string, unknown>) => ({ folder_in: '', folder_out: '', folder_hold: '', folder_processed: '', bluecrest_network_path: '', bluecrest_input_folder: '', ghostscript_path: '', check_postcodes: false, ...o });
const fakePool = (get: () => Record<string, unknown>) => (async () => ({ request: () => ({ query: async () => ({ recordset: [get()] }) }) }) as never);

describe('runtimeProvider', () => {
  it('reads the folders and Ghostscript from Settings, and re-reads them after the cache time', async () => {
    let r = row({ folder_in: '/in', folder_processed: '/p', folder_hold: '/h', folder_out: '/o', ghostscript_path: 'gs.exe' });
    const p = runtimeProvider('unused', {}, 0, fakePool(() => r));
    const a = await p();
    expect(a.why).toBeNull(); expect(a.gs).toBe('gs.exe'); expect(a.folders?.outDir?.replace(/\\/g, '/')).toMatch(/\/o$/);
    r = row({ folder_in: '/in2', folder_processed: '/p', folder_hold: '/h' });
    expect((await p()).folders?.inbox.replace(/\\/g, '/')).toMatch(/\/in2$/);
  });
  it('says what is missing when the In, Processed or Hold folder is not set', async () => {
    const v = await runtimeProvider('unused', {}, 0, fakePool(() => row({ folder_in: '/in' })))();
    expect(v.folders).toBeNull(); expect(v.why).toMatch(/Processed files.*Hold.*Settings screen/);
  });
  it('reports a database problem instead of throwing', async () => {
    const v = await runtimeProvider('unused', {}, 0, async () => { throw new Error('no connection'); })();
    expect(v.folders).toBeNull(); expect(v.why).toMatch(/no connection/);
  });
  it('the inbox reader uses the Settings folders and says why when they are missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'intellidoc-rt-'));
    await mkdir(join(dir, 'in')); await writeFile(join(dir, 'in', 'a.xml'), '<x/>');
    const ok = new FsInboxReader({}, runtimeProvider('unused', {}, 0, fakePool(() => row({ folder_in: join(dir, 'in'), folder_processed: join(dir, 'p'), folder_hold: join(dir, 'h') }))));
    expect(await ok.unavailable()).toBeNull(); expect((await ok.list()).map((i) => i.stem)).toEqual(['a']);
    const none = new FsInboxReader({}, runtimeProvider('unused', {}, 0, fakePool(() => row({}))));
    expect(await none.unavailable()).toMatch(/not set/); expect(await none.list()).toEqual([]);
    await expect(none.restoreFailed('a.xml', false)).rejects.toThrow(/not set/);
  });
});
