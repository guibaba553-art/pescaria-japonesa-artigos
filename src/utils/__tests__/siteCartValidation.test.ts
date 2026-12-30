import { describe, it, expect, vi, beforeEach } from 'vitest';

const maybeSingleMock = vi.fn();

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: maybeSingleMock }),
      }),
    }),
  },
}));

import { validateSiteCart } from '../siteCartValidation';

beforeEach(() => {
  maybeSingleMock.mockReset();
});

describe('validateSiteCart', () => {
  it('não remove itens quando a consulta falha (erro de rede/permissão)', async () => {
    maybeSingleMock.mockResolvedValue({ data: null, error: { message: 'permission denied' } });

    const result = await validateSiteCart([
      { id: 'p1', name: 'Produto 1', price: 50, quantity: 1, cartItemKey: 'p1' },
    ]);

    expect(result.removeKeys).toEqual([]);
  });

  it('remove item quando o produto realmente não existe', async () => {
    maybeSingleMock.mockResolvedValue({ data: null, error: null });

    const result = await validateSiteCart([
      { id: 'p1', name: 'Produto 1', price: 50, quantity: 1, cartItemKey: 'p1' },
    ]);

    expect(result.removeKeys).toEqual(['p1']);
  });
  it('remove produto excluído do catálogo mesmo com estoque disponível', async () => {
    maybeSingleMock.mockResolvedValue({ data: { id: 'p1', stock: 10, price: 50, deleted_at: '2026-12-30' }, error: null });
    const result = await validateSiteCart([{ id: 'p1', name: 'Produto 1', price: 50, quantity: 1, cartItemKey: 'p1' }]);
    expect(result.valid).toBe(false);
    expect(result.removeKeys).toEqual(['p1']);
  });
  it('remove variação quando o produto principal foi excluído', async () => {
    maybeSingleMock.mockResolvedValueOnce({ data: { id: 'v1', product_id: 'p1', stock: 10, price: 50 }, error: null });
    maybeSingleMock.mockResolvedValueOnce({ data: { id: 'p1', deleted_at: '2026-12-30' }, error: null });
    const result = await validateSiteCart([{ id: 'p1', variationId: 'v1', name: 'Produto 1', price: 50, quantity: 1, cartItemKey: 'p1-v1' }]);
    expect(result.valid).toBe(false);
    expect(result.removeKeys).toEqual(['p1-v1']);
  });
});
