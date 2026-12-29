import { describe, expect, it } from 'vitest';
import { clearPendingGuestCheckout, readPendingGuestCheckout, savePendingGuestCheckout, validateGuestAddress, validateGuestCustomer } from '../guestCheckout';

describe('compra rápida sem login', () => {
  it('aceita nome, CPF e telefone válidos', () => {
    expect(validateGuestCustomer({
      name: 'Maria Silva',
      cpf: '529.982.247-25',
      phone: '(66) 99999-9999',
    })).toBeNull();
  });

  it('rejeita CPF inválido', () => {
    expect(validateGuestCustomer({
      name: 'Maria Silva',
      cpf: '111.111.111-11',
      phone: '(66) 99999-9999',
    })).toBe('Informe um CPF válido.');
  });

  it('exige nome completo e telefone com DDD', () => {
    expect(validateGuestCustomer({ name: 'A', cpf: '52998224725', phone: '66999999999' }))
      .toBe('Informe seu nome completo.');
    expect(validateGuestCustomer({ name: 'Maria Silva', cpf: '52998224725', phone: '99999' }))
      .toBe('Informe um telefone com DDD.');
  });

  it('exige endereço completo somente quando houver entrega', () => {
    expect(validateGuestAddress({
      cep: '78550-000', street: 'Rua das Palmeiras', number: '100',
      neighborhood: 'Centro', city: 'Vera', state: 'MT',
    })).toBeNull();
    expect(validateGuestAddress({
      cep: '78550-000', street: '', number: '100',
      neighborhood: 'Centro', city: 'Vera', state: 'MT',
    })).toBe('Preencha o endereço completo para entrega.');
  });
});

describe('pedido pendente da compra rápida', () => {
  const pending = { pendingOrder: { orderId: 'o1' }, pix: null };

  it('recupera o pedido salvo há menos de 30 minutos', () => {
    savePendingGuestCheckout(pending, 1_000);
    expect(readPendingGuestCheckout(1_000 + 29 * 60_000)).toMatchObject(pending);
  });

  it('descarta o pedido salvo quando a reserva de 30 minutos já venceu', () => {
    savePendingGuestCheckout(pending, 1_000);
    expect(readPendingGuestCheckout(1_000 + 30 * 60_000)).toBeNull();
    expect(readPendingGuestCheckout(1_000)).toBeNull();
  });

  it('esquece o pedido depois de concluído', () => {
    savePendingGuestCheckout(pending, 1_000);
    clearPendingGuestCheckout();
    expect(readPendingGuestCheckout(1_000)).toBeNull();
  });
});
