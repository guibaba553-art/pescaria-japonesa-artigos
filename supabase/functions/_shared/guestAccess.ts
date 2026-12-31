/** Acesso de visitante: o token só autoriza o pedido que o gerou. */
export async function hashGuestToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export async function isGuestOrderAuthorized(
  order: { user_id?: string | null; guest_access_token_hash?: string | null },
  guestToken?: string | null,
): Promise<boolean> {
  if (!guestToken || order.user_id != null || !order.guest_access_token_hash) return false;
  return (await hashGuestToken(guestToken)) === order.guest_access_token_hash;
}

/** Asaas exige um e-mail no titular; este endereço técnico não é usado para contato. */
export function guestTechnicalEmail(orderId: string): string {
  return `guest-${orderId}@japaspesca.com.br`;
}

/** The customer link is for history only; fiscal data belongs to this purchase. */
export function getGuestFiscalCustomer(order: any) {
  if (order.user_id || !order.guest_cpf) return null;
  return {
    full_name: order.guest_name || 'Cliente',
    cpf: order.guest_cpf,
    phone: order.guest_phone || '',
    cep: order.shipping_cep,
    street: order.shipping_street,
    number: order.shipping_number,
    complemento: order.shipping_complement,
    neighborhood: order.shipping_neighborhood,
    municipio: order.shipping_city,
    uf: order.shipping_uf,
  };
}

export async function getGuestCustomerData(supabase: any, order: any) {
  if (!order.user_id && order.guest_cpf) {
    return {
      name: order.guest_name || 'Cliente',
      email: guestTechnicalEmail(order.id),
      cpfCnpj: order.guest_cpf,
      phone: order.guest_phone || '',
    };
  }
  let customer: any = null;
  if (order.customer_id) {
    const { data } = await supabase
      .from('customers')
      .select('full_name, cpf, phone')
      .eq('id', order.customer_id)
      .maybeSingle();
    customer = data;
  }
  return {
    name: customer?.full_name || order.guest_name || 'Cliente',
    email: guestTechnicalEmail(order.id),
    cpfCnpj: customer?.cpf || order.guest_cpf || '',
    phone: customer?.phone || order.guest_phone || '',
  };
}
