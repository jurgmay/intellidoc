import { useCallback, useEffect, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ActionIcon, Alert, Badge, Button, Group, Loader, Modal, Paper, Select, Stack, Switch, Table, Text, TextInput, Title } from '@mantine/core';
import { IconAlertCircle, IconFileTypePdf, IconGripVertical, IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import {
  createCharge, createGroup, defaultCostingPdfUrl, deleteCharge, deleteGroup, getSetup, renameGroup, saveDefaults, saveOrder, updateCharge,
  type ChargeBasis, type ChargeCondition, type ChargeInput, type CostingSetup, type DefaultPrice, type OrderInput, type SetupCharge, type SetupGroup,
} from '../api/costing';
import { Num } from './customer/CostingModelEditor';
import { run } from './customer/shared';
import { moveCharge, moveGroup, orderOf, sameOrder, stepCharge, stepGroup } from './costingOrder';

export const BASIS_LABELS: Record<ChargeBasis, string> = {
  MAILPIECE: 'Per mailpiece', PACK: 'Per letter', MERGED_PACK: 'Per extra letter in the envelope', SHEET: 'Per sheet', EXTRA_SHEET: 'Per sheet after the first',
  PAGE: 'Per page', COLOUR_PAGE: 'Per colour page', MONO_PAGE: 'Per mono page', BLANK_PAGE: 'Per blank page', INSERT: 'Per insert',
};
export const CONDITION_LABELS: Record<ChargeCondition, string> = {
  ALWAYS: 'Every mailpiece', MACHINE_ENCLOSED: 'Machine enclosed only', HAND_ENCLOSED: 'Hand enclosed only', SMALL_BATCH: 'Small batches only',
  LETTER: 'Letter format only', LARGE_LETTER: 'Large letter format only', OVERSTICKER: 'Overstickered envelopes only', ADDRESS_MATCHING: 'Customers with address matching',
};
const options = <K extends string>(labels: Record<K, string>) => (Object.keys(labels) as K[]).map((value) => ({ value, label: labels[value] }));
const money = (n: number): string => (Math.round(n * 1e4) / 1e4).toFixed(4);
const priceOf = (c: DefaultPrice): DefaultPrice => ({ cost: c.cost, sellPrice: c.sellPrice, adjustment: c.adjustment });
/** A price typed but not yet saved, with the version of the charge it was typed against. */
type Edit = DefaultPrice & { version: number };

type Dragged = { kind: 'group'; id: number } | { kind: 'charge'; code: string };
/** Where a drop would land: before this item, or at the end (null). */
type Target = { kind: 'group'; before: number | null } | { kind: 'charge'; group: number; before: string | null };
type ChargeForm = ChargeInput & { groupId: number; charge: SetupCharge | null };

const line = '2px solid var(--mantine-color-blue-6)';
/** True when the pointer is in the lower half of the element it is over. */
const lowerHalf = (e: DragEvent): boolean => { const r = e.currentTarget.getBoundingClientRect(); return r.height > 0 && e.clientY > r.top + r.height / 2; };

function Handle({ label, onStart, onEnd, onStep }: { label: string; onStart: (e: DragEvent) => void; onEnd: () => void; onStep: (by: -1 | 1) => void }) {
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    onStep(e.key === 'ArrowUp' ? -1 : 1);
  };
  return (
    <ActionIcon variant="subtle" color="gray" aria-label={label} title="Drag to change the order (or use the up and down arrow keys)" draggable
      onDragStart={onStart} onDragEnd={onEnd} onKeyDown={key} style={{ cursor: 'grab' }}>
      <IconGripVertical size={16} />
    </ActionIcon>
  );
}

