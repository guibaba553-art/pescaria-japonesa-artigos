import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ShippingCalculator } from '../ShippingCalculator';
const from = vi.hoisted(() => vi.fn(() => ({ select: vi.fn(() => ({ in: vi.fn().mockResolvedValue({ data: [] }) })) })));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/partnerDelivery', async (original) => ({ ...await original(), lookupCepCity: vi.fn().mockResolvedValue({ city: 'Sorriso', state: 'MT', street: 'Rua das Palmeiras', neighborhood: 'Centro' }) }));
describe('frete fixo no carrinho', () => {
  it('não consulta peso ou medidas para calcular frete fixo', () => {
    render(<ShippingCalculator products={[{ id: 'p', quantity: 1 }]} />);
    expect(from).not.toHaveBeenCalled();
  });
  it('encaminha o CEP e endereço encontrados junto com a escolha', async () => {
    const select = vi.fn();
    render(<ShippingCalculator onSelectShipping={select} />);
    fireEvent.change(screen.getByLabelText('Ou calcule o frete para outro CEP'), { target: { value: '78890000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calcular' }));
    fireEvent.click(await screen.findByText('Transportadora parceira'));
    await waitFor(() => expect(select).toHaveBeenCalledWith(expect.objectContaining({ codigo: 'PARCEIRA', address: expect.objectContaining({ cep: '78890000', city: 'Sorriso', street: 'Rua das Palmeiras' }) })));
  });
});
