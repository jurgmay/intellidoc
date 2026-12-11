import { describe, expect, it } from 'vitest';
import { run, buildXml, FakePdf, type PackSpec } from './helpers.js';
import { parseHpodV6 } from '../src/parser.js';
import { InMemoryRepository } from '../src/repository.js';
import { ingest } from '../src/ingest.js';
import { fixtureReference } from '../src/fixtureReference.js';
import { assertSingleRecipient } from '../src/matching.js';
import type { Progress } from '../src/activity.js';
import type { IngestResult } from '../src/types.js';

const person = (first: string, surname: string, extra: Partial<PackSpec> = {}): PackSpec => ({ first, surname, lines: [`${first} ${surname}`, '1 High Street', 'Town', 'AB1 2CD'], ...extra });

describe('GDPR: one recipient per envelope', () => {
  it('same address, different people => separate mailpieces', async () => {
    const r = await run([person('John', 'Smith'), person('Jane', 'Smith'), person('John', 'Smith')]);
    expect(r.mailpieces).toHaveLength(2);
    for (const m of r.mailpieces) expect(new Set(m.packs.map((p) => p.address.hash)).size).toBe(1);
  });
  it('identical address lines but different FirstName/Surname attributes never merge', async () => {
    const a = person('John', 'Smith'); const b = { ...person('John', 'Smith'), first: 'Joan', surname: 'Smythe' };
    expect((await run([a, b])).mailpieces).toHaveLength(2);
  });
  it('shared household name line with different addressee line does not merge', async () => {
    const r = await run([
      { first: 'A', surname: 'Smith', lines: ['Mr A Smith', '1 High Street', 'Town', 'AB1 2CD'] },
      { first: 'B', surname: 'Smith', lines: ['Mrs B Smith', '1 High Street', 'Town', 'AB1 2CD'] },
    ]);
    expect(r.mailpieces).toHaveLength(2);
  });
  it('same person, case/punctuation/ampersand differences merge', async () => {
    const r = await run([
      { first: 'A', surname: 'B', lines: ['Mr A & Ms B', '1 High St.', 'AB1 2CD'] },
      { first: 'A', surname: 'B', lines: ['MR A AND MS B', '1 HIGH ST', 'ab1 2cd'] },
    ]);
    expect(r.mailpieces).toHaveLength(1);
    expect(r.mailpieces[0]!.sheets).toBe(2);
  });
  it('spacing does not matter: "10 4" merges with "104"', async () => {
    const r = await run([
      { first: 'A', surname: 'B', lines: ['A B', '10 4 High St', 'AB1 2CD'] },
      { first: 'A', surname: 'B', lines: ['A B', '104 High St', 'AB1 2CD'] },
    ]);
    expect(r.mailpieces).toHaveLength(1);
  });
  it('a slash is kept: Scottish flat "25/4" never merges with "254", but spacing around it is ignored', async () => {
    const lines = (l: string): string[] => ['A B', l, 'AB1 2CD'];
    expect((await run([{ first: 'A', surname: 'B', lines: lines('25/4 High St') }, { first: 'A', surname: 'B', lines: lines('254 High St') }])).mailpieces).toHaveLength(2);
    expect((await run([{ first: 'A', surname: 'B', lines: lines('25/4 High St') }, { first: 'A', surname: 'B', lines: lines('25 / 4 High St') }])).mailpieces).toHaveLength(1);
  });
  it("apostrophes do not matter: ST DAVIDS HILL merges with ST DAVID'S HILL", async () => {
    const lines = (l: string): string[] => ['A B', l, 'Exeter', 'EX4 4DW'];
    const r = await run([{ first: 'A', surname: 'B', lines: lines('71 ST DAVIDS HILL') }, { first: 'A', surname: 'B', lines: lines("71 ST DAVID'S HILL") }, { first: 'A', surname: 'B', lines: lines('71 St David’s Hill') }]);
    expect(r.mailpieces).toHaveLength(1);
  });
  it('randomised: any mix of people/addresses never produces a multi-recipient mailpiece', async () => {
    let seed = 12345; const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const firsts = ['Ann', 'Bob', 'Cy', 'Di']; const surs = ['Lee', 'Lea', 'Li'];
    for (let round = 0; round < 40; round++) {
      const specs: PackSpec[] = [];
      for (let i = 0; i < 30; i++) {
        const f = firsts[rnd(4)]!; const s = surs[rnd(3)]!; const house = String(1 + rnd(3));
        specs.push({ first: f, surname: s, lines: [`${f} ${s}`, `${house} Road`, 'Town', 'AB1 2CD'] });
      }
      const r = await run(specs);
      for (const m of r.mailpieces) { assertSingleRecipient(m.packs); expect(new Set(m.packs.map((p) => `${p.parsed.address.firstName}${p.parsed.address.surname}${p.address.lines.join()}`)).size).toBe(1); }
      const keys = new Set(specs.map((s) => `${s.first}|${s.surname}|${s.lines![1]}`));
      expect(r.mailpieces.length).toBe(keys.size);
    }
  });
  it('safety net throws if a mixed group is ever formed', async () => {
    const r = await run([person('John', 'Smith'), person('Jane', 'Smith')]);
    expect(() => assertSingleRecipient([r.packs[0]!, r.packs[1]!])).toThrow(/GDPR/);
  });
});