export function CostingPage() {
  const [setup, setSetup] = useState<CostingSetup | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [moving, setMoving] = useState(false);
  const [groupForm, setGroupForm] = useState<{ group: SetupGroup | null; name: string } | null>(null);
  const [chargeForm, setChargeForm] = useState<ChargeForm | null>(null);
  const [deleting, setDeleting] = useState<{ group: SetupGroup } | { charge: SetupCharge } | null>(null);
  // bumped to make the price boxes show the saved figures again
  const [shown, setShown] = useState(0);

  const load = useCallback(async () => { setSetup(await getSetup()); }, []);
  useEffect(() => { load().catch((e: Error) => setLoadError(e.message)); }, [load]);

  if (loadError) return <Alert color="red" icon={<IconAlertCircle />} title="Could not load the costing">{loadError}</Alert>;
  if (!setup) return <Loader />;

  const charges = setup.groups.flatMap((g) => g.charges);
  const changed = charges.filter((c) => { const e = edits[c.code]; return e && (e.cost !== c.cost || e.sellPrice !== c.sellPrice || e.adjustment !== c.adjustment); });
  const priceShown = (c: SetupCharge): DefaultPrice => edits[c.code] ?? priceOf(c);
  const type = (c: SetupCharge, patch: Partial<DefaultPrice>) => setEdits((all) => ({ ...all, [c.code]: { ...priceOf(c), version: c.version, ...all[c.code], ...patch } }));
  const discard = () => { setEdits({}); setErrors({}); setGeneral(null); setShown((n) => n + 1); };

  const savePrices = async () => {
    let next: CostingSetup | null = null;
    const sent = changed.map((c) => ({ code: c.code, ...edits[c.code]! }));
    const res = await run(async () => { next = await saveDefaults(sent); }, 'Default prices saved');
    if (res.ok && next) { setSetup(next); discard(); return; }
    if (res.stale) { discard(); await load(); return; }   // show what the other person saved; the red notice says so
    // the server names the price by its place in what was sent: show it beside the charge
    const byCharge: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.fieldErrors ?? {})) {
      const m = /^prices\.(\d+)\.(\w+)$/.exec(k);
      if (m && sent[Number(m[1])]) byCharge[`${sent[Number(m[1])]!.code}.${m[2]}`] = v;
    }
    setErrors(byCharge);
    setGeneral(res.fieldErrors ? 'Some values need fixing. They are marked below.' : res.message ?? 'Not saved');
  };

  /** Shows the new order at once, saves it, and shows what is really saved if that fails. */
  const reorder = async (next: OrderInput) => {
    if (moving || sameOrder(next, orderOf(setup.groups))) return;
    const before = setup;
    const byCode = new Map(charges.map((c) => [c.code, c]));
    setSetup({ groups: next.groups.map((g) => ({ ...setup.groups.find((x) => x.id === g.id)!, charges: g.charges.map((code) => byCode.get(code)!) })) });
    setMoving(true);
    let saved: CostingSetup | null = null;
    const res = await run(async () => { saved = await saveOrder(next); }, 'Order saved');
    if (res.ok && saved) setSetup(saved);
    else { setSetup(before); await load().catch(() => {}); }
    setMoving(false);
  };

  const start = (d: Dragged) => (e: DragEvent) => {
    e.dataTransfer?.setData('text/plain', d.kind === 'group' ? String(d.id) : d.code);   // Firefox starts no drag without data
    const row = (e.currentTarget as HTMLElement).closest('[data-drag]');
    if (row) e.dataTransfer?.setDragImage?.(row, 12, 12);
    setDragged(d);
  };
  const stop = () => { setDragged(null); setTarget(null); };
  const over = (t: Target) => (e: DragEvent) => {
    if (!dragged || dragged.kind !== t.kind) return;
    e.preventDefault(); e.stopPropagation();
    setTarget(t);
  };
  const drop = (e: DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    const d = dragged; const t = target;
    stop();
    if (!d || !t) return;
    const order = orderOf(setup.groups);
    if (d.kind === 'group' && t.kind === 'group') void reorder(moveGroup(order, d.id, t.before));
    if (d.kind === 'charge' && t.kind === 'charge') void reorder(moveCharge(order, d.code, t.group, t.before));
  };

  /** A change that answers with the whole list: groups and charges added, renamed or deleted. */
  const change = async (work: () => Promise<CostingSetup>, success: string) => {
    let next: CostingSetup | null = null;
    const res = await run(async () => { next = await work(); }, success);
    if (res.ok && next) setSetup(next);
    else if (res.stale) await load();
    return res;
  };
  const saveGroup = async () => {
    const f = groupForm!;
    const res = await change(() => (f.group ? renameGroup(f.group.id, f.name, f.group.version) : createGroup(f.name)), f.group ? 'Group renamed' : 'Group added');
    if (res.ok || res.stale) { setGroupForm(null); setErrors({}); setGeneral(null); } else { setErrors(res.fieldErrors ?? {}); setGeneral(res.fieldErrors ? null : res.message ?? 'Not saved'); }
  };
  const saveCharge = async () => {
    const { charge, groupId, ...input } = chargeForm!;
    const res = await change(() => (charge ? updateCharge(charge.code, input, charge.version) : createCharge(groupId, input)), charge ? 'Charge saved' : 'Charge added');
    if (res.ok || res.stale) {
      // a saved charge has a new version: what was typed against the old one carries over to it
      if (res.ok && charge) setEdits((all) => (all[charge.code] ? { ...all, [charge.code]: { ...all[charge.code]!, version: charge.version + 1 } } : all));
      setChargeForm(null); setErrors({}); setGeneral(null);
    } else { setErrors(res.fieldErrors ?? {}); setGeneral(res.fieldErrors ? null : res.message ?? 'Not saved'); }
  };
  const confirmDelete = async () => {
    const d = deleting!;
    setDeleting(null);
    await change(() => ('group' in d ? deleteGroup(d.group.id) : deleteCharge(d.charge.code)), 'group' in d ? 'Group deleted' : 'Charge deleted');
  };
  const openGroup = (group: SetupGroup | null) => { setErrors({}); setGeneral(null); setGroupForm({ group, name: group?.name ?? '' }); };
  const openCharge = (g: SetupGroup, charge: SetupCharge | null) => {
    setErrors({}); setGeneral(null);
    setChargeForm({ charge, groupId: g.id, label: charge?.label ?? '', basis: charge?.basis ?? 'MAILPIECE', appliesWhen: charge?.appliesWhen ?? 'ALWAYS', sellOnly: charge?.sellOnly ?? false });
  };
  const modalOpen = groupForm !== null || chargeForm !== null;

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2} c="brand.6">Costing</Title>
        <Group gap="xs">
          {/* the PDF holds what is saved, so it waits until typed prices are saved or discarded */}
          {changed.length > 0
            ? <Button variant="default" leftSection={<IconFileTypePdf size={16} />} disabled title="Save or discard the prices first">Export PDF</Button>
            : <Button component="a" variant="default" leftSection={<IconFileTypePdf size={16} />} href={defaultCostingPdfUrl} target="_blank" rel="noreferrer">Export PDF</Button>}
          <Button leftSection={<IconPlus size={16} />} onClick={() => openGroup(null)}>New group</Button>
        </Group>
      </Group>
      <Text size="sm" c="dimmed">
        The default costing model. Every new price list starts with these prices, unless it is copied from another one. Changing them does not change price lists that already exist; a new charge appears in those at zero. Drag the handles to change the order.
      </Text>
      {general && !modalOpen && <Alert color="red" icon={<IconAlertCircle />}>{general}</Alert>}

      {setup.groups.map((g, gi) => {
        const groupLine = target?.kind === 'group' && (target.before === g.id ? { borderTop: line } : target.before === null && gi === setup.groups.length - 1 ? { borderBottom: line } : undefined);
        return (
          <Paper withBorder key={g.id} data-drag data-testid={`group-${g.name}`} style={groupLine || undefined}
            onDragOver={(e) => {
              // a group is placed before or after this one; a charge dropped on the group itself (not on a row) goes to its end
              if (dragged?.kind === 'group') over({ kind: 'group', before: lowerHalf(e) ? (setup.groups[gi + 1]?.id ?? null) : g.id })(e);
              else over({ kind: 'charge', group: g.id, before: null })(e);
            }}
            onDrop={drop}>
            <Group justify="space-between" px="md" pt="sm">
              <Group gap="xs">
                <Handle label={`Move group ${g.name}`} onStart={start({ kind: 'group', id: g.id })} onEnd={stop} onStep={(by) => void reorder(stepGroup(orderOf(setup.groups), g.id, by))} />
                <Text fw={600}>{g.name}</Text>
                <ActionIcon variant="subtle" color="gray" aria-label={`Rename group ${g.name}`} onClick={() => openGroup(g)}><IconPencil size={16} /></ActionIcon>
                {g.charges.length === 0 && <ActionIcon variant="subtle" color="red" aria-label={`Delete group ${g.name}`} onClick={() => setDeleting({ group: g })}><IconTrash size={16} /></ActionIcon>}
              </Group>
              <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} aria-label={`Add a charge to ${g.name}`} onClick={() => openCharge(g, null)}>Add charge</Button>
            </Group>
            <Table verticalSpacing="xs" layout="fixed">
              <Table.Thead>
                <Table.Tr><Table.Th w={52} /><Table.Th>Charge</Table.Th><Table.Th w={130}>Cost (£)</Table.Th><Table.Th w={130}>Sell price (£)</Table.Th><Table.Th w={130}>Adjustment (£)</Table.Th><Table.Th w={110}>Customer pays (£)</Table.Th><Table.Th w={90} /></Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {g.charges.map((c, ci) => {
                  const p = priceShown(c);
                  const here = target?.kind === 'charge' && target.group === g.id;
                  const rowLine = here && target.before === c.code ? { boxShadow: `inset 0 2px 0 var(--mantine-color-blue-6)` }
                    : here && target.before === null && ci === g.charges.length - 1 ? { boxShadow: `inset 0 -2px 0 var(--mantine-color-blue-6)` } : undefined;
                  return (
                    <Table.Tr key={c.code} data-drag data-testid={`charge-${c.code}`} style={rowLine}
                      onDragOver={(e) => { if (dragged?.kind === 'charge') over({ kind: 'charge', group: g.id, before: lowerHalf(e) ? (g.charges[ci + 1]?.code ?? null) : c.code })(e); }}
                      onDrop={(e) => { if (dragged?.kind === 'charge') drop(e); }}>
                      <Table.Td><Handle label={`Move charge ${c.label}`} onStart={start({ kind: 'charge', code: c.code })} onEnd={stop} onStep={(by) => void reorder(stepCharge(orderOf(setup.groups), c.code, by))} /></Table.Td>
                      <Table.Td>
                        <Text size="sm">{c.label}</Text>
                        <Group gap={6}>
                          <Text size="xs" c="dimmed">{BASIS_LABELS[c.basis]} · {CONDITION_LABELS[c.appliesWhen]}</Text>
                          {!c.builtIn && <Badge size="xs" variant="light">Added</Badge>}
                        </Group>
                      </Table.Td>
                      <Table.Td>{c.sellOnly ? <Text c="dimmed" size="sm">no cost</Text>
                        : <Num key={`cost-${c.version}-${shown}`} label={`${c.label} cost`} value={p.cost} onChange={(v) => type(c, { cost: v })} error={errors[`${c.code}.cost`]} />}</Table.Td>
                      <Table.Td><Num key={`sell-${c.version}-${shown}`} label={`${c.label} sell price`} value={p.sellPrice} onChange={(v) => type(c, { sellPrice: v })} error={errors[`${c.code}.sellPrice`]} /></Table.Td>
                      <Table.Td>{c.sellOnly ? <Text c="dimmed" size="sm">not adjusted</Text>
                        : <Num key={`adj-${c.version}-${shown}`} allowNegative label={`${c.label} adjustment`} value={p.adjustment} onChange={(v) => type(c, { adjustment: v })} error={errors[`${c.code}.adjustment`]} />}</Table.Td>
                      <Table.Td fw={500}>{money(p.sellPrice + (c.sellOnly ? 0 : p.adjustment))}</Table.Td>
                      <Table.Td>
                        <Group gap={4} justify="flex-end" wrap="nowrap">
                          <ActionIcon variant="subtle" color="gray" aria-label={`Edit ${c.label}`} onClick={() => openCharge(g, c)}><IconPencil size={16} /></ActionIcon>
                          {!c.builtIn && <ActionIcon variant="subtle" color="red" aria-label={`Delete ${c.label}`} onClick={() => setDeleting({ charge: c })}><IconTrash size={16} /></ActionIcon>}
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
                {g.charges.length === 0 && <Table.Tr><Table.Td colSpan={7}><Text c="dimmed" size="sm" ta="center" py="sm">No charges. Add one, or drag one here from another group.</Text></Table.Td></Table.Tr>}
              </Table.Tbody>
            </Table>
          </Paper>
        );
      })}

      {changed.length > 0 && (
        <Paper withBorder shadow="md" p="sm" style={{ position: 'sticky', bottom: 12, zIndex: 2 }}>
          <Group justify="flex-end">
            <Text size="sm">{changed.length} default price{changed.length === 1 ? '' : 's'} not saved</Text>
            <Button variant="default" onClick={discard}>Discard</Button>
            <Button onClick={savePrices}>Save prices</Button>
          </Group>
        </Paper>
      )}

      <Modal opened={groupForm !== null} onClose={() => setGroupForm(null)} title={groupForm?.group ? 'Rename group' : 'New charge group'}>
        <Stack>
          {general && <Alert color="red">{general}</Alert>}
          <TextInput label="Name" placeholder="For example Print, Enclosing or Inserts" value={groupForm?.name ?? ''} error={errors['name']} data-autofocus
            onChange={(e) => { const v = e.currentTarget.value; setGroupForm((f) => f && { ...f, name: v }); }} onKeyDown={(e) => { if (e.key === 'Enter') void saveGroup(); }} />
          <Group justify="flex-end"><Button variant="default" onClick={() => setGroupForm(null)}>Cancel</Button><Button onClick={saveGroup}>Save</Button></Group>
        </Stack>
      </Modal>

      <Modal opened={chargeForm !== null} onClose={() => setChargeForm(null)} title={chargeForm?.charge ? 'Edit charge' : 'New charge'}>
        {chargeForm && (
          <Stack>
            {general && <Alert color="red">{general}</Alert>}
            {chargeForm.charge?.builtIn && <Text size="sm" c="dimmed">This is one of the standard charges. It can be renamed, but how it is counted cannot be changed.</Text>}
            <TextInput label="Name" value={chargeForm.label} error={errors['label']} data-autofocus onChange={(e) => { const v = e.currentTarget.value; setChargeForm((f) => f && { ...f, label: v }); }} />
            <Select label="Charged per" allowDeselect={false} data={options(BASIS_LABELS)} value={chargeForm.basis} error={errors['basis']} disabled={chargeForm.charge?.builtIn}
              onChange={(v) => v && setChargeForm((f) => f && { ...f, basis: v as ChargeBasis })} />
            <Select label="Applies to" allowDeselect={false} data={options(CONDITION_LABELS)} value={chargeForm.appliesWhen} error={errors['appliesWhen']} disabled={chargeForm.charge?.builtIn}
              onChange={(v) => v && setChargeForm((f) => f && { ...f, appliesWhen: v as ChargeCondition })} />
            <Switch label="Sell price only" description="An adjustment to what the customer pays, with no cost." checked={chargeForm.sellOnly} disabled={chargeForm.charge?.builtIn}
              onChange={(e) => { const v = e.currentTarget.checked; setChargeForm((f) => f && { ...f, sellOnly: v }); }} />
            <Group justify="flex-end"><Button variant="default" onClick={() => setChargeForm(null)}>Cancel</Button><Button onClick={saveCharge}>Save</Button></Group>
          </Stack>
        )}
      </Modal>

      <Modal opened={deleting !== null} onClose={() => setDeleting(null)} title={deleting && 'group' in deleting ? 'Delete group' : 'Delete charge'}>
        {deleting && (
          <Stack>
            <Text>
              {'group' in deleting ? `Delete the group "${deleting.group.name}"?`
                : `Delete "${deleting.charge.label}"? ${deleting.charge.priceListCount === 0 ? 'No price list has a price for it.' : `Its price will be removed from ${deleting.charge.priceListCount} price list${deleting.charge.priceListCount === 1 ? '' : 's'}.`} This cannot be undone.`}
            </Text>
            <Group justify="flex-end"><Button variant="default" onClick={() => setDeleting(null)}>Cancel</Button><Button color="red" onClick={confirmDelete}>Delete</Button></Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
