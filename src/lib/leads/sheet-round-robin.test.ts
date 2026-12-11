import { beforeEach, describe, expect, it, vi } from 'vitest';

const claimRoundRobinAssignment = vi.fn();
const runAutomationsForTrigger = vi.fn();

vi.mock('@/lib/assignments/round-robin', () => ({
  claimRoundRobinAssignment: (...args: unknown[]) =>
    claimRoundRobinAssignment(...args),
}));
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: (...args: unknown[]) =>
    runAutomationsForTrigger(...args),
}));

import {
  assignPendingSheetLeads,
  assignSheetLeadRoundRobin,
  shouldRoundRobinSheetLead,
} from './sheet-round-robin';

describe('shouldRoundRobinSheetLead', () => {
  it('assigns TikTok and other sources when round robin is on', () => {
    expect(
      shouldRoundRobinSheetLead({ lead_source: 'tiktok', assign_round_robin: true }),
    ).toBe(true);
    expect(
      shouldRoundRobinSheetLead({ lead_source: 'other', assign_round_robin: true }),
    ).toBe(true);
  });

  it('never assigns Meta sources on import', () => {
    expect(
      shouldRoundRobinSheetLead({ lead_source: 'meta', assign_round_robin: true }),
    ).toBe(false);
  });

  it('respects the source round-robin switch', () => {
    expect(
      shouldRoundRobinSheetLead({ lead_source: 'tiktok', assign_round_robin: false }),
    ).toBe(false);
  });
});

describe('assignSheetLeadRoundRobin', () => {
  beforeEach(() => {
    claimRoundRobinAssignment.mockReset();
    runAutomationsForTrigger.mockReset();
  });

  it('claims through round robin and fires conversation_assigned', async () => {
    claimRoundRobinAssignment.mockResolvedValue({ agentId: 'agent-1', claimed: true });
    const agent = await assignSheetLeadRoundRobin({} as never, {
      accountId: 'acc',
      contactId: 'contact',
      conversationId: 'conv',
    });
    expect(agent).toBe('agent-1');
    expect(claimRoundRobinAssignment).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        accountId: 'acc',
        contactId: 'contact',
        conversationId: 'conv',
      }),
    );
    expect(runAutomationsForTrigger).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerType: 'conversation_assigned',
        contactId: 'contact',
        context: expect.objectContaining({ agent_id: 'agent-1' }),
      }),
    );
  });

  it('keeps an existing advisor without firing again', async () => {
    claimRoundRobinAssignment.mockResolvedValue({ agentId: 'agent-2', claimed: false });
    const agent = await assignSheetLeadRoundRobin({} as never, {
      accountId: 'acc',
      contactId: 'contact',
      conversationId: 'conv',
    });
    expect(agent).toBe('agent-2');
    expect(runAutomationsForTrigger).not.toHaveBeenCalled();
  });

  it('returns null when nobody is eligible', async () => {
    claimRoundRobinAssignment.mockResolvedValue({ agentId: null, claimed: false });
    expect(
      await assignSheetLeadRoundRobin({} as never, {
        accountId: 'acc',
        contactId: 'contact',
        conversationId: 'conv',
      }),
    ).toBeNull();
    expect(runAutomationsForTrigger).not.toHaveBeenCalled();
  });
});

type Row = Record<string, unknown>;

/** Minimal chainable supabase stub keyed by table. */
function fakeDb(tables: Record<string, Row[]>, updates: { table: string; patch: Row; filters: Row }[]) {
  return {
    from(table: string) {
      const filters: Row = {};
      let patch: Row | null = null;
      const rows = () =>
        (tables[table] ?? []).filter((r) =>
          Object.entries(filters).filter(([k]) => !k.startsWith('__not_')).every(([k, v]) =>
            v === null ? r[k] == null : r[k] === v,
          ),
        );
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain,
        limit: chain,
        not: (col: string) => {
          filters[`__not_${col}`] = true;
          return q;
        },
        is: (col: string, v: unknown) => {
          filters[col] = v;
          return q;
        },
        eq: (col: string, v: unknown) => {
          filters[col] = v;
          return q;
        },
        update: (p: Row) => {
          patch = p;
          return q;
        },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => {
          if (patch) {
            updates.push({ table, patch, filters: { ...filters } });
            return Promise.resolve({ data: null, error: null }).then(resolve);
          }
          const list = rows().filter((r) =>
            Object.keys(filters)
              .filter((k) => k.startsWith('__not_'))
              .every((k) => r[k.slice(6)] != null),
          );
          return Promise.resolve({ data: list, error: null }).then(resolve);
        },
      });
      return q;
    },
  };
}

describe('assignPendingSheetLeads', () => {
  beforeEach(() => {
    claimRoundRobinAssignment.mockReset();
    runAutomationsForTrigger.mockReset();
  });

  const tiktok = {
    id: 'src-tt',
    account_id: 'acc',
    lead_source: 'tiktok' as const,
    assign_round_robin: true,
  };

  it('does nothing for Meta sources', async () => {
    const updates: never[] = [];
    const db = fakeDb({}, updates);
    const n = await assignPendingSheetLeads(db as never, {
      ...tiktok,
      lead_source: 'meta',
    });
    expect(n).toBe(0);
    expect(claimRoundRobinAssignment).not.toHaveBeenCalled();
  });

  it('assigns an earlier unassigned TikTok lead and records it', async () => {
    claimRoundRobinAssignment.mockResolvedValue({ agentId: 'agent-1', claimed: true });
    const updates: { table: string; patch: Row; filters: Row }[] = [];
    const db = fakeDb(
      {
        google_sheet_lead_imports: [
          { id: 'imp-1', source_id: 'src-tt', contact_id: 'c1', conversation_id: 'v1', assigned_to: null },
        ],
        conversations: [{ id: 'v1', assigned_agent_id: null }],
        contacts: [{ id: 'c1', assigned_to: null }],
        profiles: [{ id: 'prof-1', account_id: 'acc', user_id: 'agent-1' }],
      },
      updates,
    );
    const n = await assignPendingSheetLeads(db as never, tiktok);
    expect(n).toBe(1);
    expect(runAutomationsForTrigger).toHaveBeenCalledTimes(1);
    expect(updates.find((u) => u.table === 'google_sheet_lead_imports')?.patch).toEqual({
      assigned_to: 'agent-1',
    });
    expect(updates.find((u) => u.table === 'deals')?.patch).toMatchObject({
      assigned_to: 'prof-1',
    });
  });

  it('skips leads whose conversation already has an advisor', async () => {
    const updates: { table: string; patch: Row; filters: Row }[] = [];
    const db = fakeDb(
      {
        google_sheet_lead_imports: [
          { id: 'imp-1', source_id: 'src-tt', contact_id: 'c1', conversation_id: 'v1', assigned_to: null },
        ],
        conversations: [{ id: 'v1', assigned_agent_id: 'agent-9' }],
        contacts: [{ id: 'c1', assigned_to: null }],
      },
      updates,
    );
    expect(await assignPendingSheetLeads(db as never, tiktok)).toBe(0);
    expect(claimRoundRobinAssignment).not.toHaveBeenCalled();
  });
});