describe('exclusions', () => {
  it('anonymous addressees never merge, even identical', async () => {
    const o: PackSpec = { first: 'THE', surname: 'OCCUPIER', lines: ['THE OCCUPIER', '5 Road', 'AB1 2CD'] };
    const r = await run([o, o, { ...o, first: 'The', surname: 'Occupier', lines: ['The Occupier', '5 Road', 'AB1 2CD'] }]);
    expect(r.mailpieces).toHaveLength(3);
    expect(r.packs.every((p) => p.matchExclusion === 'ANONYMOUS_ADDRESSEE')).toBe(true);
  });
  it('IMPORTANT NOTICE ENCLOSED packs are not merged, notice line is not stored', async () => {
    const lines = (n: boolean): string[] => [...(n ? ['IMPORTANT NOTICE ENCLOSED'] : []), 'Mr X', '1 Road', 'AB1 2CD'];
    const r = await run([{ first: 'Mr', surname: 'X', lines: lines(true) }, { first: 'Mr', surname: 'X', lines: lines(false) }, { first: 'Mr', surname: 'X', lines: lines(false) }]);
    expect(r.mailpieces).toHaveLength(2);
    expect(r.packs.flatMap((p) => p.address.lines).some((l) => /NOTICE/i.test(l))).toBe(false);
    expect(r.mailpieces.find((m) => m.packs.length === 2)!.packs.every((p) => !p.address.hadNotice)).toBe(true);
  });
  it('trailing postcode line is stored separately', async () => {
    const r = await run([person('A', 'B')]);
    expect(r.packs[0]!.address.lines.at(-1)).toBe('Town');
    expect(r.packs[0]!.address.postcode).toBe('AB1 2CD');
  });
  it('matching disabled / exclude rule on the account', async () => {
    const ref = fixtureReference();
    ref.accounts.get('FEXCO')!.matchExclude = [{ key: 'DocType', value: 'Arrears' }];
    const r = await run([person('A', 'B', { passthrough: { DocType: 'Arrears' } }), person('A', 'B', { passthrough: { DocType: 'Arrears' } }), person('A', 'B', { passthrough: { DocType: 'Letter' } }), person('A', 'B', { passthrough: { DocType: 'Letter' } })], { ref });
    expect(r.mailpieces).toHaveLength(3);
    ref.accounts.get('FEXCO')!.matchingEnabled = false;
    expect((await run([person('A', 'B'), person('A', 'B')], { ref })).mailpieces).toHaveLength(2);
  });
});

