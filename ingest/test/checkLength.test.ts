import sql from 'mssql';
import { describe, expect, it } from 'vitest';
import { checkLength } from '../src/mssql/repository.js';

describe('checkLength', () => {
  it('names a value that is too long for its column, instead of leaving it to the driver', () => {
    expect(() => checkLength(['pc', sql.NVarChar(12), 'SW1A 1AA EXTRA TEXT'])).toThrow(/"pc" is 19 characters long.*at most 12/);
  });
  it('lets a value that fits, null, MAX and non-strings through', () => {
    expect(() => checkLength(['pc', sql.NVarChar(12), 'SW1A 1AA'])).not.toThrow();
    expect(() => checkLength(['pc', sql.NVarChar(12), null])).not.toThrow();
    expect(() => checkLength(['x', sql.NVarChar(sql.MAX), 'x'.repeat(9000)])).not.toThrow();
    expect(() => checkLength(['n', sql.Int, 5])).not.toThrow();
  });
});
