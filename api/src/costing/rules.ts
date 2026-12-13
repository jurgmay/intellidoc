import { ConflictError, ValidationError } from '../errors.js';
import type { ChargeInput, CostingSetup, DefaultPriceInput, OrderInput, SetupCharge } from './types.js';

/* What the Costing page may do, shared by the SQL store and the in-memory one. */

export const CHARGE_CHANGED = 'Someone else has changed this since you opened it. Your change was not saved: check what is there now and make it again.';
export const LIST_CHANGED = 'The list of charges has changed since you opened it. Nothing was moved: check what is there now and try again.';

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
export function assertGroupNameFree(setup: CostingSetup, name: string, exceptId: number | null): void {
  if (setup.groups.some((g) => g.id !== exceptId && same(g.name, name))) throw new ValidationError({ name: 'There is already a group with this name' });
}
export function assertChargeNameFree(setup: CostingSetup, label: string, exceptCode: string | null): void {
  if (setup.groups.some((g) => g.charges.some((c) => c.code !== exceptCode && same(c.label, label)))) throw new ValidationError({ label: 'There is already a charge with this name' });
}
export function assertChargeChange(before: SetupCharge, input: ChargeInput): void {
  if (before.builtIn && (before.basis !== input.basis || before.appliesWhen !== input.appliesWhen || before.sellOnly !== input.sellOnly))
    throw new ConflictError(`How "${before.label}" is counted cannot be changed. Add a new charge instead.`);
}
export function assertDeletable(c: SetupCharge): void {
  if (c.builtIn) throw new ConflictError(`"${c.label}" is one of the standard charges and cannot be deleted. Leave its price at zero to stop charging it.`);
  if (c.onPricedMail) throw new ConflictError(`"${c.label}" has been charged on mail, so it cannot be deleted. Set its price to zero in the price lists to stop charging it.`);
}
/** A sell-only charge has no cost and no adjustment, whatever was sent. */
export const keptPrice = (c: { sellOnly: boolean }, p: DefaultPriceInput | { cost: number; sellPrice: number; adjustment: number }) =>
  ({ cost: c.sellOnly ? 0 : p.cost, sellPrice: p.sellPrice, adjustment: c.sellOnly ? 0 : p.adjustment });
/** A new order must hold exactly the groups and charges there are now. */
export function assertSameSet(setup: CostingSetup, order: OrderInput): void {
  const key = (ids: (number | string)[]): string => ids.map(String).sort().join('|');
  const groups = key(setup.groups.map((g) => g.id)) === key(order.groups.map((g) => g.id));
  const charges = key(setup.groups.flatMap((g) => g.charges.map((c) => c.code))) === key(order.groups.flatMap((g) => g.charges));
  if (!groups || !charges) throw new ConflictError(LIST_CHANGED);
}
const money = (n: number): string => String(Math.round(n * 1e4) / 1e4);
export const describeDefault = (label: string, before: { cost: number; sellPrice: number; adjustment: number }, after: { cost: number; sellPrice: number; adjustment: number }): string | null => {
  const parts = ([['cost', 'cost'], ['sellPrice', 'sell'], ['adjustment', 'adjustment']] as const).filter(([f]) => before[f] !== after[f]).map(([f, n]) => `${n} ${money(before[f])} → ${money(after[f])}`);
  return parts.length ? `${label}: ${parts.join(', ')}` : null;
};
