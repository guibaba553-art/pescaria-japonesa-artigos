import { validateCPF } from '@/utils/validation';

export interface GuestCustomerInput {
  name: string;
  cpf: string;
  phone: string;
}

export interface GuestAddressInput {
  cep: string;
  street: string;
  number: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state: string;
}

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, '');
}

/** Valida os dados mínimos necessários para pagamento e identificação fiscal. */
export function validateGuestCustomer(input: GuestCustomerInput): string | null {
  if (input.name.trim().length < 3 || !input.name.trim().includes(' ')) {
    return 'Informe seu nome completo.';
  }
  const cpf = onlyDigits(input.cpf);
  if (cpf.length !== 11 || !validateCPF(cpf)) {
    return 'Informe um CPF válido.';
  }
  const phone = onlyDigits(input.phone);
  if (phone.length < 10 || phone.length > 11) {
    return 'Informe um telefone com DDD.';
  }
  return null;
}

/** A entrega precisa de endereço completo; a retirada não chama esta validação. */
export function validateGuestAddress(input: GuestAddressInput): string | null {
  const required = [
    onlyDigits(input.cep).length === 8,
    input.street.trim(),
    input.number.trim(),
    input.neighborhood.trim(),
    input.city.trim(),
    input.state.trim().length === 2,
  ];
  return required.every(Boolean) ? null : 'Preencha o endereço completo para entrega.';
}

export function guestOrderStorageKey(orderId: string): string {
  return `japas-guest-order-${orderId}`;
}

const PENDING_KEY = 'japas-compra-rapida-pendente';
/** Mesmo prazo da reserva de estoque do pedido de visitante. */
const PENDING_TTL_MS = 30 * 60_000;

/**
 * Guarda o pedido em aberto somente nesta aba, para que fechar o PIX ou
 * recarregar a página reabra o mesmo pedido em vez de criar outro.
 */
export function savePendingGuestCheckout<T extends object>(data: T, now = Date.now()): void {
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ ...data, savedAt: now }));
  } catch {
    // Sem armazenamento disponível o pedido continua valendo enquanto a página estiver aberta.
  }
}

export function readPendingGuestCheckout<T extends object>(now = Date.now()): T | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as T & { savedAt?: number };
    if (typeof saved.savedAt !== 'number' || now - saved.savedAt >= PENDING_TTL_MS) {
      sessionStorage.removeItem(PENDING_KEY);
      return null;
    }
    return saved;
  } catch {
    return null;
  }
}

export function clearPendingGuestCheckout(): void {
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // nada a limpar
  }
}
