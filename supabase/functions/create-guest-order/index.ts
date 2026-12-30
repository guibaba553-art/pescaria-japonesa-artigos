import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { z } from 'https://deno.land/x/zod@v3.22.4/mod.ts';
import { hashGuestToken } from '../_shared/guestAccess.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const partnerCities = new Set([
  'marcelandia', 'vera', 'itauba', 'nova guarita', 'apiacas', 'guaranta do norte',
  'alta floresta', 'terra nova do norte', 'colider', 'peixoto de azevedo', 'uniao do sul',
  'matupa', 'nova santa helena', 'nova bandeirantes', 'nova monte verde', 'paranaita',
  'novo mundo', 'carlinda', 'sorriso', 'claudia', 'santa carmem', 'feliz natal',
]);

function normalizeCity(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function validCpf(value: string): boolean {
  const cpf = value.replace(/\D/g, '');
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(cpf[i]) * (10 - i);
  let digit = 11 - (sum % 11);
  if (digit > 9) digit = 0;
  if (digit !== Number(cpf[9])) return false;
  sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(cpf[i]) * (11 - i);
  digit = 11 - (sum % 11);
  if (digit > 9) digit = 0;
  return digit === Number(cpf[10]);
}

const addressSchema = z.object({
  cep: z.string(),
  street: z.string().trim().min(1).max(160),
  number: z.string().trim().min(1).max(30),
  complement: z.string().trim().max(120).optional().default(''),
  neighborhood: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).max(120),
  state: z.string().trim().length(2),
});

const bodySchema = z.object({
  customer: z.object({
    name: z.string().trim().min(3).max(120),
    cpf: z.string().refine(validCpf, 'CPF inválido'),
    phone: z.string().refine((v) => /^\d{10,11}$/.test(v.replace(/\D/g, '')), 'Telefone inválido'),
  }),
  deliveryType: z.enum(['pickup', 'delivery']),
  pickupPerson: z.string().trim().max(120).nullable().optional(),
  address: addressSchema.nullable().optional(),
  paymentMethod: z.enum(['pix', 'credit_card']),
  paymentGateway: z.enum(['mercadopago', 'asaas']),
  items: z.array(z.object({
    productId: z.string().uuid(),
    variationId: z.string().uuid().nullable().optional(),
    quantity: z.number().positive().max(10000),
  })).min(1).max(100),
}).superRefine((body, ctx) => {
  if (body.deliveryType !== 'delivery') return;
  if (!body.address) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Endereço obrigatório para entrega' });
    return;
  }
  const city = normalizeCity(body.address.city);
  if (body.address.state.toUpperCase() !== 'MT' || !partnerCities.has(city)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Esta cidade não está na área de entrega' });
  }
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

export async function handleRequest(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'Método não permitido' }, 405);

  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message || 'Dados inválidos' }, 400);
    }
    const body = parsed.data;
    const address = body.deliveryType === 'delivery' ? body.address! : null;
    const shippingAddress = address
      ? `${address.street}, ${address.number}${address.complement ? ` — ${address.complement}` : ''} — ${address.neighborhood}, ${address.city}/${address.state.toUpperCase()}`
      : body.pickupPerson
        ? `Retirada na loja — Pessoa que vai retirar: ${body.pickupPerson}`
        : 'Retirada na loja';

    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
    const guestToken = Array.from(tokenBytes).map((b) => b.toString(16).padStart(2, '0')).join('');
    const tokenHash = await hashGuestToken(guestToken);

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    const { data, error } = await supabase.rpc('create_guest_order', {
      p_customer: {
        name: body.customer.name,
        cpf: body.customer.cpf.replace(/\D/g, ''),
        phone: body.customer.phone.replace(/\D/g, ''),
      },
      p_order: {
        delivery_type: body.deliveryType,
        shipping_address: shippingAddress,
        shipping_cep: address?.cep.replace(/\D/g, '') || '',
        shipping_street: address?.street || null,
        shipping_number: address?.number || null,
        shipping_complement: address?.complement || null,
        shipping_neighborhood: address?.neighborhood || null,
        shipping_city: address?.city || null,
        shipping_uf: address?.state.toUpperCase() || null,
        payment_method: body.paymentMethod,
        payment_gateway: body.paymentGateway,
      },
      p_items: body.items.map((item) => ({
        product_id: item.productId,
        variation_id: item.variationId || null,
        quantity: item.quantity,
      })),
      p_token_hash: tokenHash,
    });

    if (error || !data?.order_id) {
      console.error('create-guest-order:', error?.message || 'sem order_id');
      return jsonResponse({ error: error?.message || 'Não foi possível criar o pedido' }, 400);
    }

    return jsonResponse({
      success: true,
      orderId: data.order_id,
      guestToken,
      totalAmount: Number(data.total_amount),
    });
  } catch (error) {
    console.error('create-guest-order:', error);
    return jsonResponse({ error: 'Não foi possível criar o pedido. Tente novamente.' }, 500);
  }
}

if (!Deno.env.get('DENO_TEST')) serve(handleRequest);