describe('exclusion rules and include keys ignore case', () => {
  const excluded = async (ruleValue: string, packValue: string) => {
    const ref = fixtureReference();
    ref.accounts.get('FEXCO')!.matchExclude = [{ key: 'DocType', value: ruleValue }];
    const r = await run([person('A', 'B', { passthrough: { DocType: packValue } }), person('A', 'B', { passthrough: { DocType: packValue } })], { ref });
    return r.mailpieces.length;   // 2 = the rule kept the two letters apart; 1 = they were merged
  };
  it('applies an exclusion rule whatever the case of the rule or of the value in the XML', async () => {
    expect(await excluded('Arrears', 'Arrears')).toBe(2);
    expect(await excluded('Arrears', 'ARREARS')).toBe(2);
    expect(await excluded('arrears', 'Arrears')).toBe(2);
  });
  it('does not apply an exclusion rule to a different value', async () => {
    expect(await excluded('Arrears', 'Arrear')).toBe(1);
    expect(await excluded('Arrears', 'Letter')).toBe(1);
  });
  const included = async (a: string, b: string) => {
    const ref = fixtureReference();
    ref.accounts.get('FEXCO')!.matchIncludeKeys = ['DocType'];
    return (await run([person('A', 'B', { passthrough: { DocType: a } }), person('A', 'B', { passthrough: { DocType: b } })], { ref })).mailpieces.length;
  };
  it('puts the same recipient\'s letters in one envelope whatever the case of an include key value', async () => {
    expect(await included('Arrears', 'Arrears')).toBe(1);
    expect(await included('Arrears', 'ARREARS')).toBe(1);
    expect(await included('arrears', 'Arrears')).toBe(1);
  });
  it('still keeps different include key values apart', async () => { expect(await included('Arrears', 'Letter')).toBe(2); });
});

describe('the batching key ignores case', () => {
  const batches = async (a: string, b: string) => {
    const ref = fixtureReference();
    ref.accounts.get('FEXCO')!.batchingKey = 'Dept';
    const r = await run([person('A', 'B', { passthrough: { Dept: a } }), person('C', 'D', { passthrough: { Dept: b } })], { ref });
    return r.batches;
  };
  it('keeps letters whose key values differ only in case in one batch', async () => {
    expect(await batches('Billing', 'Billing')).toHaveLength(1);
    expect(await batches('Billing', 'BILLING')).toHaveLength(1);
    expect((await batches('billing', 'Billing'))[0]!.batchingValue).toBe('BILLING');
  });
  it('still splits different values into batches', async () => { expect(await batches('Billing', 'Sales')).toHaveLength(2); });
});

describe('pack sequence rules ignore case', () => {
  const sequenceOf = async (value: string, rules: [string, number][]) => {
    const ref = fixtureReference();
    ref.accounts.get('FEXCO')!.packSequence = { key: 'DocType', rules: new Map(rules) };
    const r = await run([person('A', 'B', { passthrough: { DocType: value } })], { ref });
    return r.mailpieces[0]!.packs[0]!.documentSequence;
  };
  it('finds the rule whatever the case of the value in the XML or of the rule', async () => {
    expect(await sequenceOf('Arrears', [['Arrears', 2]])).toBe(2);
    expect(await sequenceOf('ARREARS', [['Arrears', 2]])).toBe(2);
    expect(await sequenceOf('arrears', [['Arrears', 2]])).toBe(2);
    expect(await sequenceOf('Arrears', [['ARREARS', 2]])).toBe(2);
  });
  it('still gives 99 to a value no rule names', async () => {
    expect(await sequenceOf('Statement', [['Arrears', 2]])).toBe(99);
    expect(await sequenceOf('Arrear', [['Arrears', 2]])).toBe(99);
  });
});

