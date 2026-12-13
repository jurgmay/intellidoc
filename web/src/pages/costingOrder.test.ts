import { describe, expect, it } from 'vitest';
import { moveCharge, moveGroup, stepCharge, stepGroup } from './costingOrder';

const order = { groups: [{ id: 1, charges: ['A', 'B', 'C'] }, { id: 2, charges: ['D'] }, { id: 3, charges: [] }] };
const show = (o: typeof order) => o.groups.map((g) => `${g.id}:${g.charges.join('')}`).join(' ');

describe('ordering the Costing page', () => {
  it('moves a charge within its group', () => {
    expect(show(moveCharge(order, 'C', 1, 'A'))).toBe('1:CAB 2:D 3:');
    expect(show(moveCharge(order, 'A', 1, null))).toBe('1:BCA 2:D 3:');
    expect(show(moveCharge(order, 'B', 1, 'B'))).toBe(show(order));
  });
  it('moves a charge to another group, empty or not', () => {
    expect(show(moveCharge(order, 'B', 2, 'D'))).toBe('1:AC 2:BD 3:');
    expect(show(moveCharge(order, 'B', 3, null))).toBe('1:AC 2:D 3:B');
  });
  it('moves a group before another or to the end', () => {
    expect(show(moveGroup(order, 3, 1))).toBe('3: 1:ABC 2:D');
    expect(show(moveGroup(order, 1, null))).toBe('2:D 3: 1:ABC');
  });
  it('steps with the arrow keys, carrying a charge over the edge of its group', () => {
    expect(show(stepCharge(order, 'A', 1))).toBe('1:BAC 2:D 3:');
    expect(show(stepCharge(order, 'B', -1))).toBe('1:BAC 2:D 3:');
    expect(show(stepCharge(order, 'C', 1))).toBe('1:AB 2:CD 3:');
    expect(show(stepCharge(order, 'D', -1))).toBe('1:ABCD 2: 3:');
    expect(show(stepCharge(order, 'A', -1))).toBe(show(order));
    expect(show(stepGroup(order, 1, 1))).toBe('2:D 1:ABC 3:');
    expect(show(stepGroup(order, 2, -1))).toBe('2:D 1:ABC 3:');
    expect(show(stepGroup(order, 3, 1))).toBe(show(order));
  });
});
