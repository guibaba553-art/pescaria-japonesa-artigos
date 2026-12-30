export interface OrderCustomerFields {
  user_id?: string | null;
  guest_name?: string | null;
  guest_cpf?: string | null;
  guest_phone?: string | null;
  delivery_type?: string;
  shipping_address?: string | null;
  shipping_cep?: string | null;
}

export interface OrderCustomerProfile {
  name?: string | null;
  cpf?: string | null;
  phone?: string | null;
}

export function getOrderCustomer(order: OrderCustomerFields, profiles: Record<string, OrderCustomerProfile> = {}) {
  const profile = order.user_id ? profiles[order.user_id] : undefined;
  return {
    name: order.guest_name || profile?.name || 'Cliente visitante',
    cpf: order.guest_cpf || profile?.cpf || 'Não informado',
    phone: order.guest_phone || profile?.phone || 'Não informado',
    isGuest: !order.user_id,
  };
}

/** Only presents data already recorded on the order; never looks up a guest's account. */
export function OrderCustomerInfo({ order, profiles = {} }: {
  order: OrderCustomerFields;
  profiles?: Record<string, OrderCustomerProfile>;
}) {
  const customer = getOrderCustomer(order, profiles);
  const pickupPerson = order.delivery_type === 'pickup'
    ? order.shipping_address?.split('Pessoa que vai retirar:')[1]?.trim()
    : null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground break-words">
      <span><span>Nome:</span> <span>{customer.name}</span></span>
      <span><span>CPF:</span> <span className="font-mono">{customer.cpf}</span></span>
      <span><span>Telefone:</span>{' '}
        {customer.phone !== 'Não informado' ? (
          <a className="text-primary hover:underline" href={`tel:${customer.phone.replace(/\D/g, '')}`} onClick={e => e.stopPropagation()}>{customer.phone}</a>
        ) : <span>{customer.phone}</span>}
      </span>
      {customer.isGuest && <span className="rounded border border-border bg-muted px-2 py-0.5 font-medium">Compra rápida</span>}
      {order.delivery_type === 'pickup' ? (
        <span className="w-full"><span>Pessoa que vai retirar:</span>{' '}<span>{pickupPerson || 'O próprio comprador (outra pessoa não informada)'}</span></span>
      ) : (
        <>
          <span><span>CEP:</span> <span className="font-mono">{order.shipping_cep || 'Não informado'}</span></span>
          <span className="w-full"><span>Endereço de entrega:</span>{' '}<span>{order.shipping_address || 'Não informado'}</span></span>
        </>
      )}
    </div>
  );
}