describe('batching and enclosing', () => {
  const many = (n: number, over: Partial<PackSpec> = {}): PackSpec[] => Array.from({ length: n }, (_, i) => { const sn = `${over.surname ?? 'N'}${i}`; return { first: 'P', lines: [`P ${sn}`, '1 Rd', 'AB1 2CD'], ...over, surname: sn }; });
  it('25 mailpieces -> hand; 26 -> machine (C5)', async () => {
    expect((await run(many(25))).batches[0]!.enclosing).toBe('HAND');
    expect((await run(many(26))).batches[0]!.enclosing).toBe('MACHINE');
  });
  it('different brands/envelopes are never combined to reach 26', async () => {
    const r = await run([...many(13), ...many(13, { brand: 'Crabtree', envCode: 'WH21519', envText: 'C5 Envelope ref: Crabtree' })]);
    expect(r.batches).toHaveLength(2);
    expect(r.batches.every((b) => b.enclosing === 'HAND')).toBe(true);
  });
  it('postal service, paper-insert set and batching key split batches', async () => {
    const ref = fixtureReference(); ref.accounts.get('FEXCO')!.batchingKey = 'Property';
    const r = await run([
      ...many(2, { method: '1st Class', surname: 'A' }), ...many(2, { method: '2nd Class', surname: 'B' }), ...many(2, { inserts: ['WH22911'], surname: 'C' }),
      ...many(2, { passthrough: { Property: 'P1' }, surname: 'D' }), ...many(2, { passthrough: { Property: 'P2' }, surname: 'E' }),
    ], { ref });
    expect(r.batches).toHaveLength(5);
  });
  it('same person with different inserts on two letters => one envelope carrying the union', async () => {
    const r = await run([person('A', 'B', { inserts: ['WH22911'] }), person('A', 'B')]);
    expect(r.mailpieces).toHaveLength(1);
    expect(r.mailpieces[0]!.insertCodes).toEqual([{ code: 'WH22911', quantity: 1 }]);
  });
  it('batches with sorted-insert order are the same batch', async () => {
    const r = await run([{ ...many(1)[0]!, inserts: ['INSERT-PARENT', 'WH22911'] }, { ...many(2)[1]!, inserts: ['WH22911', 'INSERT-PARENT'] }]);
    expect(r.batches).toHaveLength(1);
  });
  it('insert weight forces C5 -> C4 and out of machine route', async () => {
    const r = await run(many(30, { inserts: ['INSERT-HEAVY'] }));
    const m = r.mailpieces[0]!;
    expect(m.postalFormat).toBe('Large Letter'); expect(m.envelopeSize).toBe('C4'); expect(m.envelopeCode).toBe('C4-REMUS');
    expect(r.batches[0]!.enclosing).toBe('HAND');
  });
  it('an envelope code we do not hold is only a hint: the envelope comes from the account configuration', async () => {
    const r = await run(many(2, { envCode: 'WH99999' }));
    expect(r.mailpieces).toHaveLength(2);
    expect(r.mailpieces[0]!.envelopeCode).toBe('WH21518');
  });
  it('a one-page letter sent in a C4 is downsized to a C5 letter, keeping the service', async () => {
    const m = (await run([{ ...many(1)[0]!, pages: 1, envCode: 'C4-REMUS', envText: 'C4 Envelope ref: Remus', method: '1st Class' }])).mailpieces[0]!;
    expect(m.postalFormat).toBe('Letter'); expect(m.envelopeSize).toBe('C5'); expect(m.postalService).toBe('1st Class');
  });
  it('16 sheets requested in a C4 still posts as a 98 g letter in a C5 (the C4 alone would push it over 100 g)', async () => {
    const m = (await run([{ ...many(1)[0]!, pages: 32, envCode: 'C4-REMUS', envText: 'C4 Envelope ref: Remus' }])).mailpieces[0]!;
    expect(m.sheets).toBe(16); expect(m.weightG).toBe(98); expect(m.postalFormat).toBe('Letter'); expect(m.envelopeSize).toBe('C5');
  });
  it('machine enclosing: C5 up to 12 sheets only; 13 to 16 sheets go to hand whatever the batch size', async () => {
    expect((await run(many(26, { pages: 24 }))).batches[0]!.enclosing).toBe('MACHINE');
    expect((await run(many(26, { pages: 26 }))).batches[0]!.enclosing).toBe('HAND');
  });
  it('the Brand passthrough (from the letter template) beats a brand typed in the envelope text', async () => {
    const m = (await run([{ ...many(1)[0]!, passthrough: { Brand: 'Crabtree' }, envText: 'C5 Envelope ref: Crabtree (Remus)' }])).mailpieces[0]!;
    expect(m.brand).toBe('Crabtree'); expect(m.envelopeCode).toBe('WH21519');
  });
  it('with no matching configuration the customer\'s own selection is used, with a warning', async () => {
    const r = await run([{ ...many(1)[0]!, envText: 'C5 Envelope ref: Nowhere', envCode: 'WH21518' }]);
    expect(r.persisted).toBe(true);
    expect(r.mailpieces[0]!.envelopeCode).toBe('WH21518');
    expect(r.issues.some((i) => i.severity === 'warning' && /selected envelope/.test(i.message))).toBe(true);
  });
  it('linked stock children add weight', async () => {
    const light = (await run([{ ...many(1)[0]!, pages: 2, inserts: ['INSERT-PARENT'] }])).mailpieces[0]!;
    // 1 sheet*5.625 + 5 + 4 + 8 (C5) = 22.625 -> 23
    expect(light.weightG).toBe(23);
  });
  it('page count alone forces a larger format (17+ sheets)', async () => {
    const m = (await run([{ ...many(1)[0]!, pages: 34 }])).mailpieces[0]!;
    expect(m.sheets).toBe(17); expect(m.postalFormat).toBe('Large Letter'); expect(m.envelopeSize).toBe('C4');
  });
  it('merged packs add their sheets (8+8) into one weight', async () => {
    const m = (await run([person('A', 'B', { pages: 16 }), person('A', 'B', { pages: 16 })])).mailpieces[0]!;
    expect(m.sheets).toBe(16); expect(m.postalFormat).toBe('Letter'); expect(m.weightG).toBe(98); // 16*5.625 + 8 (C5) = 98
  });
  it('simplex counts one sheet per page', async () => {
    expect((await run([{ ...many(1)[0]!, pages: 3, duplex: false }])).mailpieces[0]!.sheets).toBe(3);
  });
  it('blank-brand account falls back to envelope config by stock code', async () => {
    const r = await run([{ ...many(1)[0]!, brand: null, account: 'FEXCO' }]);
    expect(r.packs[0]!.brand).toBe('Remus');
  });
});

