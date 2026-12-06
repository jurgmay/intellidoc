import { describe, expect, it } from 'vitest';
import { FolderSettingsError, loadDocuwareLogin, resolveFolders, type RuntimeSettings } from '../src/mssql/runtime.js';
import { SecretBox } from '../src/secret.js';

const blank: RuntimeSettings = { folderIn: '', folderOut: '', folderHold: '', folderProcessed: '', bluecrestNetworkPath: '', bluecrestInputFolder: '', ghostscriptPath: '', checkPostcodes: false };
const norm = (p: string | undefined): string | undefined => p?.replace(/\\/g, '/');

describe('resolveFolders', () => {
  it('takes the folders from Settings and puts processing and duplicates inside Processed', () => {
    const f = resolveFolders({ ...blank, folderIn: '/data/in', folderProcessed: '/data/processed', folderHold: '/data/hold', folderOut: '/data/out' }, {});
    expect([f.inbox, f.processed, f.failed, f.outDir, f.processing, f.duplicates].map(norm)).toEqual(['/data/in', '/data/processed', '/data/hold', '/data/out', '/data/processed/processing', '/data/processed/duplicates']);
    expect(f.fromEnv).toEqual([]);
    expect(f.mrdfDir).toBeUndefined();
  });
  it('Settings win over the old .env values', () => {
    const f = resolveFolders({ ...blank, folderIn: '/data/in', folderProcessed: '/data/processed', folderHold: '/data/hold', folderOut: '/data/out' }, { WATCH_DIR: '/old', COMPOSE_OUT_DIR: '/oldout', MRDF_OUT_DIR: '/oldmrdf' });
    expect(norm(f.inbox)).toBe('/data/in'); expect(norm(f.outDir)).toBe('/data/out'); expect(f.fromEnv).toEqual(["Bluecrest 'Input' folder (MRDF_OUT_DIR)"]);
  });
  it('falls back to the old environment layout for what Settings leaves empty, and says so', () => {
    const f = resolveFolders(blank, { WATCH_DIR: '/w', COMPOSE_OUT_DIR: '/out' });
    expect([f.inbox, f.processed, f.failed, f.processing, f.duplicates, f.outDir].map(norm)).toEqual(['/w/inbox', '/w/processed', '/w/failed', '/w/processing', '/w/duplicates', '/out']);
    expect(f.fromEnv.length).toBe(4);
  });
  it('refuses to start without the In, Processed and Hold folders', () => {
    expect(() => resolveFolders({ ...blank, folderIn: '/in' }, {})).toThrow(FolderSettingsError);
    expect(() => resolveFolders({ ...blank, folderIn: '/in' }, {})).toThrow(/Processed files.*Hold/);
  });
  it('the Out folder is optional: no print files are made without it', () => {
    expect(resolveFolders({ ...blank, folderIn: '/i', folderProcessed: '/p', folderHold: '/h' }, {}).outDir).toBeUndefined();
  });
  it('the MRDF folder is the Bluecrest Input folder, added to the network path when it is not a full path', () => {
    const base = { ...blank, folderIn: '/i', folderProcessed: '/p', folderHold: '/h' };
    expect(norm(resolveFolders({ ...base, bluecrestInputFolder: '/bc/input' }, {}).mrdfDir)).toBe('/bc/input');
    expect(norm(resolveFolders({ ...base, bluecrestNetworkPath: '/bc', bluecrestInputFolder: 'Input' }, {}).mrdfDir)).toBe('/bc/Input');
    expect(norm(resolveFolders({ ...base, bluecrestInputFolder: 'Input' }, {}).mrdfDir)).toMatch(/Input$/);
  });
});

function poolReturning(row: { u: string; p: string }): never {
  return { request: () => ({ query: async () => ({ recordset: [row] }) }) } as never;
}
describe('loadDocuwareLogin', () => {
  const box = new SecretBox('a test passphrase of enough length');
  it('uses the name and decrypted password from Settings', async () => {
    expect(await loadDocuwareLogin(poolReturning({ u: ' svc ', p: box.encrypt('pw') }), box, { DOCUWARE_USERNAME: 'old', DOCUWARE_PASSWORD: 'oldpw' })).toEqual({ username: 'svc', password: 'pw' });
  });
  it('falls back to the old environment values when Settings has nothing', async () => {
    expect(await loadDocuwareLogin(poolReturning({ u: '', p: '' }), null, { DOCUWARE_USERNAME: 'old', DOCUWARE_PASSWORD: 'oldpw' })).toEqual({ username: 'old', password: 'oldpw' });
    expect(await loadDocuwareLogin(poolReturning({ u: '', p: '' }), null, {})).toEqual({ username: '', password: '' });
  });
  it('says what is wrong when the saved password cannot be read', async () => {
    await expect(loadDocuwareLogin(poolReturning({ u: 'svc', p: box.encrypt('pw') }), null, {})).rejects.toThrow(/INTELLIDOC_SECRET_KEY is not set/);
    await expect(loadDocuwareLogin(poolReturning({ u: 'svc', p: box.encrypt('pw') }), new SecretBox('a different passphrase entirely'), {})).rejects.toThrow(/enter it again/);
  });
});
