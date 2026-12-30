import { describe, expect, it, vi } from 'vitest';
import { archiveProduct } from '../archiveProduct';

describe('excluir produto preservando histórico', () => {
  it('marca somente o produto como excluído sem apagar registros ou imagens', async () => {
    const single = vi.fn().mockResolvedValue({ data: { id: 'produto-1' }, error: null });
    const query = { update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), single };
    const client = { from: vi.fn().mockReturnValue(query), storage: { from: vi.fn() } };
    await archiveProduct(client as any, 'produto-1', '2026-12-30T13:00:00.000Z');
    expect(client.from).toHaveBeenCalledExactlyOnceWith('products');
    expect(query.update).toHaveBeenCalledExactlyOnceWith({ deleted_at: '2026-12-30T13:00:00.000Z' });
    expect(query.eq).toHaveBeenCalledWith('id', 'produto-1');
    expect(client.storage.from).not.toHaveBeenCalled();
    expect(single).toHaveBeenCalledOnce();
  });
  it('não anuncia sucesso quando a gravação é recusada', async () => {
    const error = { message: 'Acesso negado' };
    const query = { update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data: null, error }) };
    await expect(archiveProduct({ from: () => query } as any, 'produto-1')).rejects.toEqual(error);
  });
});