describe('file validation', () => {
  it('rejects non-v6', () => { expect(() => parseHpodV6(buildXml([{}], '5').xml)).toThrow(/v6 only/); });
  it('rejects malformed xml', () => { expect(() => parseHpodV6('<Packs xmlns="http://www.h-pod.co.uk/export/6" Version="6"><Pack>')).toThrow(); });
  it('PDF page mismatch is an error and nothing is persisted', async () => {
    const repo = new InMemoryRepository();
    const r = await run([{}, {}], { repo, pdfPages: 99 });
    expect(r.issues.some((i) => i.severity === 'error' && /PDF has 99/.test(i.message))).toBe(true);
    expect(r.persisted).toBe(false); expect(repo.jobs).toHaveLength(0);
  });
  it('gap in page ranges is an error', async () => {
    const { xml } = buildXml([{ pages: 2 }, { pages: 2 }]);
    const bad = xml.replace('StartPage="3"', 'StartPage="4"');
    const r = await ingest(bad, 't', 'x', { ref: fixtureReference(), pdf: new FakePdf(4), repo: new InMemoryRepository() });
    expect(r.issues.some((i) => /gap or overlap/.test(i.message))).toBe(true);
  });
  it('an unknown account rejects the job', async () => {
    expect((await run([{ account: 'NOPE' }])).persisted).toBe(false);
  });
  it('re-ingesting the same file skips every pack (duplicate guid)', async () => {
    const repo = new InMemoryRepository();
    const specs = [{ guid: '11111111-1111-4111-8111-111111111111' }, { guid: '22222222-2222-4222-8222-222222222222' }];
    expect((await run(specs, { repo })).persisted).toBe(true);
    const again = await run(specs, { repo });
    expect(again.duplicates).toHaveLength(2); expect(again.packs).toHaveLength(0); expect(repo.jobs).toHaveLength(1);
  });
  it('more than six address lines are kept (FileMaker silently dropped them)', async () => {
    const r = await run([{ lines: ['A B', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'AB1 2CD'] }]);
    expect(r.packs[0]!.address.lines).toHaveLength(8);
  });
});

