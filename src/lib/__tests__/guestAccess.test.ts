import { describe, expect, it, vi } from 'vitest';
import { getGuestCustomerData, getGuestFiscalCustomer, hashGuestToken, isGuestOrderAuthorized } from '../../../supabase/functions/_shared/guestAccess';

describe('dados e acesso da compra rápida associada ao cliente', () => {
  it('nota fiscal usa nome, CPF e endereço gravados nesta compra', () => {
    expect(getGuestFiscalCustomer({ user_id: null, guest_cpf: '52998224725', guest_name: 'Nome desta compra',
      guest_phone: '66922222222', shipping_cep: '78880000', shipping_street: 'Rua nova',
      shipping_number: '12', shipping_complement: 'Casa', shipping_neighborhood: 'Centro',
      shipping_city: 'Vera', shipping_uf: 'MT' })).toEqual({
      full_name: 'Nome desta compra', cpf: '52998224725', phone: '66922222222',
      cep: '78880000', street: 'Rua nova', number: '12', complemento: 'Casa',
      neighborhood: 'Centro', municipio: 'Vera', uf: 'MT',
    });
  });

  it('não altera o caminho fiscal dos pedidos de clientes logados', () => {
    expect(getGuestFiscalCustomer({ user_id: 'usuario', guest_cpf: '52998224725' })).toBeNull();
  });

  it('pagamento usa os dados desta compra e não consulta dados privados do cadastro', async () => {
    const client = { from: vi.fn(() => { throw new Error('Cadastro não deve ser consultado'); }) };
    const result = await getGuestCustomerData(client, {
      id: 'pedido', customer_id: 'cliente-existente', user_id: null,
      guest_name: 'Nome desta compra', guest_cpf: '52998224725', guest_phone: '66922222222',
    });
    expect(result).toEqual({ name: 'Nome desta compra', cpfCnpj: '52998224725', phone: '66922222222', email: 'guest-pedido@japaspesca.com.br' });
    expect(client.from).not.toHaveBeenCalled();
  });

  it('CPF e vínculo com cliente não autorizam o visitante a acessar outro pedido', async () => {
    const token = 'acesso-apenas-pedido';
    const order = { user_id: null, guest_access_token_hash: await hashGuestToken(token) };
    expect(await isGuestOrderAuthorized(order, token)).toBe(true);
    expect(await isGuestOrderAuthorized(order, 'outro-token')).toBe(false);
    expect(await isGuestOrderAuthorized(order, '52998224725')).toBe(false);
    expect(await isGuestOrderAuthorized(order, null)).toBe(false);
  });
});
