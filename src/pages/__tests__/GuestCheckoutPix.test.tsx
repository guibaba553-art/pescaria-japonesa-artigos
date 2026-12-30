import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GuestCheckout from '../GuestCheckout';
import { supabase } from '@/integrations/supabase/client';

vi.mock('@/components/Header', () => ({ Header: () => null }));
vi.mock('@/components/Footer', () => ({ default: () => null }));
vi.mock('@/components/MobileBottomNav', () => ({ MobileBottomNav: () => null }));
vi.mock('@/hooks/useCart', () => ({ useCart: () => ({ items: [{ id: 'p', cartItemKey: 'p', name: 'Isca', quantity: 1, price: 8 }], total: 8, itemCount: 1, clearCart: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() } } }));
vi.mock('@/components/PixPaymentDialog', () => ({
  PixPaymentDialog: ({ qrCode, onOpenChange }: { qrCode: string; onOpenChange: (open: boolean) => void }) => (
    <div role="dialog" aria-label="Pagamento via PIX">
      <span>{qrCode}</span>
      <button onClick={() => onOpenChange(false)}>Fechar PIX</button>
    </div>
  ),
}));

const invoke = vi.mocked(supabase.functions.invoke);
const calls = (name: string) => invoke.mock.calls.filter(([fn]) => fn === name).length;

function open() {
  render(<MemoryRouter initialEntries={[{ pathname: '/checkout/rapido', state: { shipping: { codigo: 'RETIRADA' } } }]}><GuestCheckout /></MemoryRouter>);
}
function fillCustomer() {
  fireEvent.change(screen.getByLabelText('Nome completo'), { target: { value: 'Maria Silva' } });
  fireEvent.change(screen.getByLabelText('CPF'), { target: { value: '52998224725' } });
  fireEvent.change(screen.getByLabelText('Telefone com DDD'), { target: { value: '66999999999' } });
}

describe('PIX da compra rápida', () => {
  beforeEach(() => {
    sessionStorage.clear();
    invoke.mockReset();
    invoke.mockImplementation(async (fn: string) => {
      if (fn === 'create-guest-order') return { data: { success: true, orderId: 'order-1', guestToken: 'token-1', totalAmount: 8 }, error: null };
      return { data: { success: true, data: { brCode: 'codigo-pix-1', brCodeBase64: 'abc', expiresAt: new Date(Date.now() + 20 * 60000).toISOString() } }, error: null };
    });
  });

  it('reabre o mesmo PIX depois de fechar, sem criar outro pedido nem outra cobrança', async () => {
    open();
    fillCustomer();
    fireEvent.click(screen.getByRole('button', { name: 'Gerar PIX e continuar' }));
    expect(await screen.findByText('codigo-pix-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Fechar PIX' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Gerar PIX e continuar' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Ver PIX gerado' }));
    expect(await screen.findByText('codigo-pix-1')).toBeInTheDocument();
    expect(calls('create-guest-order')).toBe(1);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('envia a pessoa que vai retirar separada do comprador e a mantém ao recarregar', async () => {
    open();
    fillCustomer();
    const pickup = screen.getByLabelText('Pessoa que vai retirar (opcional)');
    expect(pickup).not.toBeRequired();
    fireEvent.change(pickup, { target: { value: 'João Santos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gerar PIX e continuar' }));
    await screen.findByText('codigo-pix-1');
    expect(invoke).toHaveBeenCalledWith('create-guest-order', expect.objectContaining({
      body: expect.objectContaining({ pickupPerson: 'João Santos', customer: expect.objectContaining({ name: 'Maria Silva' }) }),
    }));
    cleanup();
    open();
    expect(screen.getByLabelText('Pessoa que vai retirar (opcional)')).toHaveValue('João Santos');
    expect(screen.getByLabelText('Pessoa que vai retirar (opcional)')).toBeDisabled();
  });

  it('permite gerar PIX sem preencher a pessoa que vai retirar', async () => {
    open();
    fillCustomer();
    expect(screen.getByLabelText('Pessoa que vai retirar (opcional)')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Gerar PIX e continuar' }));
    await screen.findByText('codigo-pix-1');
    expect(invoke).toHaveBeenCalledWith('create-guest-order', expect.objectContaining({
      body: expect.objectContaining({ pickupPerson: null }),
    }));
  });

  it('cria um único pedido quando o botão é clicado duas vezes seguidas', async () => {
    open();
    fillCustomer();
    const button = screen.getByRole('button', { name: 'Gerar PIX e continuar' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText('codigo-pix-1')).toBeInTheDocument();
    expect(calls('create-guest-order')).toBe(1);
  });

  it('mantém o PIX gerado ao recarregar a página', async () => {
    open();
    fillCustomer();
    fireEvent.click(screen.getByRole('button', { name: 'Gerar PIX e continuar' }));
    await screen.findByText('codigo-pix-1');
    cleanup();

    open();
    fireEvent.click(screen.getByRole('button', { name: 'Ver PIX gerado' }));
    expect(await screen.findByText('codigo-pix-1')).toBeInTheDocument();
    expect(screen.getByLabelText('Nome completo')).toHaveValue('Maria Silva');
    expect(calls('create-guest-order')).toBe(1);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('permite cancelar o pedido em aberto para começar de novo', async () => {
    open();
    fillCustomer();
    fireEvent.click(screen.getByRole('button', { name: 'Gerar PIX e continuar' }));
    await screen.findByText('codigo-pix-1');
    fireEvent.click(screen.getByRole('button', { name: 'Fechar PIX' }));

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar este pedido e começar de novo' }));
    expect(await screen.findByRole('button', { name: 'Gerar PIX e continuar' })).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith('cancel-checkout-order', { body: { orderId: 'order-1', guestToken: 'token-1' } });
    expect(screen.getByLabelText('Nome completo')).toBeEnabled();
    cleanup();
    open();
    expect(screen.getByRole('button', { name: 'Gerar PIX e continuar' })).toBeInTheDocument();
  });
});