describe('account tree: batching boundary and invoicing account', () => {
  /** Three sub-accounts under one root (FEXCO): A and B are invoiced to FEXCO, C is invoiced to itself. */
  const tree = () => {
    const ref = fixtureReference(); const base = ref.accounts.get('FEXCO')!;
    for (const [code, invoicing] of [['FEXCO_A', 'FEXCO'], ['FEXCO_B', 'FEXCO'], ['FEXCO_C', 'FEXCO_C']] as const)
      ref.accounts.set(code, { ...base, code, customerCode: 'FEXCO', invoicingCode: invoicing });
    return ref;
  };
  const one = (account: string, n: string): PackSpec => ({ account, first: 'P', surname: n, lines: [`P ${n}`, '1 Rd', 'AB1 2CD'] });

  it('sub-accounts under one root with the same invoicing account share a batch', async () => {
    const r = await run([one('FEXCO_A', 'X1'), one('FEXCO_B', 'X2')], { ref: tree() });
    expect(r.batches).toHaveLength(1);
    expect(r.batches[0]).toMatchObject({ accountCode: 'FEXCO', invoicingCode: 'FEXCO' });
  });
  it('different invoicing accounts never share a batch, even with the same envelope and brand', async () => {
    const r = await run([one('FEXCO_A', 'X1'), one('FEXCO_C', 'X2')], { ref: tree() });
    expect(r.batches.map((b) => b.invoicingCode).sort()).toEqual(['FEXCO', 'FEXCO_C']);
    expect(new Set(r.mailpieces.map((m) => m.batchKey)).size).toBe(2);
  });
  it('the same recipient in two sub-accounts is not merged by default, even under one invoicing account', async () => {
    const r = await run([one('FEXCO_A', 'SAME'), one('FEXCO_B', 'SAME')], { ref: tree() });
    expect(r.mailpieces).toHaveLength(2);
    expect(r.batches).toHaveLength(1);
  });
  it('the same recipient in one sub-account still merges', async () => {
    const r = await run([one('FEXCO_A', 'SAME'), one('FEXCO_A', 'SAME')], { ref: tree() });
    expect(r.mailpieces).toHaveLength(1);
  });
});

describe('page colour per pack', () => {
  it('counts colour, mono and blank pages in each pack from the PDF', async () => {
    const { xml } = buildXml([person('A', 'B'), person('C', 'D')]);
    const r = await ingest(xml, 'j.xml', 'j.pdf', { ref: fixtureReference(), pdf: new FakePdf(4, '', ['colour', 'colour', 'blank', 'mono']), repo: new InMemoryRepository() });
    const packs = r.mailpieces.flatMap((m) => m.packs).sort((a, b) => a.parsed.startPage - b.parsed.startPage);
    expect(packs.map((p) => p.ink)).toEqual([{ colour: 2, mono: 0, blank: 0 }, { colour: 0, mono: 1, blank: 1 }]);
  });
  it('leaves the counts empty when there is no PDF yet', async () => {
    const { xml } = buildXml([person('A', 'B')]);
    const r = await ingest(xml, 'j.xml', null, { ref: fixtureReference(), pdf: new FakePdf(0), repo: new InMemoryRepository() });
    expect(r.mailpieces[0]!.packs[0]!.ink).toBeUndefined();
  });
});

