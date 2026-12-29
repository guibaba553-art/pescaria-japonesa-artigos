import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GuestCheckout from '../GuestCheckout';
vi.mock('@/components/Header', () => ({ Header: () => null }));
vi.mock('@/components/Footer', () => ({ default: () => null }));
vi.mock('@/components/MobileBottomNav', () => ({ MobileBottomNav: () => null }));
vi.mock('@/hooks/useCart', () => ({ useCart: () => ({ items: [{ id: 'p', cartItemKey: 'p', name: 'Isca', quantity: 1, price: 8 }], total: 8, itemCount: 1, clearCart: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() } } }));
const address = { cep: '78890000', street: 'Rua das Palmeiras', number: '10', complement: '', neighborhood: 'Centro', city: 'Sorriso', state: 'MT' };
function open(shipping: unknown) {
  render(<MemoryRouter initialEntries={[{ pathname: '/checkout/rapido', state: { shipping } }]}><GuestCheckout /></MemoryRouter>);
}
describe('recebimento da compra rápida', () => {
  it('reaproveita o endereço completo e o frete sem pedir novamente', () => {
    open({ codigo: 'PARCEIRA', address });
    expect(screen.getByText(/Rua das Palmeiras, 10/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /^CEP$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retirar na loja Sinop/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Alterar recebimento' })).toBeInTheDocument();
  });
  it('reaproveita o CEP e solicita apenas completar o endereço ainda incompleto', () => {
    open({ codigo: 'PARCEIRA', address: { ...address, number: '' } });
    expect(screen.getByLabelText('CEP')).toHaveValue('78890-000');
    expect(screen.getByLabelText('Logradouro')).toHaveValue('Rua das Palmeiras');
    expect(screen.getByLabelText('Número')).toHaveValue('');
  });
  it('mantém retirada escolhida sem pedir endereço', () => {
    open({ codigo: 'RETIRADA' });
    expect(screen.getByText('Retirada na loja · Sinop/MT')).toBeInTheDocument();
    expect(screen.queryByLabelText('CEP')).not.toBeInTheDocument();
  });
});
