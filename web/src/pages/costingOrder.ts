import type { OrderInput } from '../api/costing';

/* Moving groups and charges on the Costing page. Pure functions: the page shows the result and sends it to be saved. */

type Group = OrderInput['groups'][number];
export const orderOf = (groups: { id: number; charges: { code: string }[] }[]): OrderInput => ({ groups: groups.map((g) => ({ id: g.id, charges: g.charges.map((c) => c.code) })) });

/** Puts `item` before `before` in the list, or at the end when `before` is null. */
function place<T>(list: T[], item: T, before: T | null): T[] {
  const rest = list.filter((x) => x !== item);
  const at = before === null ? -1 : rest.indexOf(before);
  return at < 0 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)];
}

export function moveGroup(order: OrderInput, id: number, beforeId: number | null): OrderInput {
  const moving = order.groups.find((g) => g.id === id);
  if (!moving || id === beforeId) return order;
  const before = order.groups.find((g) => g.id === beforeId) ?? null;
  return { groups: place<Group>(order.groups, moving, before) };
}

export function moveCharge(order: OrderInput, code: string, toGroupId: number, beforeCode: string | null): OrderInput {
  if (code === beforeCode || !order.groups.some((g) => g.id === toGroupId)) return order;
  return { groups: order.groups.map((g) => {
    const without = g.charges.filter((c) => c !== code);
    return { id: g.id, charges: g.id === toGroupId ? place(without, code, beforeCode) : without };
  }) };
}

/** One place up or down with the arrow keys. A charge at the edge of its group moves into the next one. */
export function stepGroup(order: OrderInput, id: number, by: -1 | 1): OrderInput {
  const i = order.groups.findIndex((g) => g.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= order.groups.length) return order;
  return moveGroup(order, id, by < 0 ? order.groups[j]!.id : (order.groups[j + 1]?.id ?? null));
}
export function stepCharge(order: OrderInput, code: string, by: -1 | 1): OrderInput {
  const g = order.groups.findIndex((x) => x.charges.includes(code));
  if (g < 0) return order;
  const group = order.groups[g]!;
  const i = group.charges.indexOf(code);
  if (i + by >= 0 && i + by < group.charges.length) return moveCharge(order, code, group.id, by < 0 ? group.charges[i - 1]! : (group.charges[i + 2] ?? null));
  const next = order.groups[g + by];
  return next ? moveCharge(order, code, next.id, by < 0 ? null : (next.charges[0] ?? null)) : order;
}

export const sameOrder = (a: OrderInput, b: OrderInput): boolean => JSON.stringify(a) === JSON.stringify(b);