describe('different outer envelopes in one job', () => {
  const ref = fixtureReference();
  ref.stock.set('WH03977', { code: 'WH03977', weightG: 8, thicknessMm: 0.2 });
  ref.stock.set('C5_ENVELOPE', { code: 'C5_ENVELOPE', weightG: 8, thicknessMm: 0.2 });
  const c5 = (code: string, reference: string) => ({ brand: null, reference, postalFormat: 'Letter', size: 'C5', stockCode: code, deliveryBand: '2nd Class', minWeightG: 0, maxWeightG: 100 });
  ref.accounts.set('DNR', { code: 'DNR', customerCode: 'DNR', invoicingCode: 'DNR', brands: [], batchingKey: null, matchingEnabled: false, matchIncludeKeys: [], matchExclude: [],
    envelopes: [c5('C5_ENVELOPE', ''), c5('WH03977', "'Do Not Redirect'")] });
  const spec = (n: number, envCode: string, envText: string): PackSpec => ({ account: 'DNR', brand: null, first: `P${n}`, surname: `Person${n}`, lines: [`P${n} Person${n}`, `${n} High Street`, 'Town', 'AB1 2CD'], envCode, envText });

  it("the customer's envelope wins and a 'Do Not Redirect' envelope gets its own batch, even when the text has no 'ref:'", async () => {
    const r = await run([
      spec(1, 'WH03977', "C5 'Do Not Redirect' Envelope"), spec(2, 'C5_ENVELOPE', 'C5 Envelope'),
      spec(3, 'WH03977', "C5 'Do Not Redirect' Envelope"), spec(4, 'C5_ENVELOPE', 'C5 Envelope'),
    ], { ref });
    expect(r.persisted).toBe(true);
    expect(r.mailpieces.map((m) => m.envelopeCode).sort()).toEqual(['C5_ENVELOPE', 'C5_ENVELOPE', 'WH03977', 'WH03977']);
    expect(r.batches).toHaveLength(2);
    expect(r.issues.filter((i) => i.severity === 'warning' && /selected envelope/.test(i.message))).toHaveLength(0);
  });
  it('the same holds with the ref: form of the text', async () => {
    const r = await run([spec(1, 'WH03977', "C5 Envelope ref: 'Do Not Redirect'"), spec(2, 'C5_ENVELOPE', 'C5 Envelope')], { ref });
    expect(r.mailpieces.map((m) => m.envelopeCode).sort()).toEqual(['C5_ENVELOPE', 'WH03977']);
    expect(r.batches).toHaveLength(2);
  });
  it('a reference is never turned into a brand', async () => {
    const r = await run([spec(1, 'C5_ENVELOPE', 'C5 Envelope ref: Somewhere Else'), spec(2, 'WH03977', "C5 Envelope ref: 'Do Not Redirect'")], { ref });
    expect(r.packs.map((p) => p.brand)).toEqual([null, null]);
    expect(r.issues.filter((i) => /not set up/.test(i.message))).toHaveLength(0);
  });
});

describe('brands are never invented by an ingest', () => {
  const one = (o: Partial<PackSpec>): PackSpec => ({ first: 'P', surname: 'N0', lines: ['P N0', '1 Rd', 'AB1 2CD'], ...o });
  it('a brand the account does not have is ignored, with a warning', async () => {
    const r = await run([one({ brand: 'Nonesuch' })]);
    expect(r.packs[0]!.brand).toBeNull(); expect(r.mailpieces[0]!.brand).toBeNull();
    expect(r.issues.filter((i) => i.severity === 'warning' && /Brand "Nonesuch" is not set up/.test(i.message))).toHaveLength(1);
  });
  it('a brand the account has is kept, whatever its case', async () => {
    const r = await run([one({ brand: 'crabtree' })]);
    expect(r.packs[0]!.brand).toBe('Crabtree');
    expect(r.issues.filter((i) => /not set up/.test(i.message))).toHaveLength(0);
  });
});

