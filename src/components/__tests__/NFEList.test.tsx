import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { mockFrom, mockRpc, mockChannel, mockRemoveChannel, rangeCalls, queriedTables } = vi.hoisted(() => {
  const rangeCalls: Array<{ table: string; from: number; to: number }> = [];
  const queriedTables: string[] = [];

  const mockChannel = vi.fn(() => ({
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  }));
  const mockRemoveChannel = vi.fn();

  const mockRpc = vi.fn().mockResolvedValue({
    data: {
      count_nfe: 30,
      count_nfce: 3416,
      count_entrada: 1,
      nfe_system_enabled: true,
    },
    error: null,
  });

  const mockFrom = vi.fn((table: string) => {
    queriedTables.push(table);
    const chain: any = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      or: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn((from: number, to: number) => {
        rangeCalls.push({ table, from, to });
        return Promise.resolve({
          data: [
            {
              id: `nfe-${from}`,
              order_id: '11111111-2222-3333-4444-555555555555',
              nfe_number: String(100 + from),
              nfe_key: '51261100000000000000550010000001001000000001',
              nfe_xml_url: null,
              danfe_url: null,
              status: 'success',
              error_message: null,
              emitted_at: '2026-11-24T15:00:00Z',
              created_at: '2026-11-24T15:00:00Z',
              tipo: 'saida',
              modelo: '55',
              fornecedor_nome: null,
              fornecedor_cnpj: null,
              valor_total: 250,
              orders: { customers: { full_name: 'Maria Pescadora', company_name: null } },
            },
          ],
          count: 30,
          error: null,
        });
      }),
    };
    return chain;
  });

  return { mockFrom, mockRpc, mockChannel, mockRemoveChannel, rangeCalls, queriedTables };
});

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: mockFrom,
    rpc: mockRpc,
    channel: mockChannel,
    removeChannel: mockRemoveChannel,
    functions: { invoke: vi.fn() },
  },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

import { NFEList } from '@/components/NFEList';

describe('NFEList', () => {
  beforeEach(() => {
    rangeCalls.length = 0;
    queriedTables.length = 0;
    mockFrom.mockClear();
    mockRpc.mockClear();
  });

  it('loads only the first page (24 rows) in a single query without querying orders or customers separately and never flashes disabled alert', async () => {
    render(
      <NFEList
        settings={{ nfe_enabled: false }}
        systemEnabled={true}
        tabCounts={{ nfe: 30, nfce: 3416, entrada: 1 }}
        onRefresh={vi.fn()}
      />
    );

    expect(screen.queryByText(/Sistema de NF-e está desabilitado/i)).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('NF-e 100')).toBeInTheDocument();
    });

    expect(screen.getByText('Maria Pescadora')).toBeInTheDocument();
    expect(rangeCalls).toEqual([{ table: 'nfe_emissions', from: 0, to: 23 }]);
    expect(queriedTables).toEqual(['nfe_emissions']);

    // Pagination moves to page 2 (rows 24..47)
    const user = userEvent.setup();
    const nextBtn = screen.getByRole('button', { name: /próxima/i });
    await user.click(nextBtn);

    await waitFor(() => {
      expect(rangeCalls).toContainEqual({ table: 'nfe_emissions', from: 24, to: 47 });
    });
  });
});