describe('a generic-envelope letter joins the same recipient\'s one specific envelope', () => {
  const ref = fixtureReference();
  for (const code of ['WH03977', 'WH03978', 'C5_ENVELOPE']) ref.stock.set(code, { code, weightG: 8, thicknessMm: 0.2 });
  const c5 = (code: string, reference: string, deliveryBand = '2nd Class') => ({ brand: null, reference, postalFormat: 'Letter', size: 'C5', stockCode: code, deliveryBand, minWeightG: 0, maxWeightG: 100 });
  ref.accounts.set('MATCH', { code: 'MATCH', customerCode: 'MATCH', invoicingCode: 'MATCH', brands: [], batchingKey: null, matchingEnabled: true, matchIncludeKeys: [], matchExclude: [],
    envelopes: [c5('C5_ENVELOPE', ''), c5('C5_ENVELOPE', '', '1st Class'), c5('WH03977', "'Do Not Redirect'"), c5('WH03978', "'Return To Sender'")] });
  const GENERIC: [string, string] = ['C5_ENVELOPE', 'C5 Envelope'];
  const DNR: [string, string] = ['WH03977', "C5 Envelope ref: 'Do Not Redirect'"];
  const RTS: [string, string] = ['WH03978', "C5 Envelope ref: 'Return To Sender'"];
  const to = (who: string, [envCode, envText]: [string, string], extra: Partial<PackSpec> = {}): PackSpec =>
    ({ account: 'MATCH', brand: null, first: who, surname: 'Smith', lines: [`${who} Smith`, '1 High Street', 'Town', 'AB1 2CD'], envCode, envText, ...extra });
  const codes = (r: Awaited<ReturnType<typeof run>>) => r.mailpieces.map((m) => `${m.envelopeCode}x${m.packs.length}`).sort();

  it('one specific envelope: the generic letter goes into it, and the mailpiece takes the specific envelope', async () => {
    const r = await run([to('Jane', GENERIC), to('Jane', DNR)], { ref });
    expect(r.persisted).toBe(true);
    expect(codes(r)).toEqual(['WH03977x2']);
  });
  it('the generic letter can come first or last, and several generic letters all join', async () => {
    expect(codes(await run([to('Jane', DNR), to('Jane', GENERIC)], { ref }))).toEqual(['WH03977x2']);
    expect(codes(await run([to('Jane', GENERIC), to('Jane', DNR), to('Jane', GENERIC)], { ref }))).toEqual(['WH03977x3']);
  });
  it('two different specific envelopes: the generic letter stays in its own generic envelope', async () => {
    const r = await run([to('Jane', GENERIC), to('Jane', DNR), to('Jane', RTS)], { ref });
    expect(codes(r)).toEqual(['C5_ENVELOPEx1', 'WH03977x1', 'WH03978x1']);
  });
  it('only specific envelopes of the same kind still match each other, as before', async () => {
    expect(codes(await run([to('Jane', DNR), to('Jane', DNR), to('Jane', RTS)], { ref }))).toEqual(['WH03977x2', 'WH03978x1']);
  });
  it('a different recipient never joins', async () => {
    const r = await run([to('Jane', GENERIC), to('Bob', DNR)], { ref });
    expect(codes(r)).toEqual(['C5_ENVELOPEx1', 'WH03977x1']);
  });
  it('a different delivery method never joins', async () => {
    const r = await run([to('Jane', GENERIC, { method: '1st Class' }), to('Jane', DNR)], { ref });
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(codes(r)).toEqual(['C5_ENVELOPEx1', 'WH03977x1']);
  });
});

describe('progress while a job is imported', () => {
  it('says what it is doing after the pages are inspected, and hands the same progress to the save', async () => {
    const said: string[] = []; let savedWith: unknown;
    class Spy extends InMemoryRepository { async saveJob(r: IngestResult, progress?: Progress): Promise<void> { savedWith = progress; return super.saveJob(r); } }
    const { xml } = buildXml([person('A', 'B'), person('C', 'D')]);
    await ingest(xml, 'j.xml', 'j.pdf', { ref: fixtureReference(), pdf: new FakePdf(4), repo: new Spy() }, { progress: (done, total, detail) => said.push(`${done}/${total} ${detail}`) });
    expect(said).toEqual(['0/null Counting the pages.', '0/null Checking the letters.', '1/null Checking letter 1 of 2.', '2/null Checking letter 2 of 2.', '0/null Working out the mailpieces and batches.']);
    expect(typeof savedWith).toBe('function');
  });
  it('says nothing extra when nobody is listening', async () => {
    const { xml } = buildXml([person('A', 'B')]);
    await expect(ingest(xml, 'j.xml', 'j.pdf', { ref: fixtureReference(), pdf: new FakePdf(2), repo: new InMemoryRepository() })).resolves.toBeDefined();
  });
});
