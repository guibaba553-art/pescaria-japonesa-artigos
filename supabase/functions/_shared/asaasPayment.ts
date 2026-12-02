// Shared Asaas credit card payment processor
// Used by create-payment-asaas and retry-payment-asaas

import { triggerAutoFiscal } from './triggerAutoFiscal.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { findOrCreateCustomer } from './asaasCustomer.ts';
import { resolveCardholderEmail, resolveOptionalCustomerEmail } from './payerEmail.ts';
import { validateCreditCardFields } from './cardValidation.ts';
import { handlePaymentConfirmed } from './stockHandler.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

export interface PaymentBody {
  orderId: string;
  installmentCount: number;
  saveCard?: boolean;
  remoteIp: string;
  customerData: Record<string, unknown>;
  creditCard?: {
    holderName: string;
    number: string;
    expiryMonth: string;
    expiryYear: string;
    ccv: string;
  };
  creditCardHolderInfo?: {
    name: string;
    email: string;
    cpfCnpj: string;
    postalCode: string;
    addressNumber: string;
    addressComplement?: string;
    phone: string;
    mobilePhone?: string;
  };
  creditCardToken?: string;
}

export interface PaymentConfig {
  /** Check for existing asaas_payment_id (P29) — true for first attempt, false for retry */
  checkDuplicateCharge: boolean;
  /** Enforce 10-minute window since last payment attempt — true for retry */
  checkTimeWindow: boolean;

}

export async function processAsaasCreditCardPayment(
  req: Request,
  body: PaymentBody,
  config: PaymentConfig,
): Promise<Response> {
  // ── Authentication ──────────────────────────────────────────────────────
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return new Response(
      JSON.stringify({ error: 'Authentication required' }),
      { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const token = authHeader.replace('Bearer ', '');
  const { data: { user }, error: authError } = await supabase.auth.getUser(token);
  if (authError || !user) {
    return new Response(
      JSON.stringify({ error: 'Invalid authentication' }),
      { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // ── Guarda: telefone confirmado obrigatório (espelha a guarda do checkout) ──
  // Vale para create-payment-asaas E retry-payment-asaas (handler compartilhado).
  if (!user.phone_confirmed_at) {
    return new Response(
      JSON.stringify({ error: 'PHONE_NOT_CONFIRMED' }),
      { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // ── Parse and validate body ─────────────────────────────────────────────
  const {
    orderId,
    installmentCount,
    saveCard,
    remoteIp,
    customerData,
    creditCard,
    creditCardHolderInfo,
    creditCardToken,
  } = body;

  if (!orderId || installmentCount == null || !remoteIp || !customerData) {
    return new Response(
      JSON.stringify({ error: 'Missing required fields: orderId, installmentCount, remoteIp, customerData' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  if (installmentCount < 1) {
    return new Response(
      JSON.stringify({ error: 'Número de parcelas inválido.' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  if (!creditCardToken && (!creditCard || !creditCardHolderInfo)) {
    return new Response(
      JSON.stringify({ error: 'Either creditCardToken or creditCard+creditCardHolderInfo must be provided' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // ── P09: Zod card validation (only for new cards, skip if tokenized) ────
  if (creditCard && !creditCardToken) {
    const cardErrors = validateCreditCardFields({
      cardNumber: creditCard.number,
      holderName: creditCard.holderName,
      expiryMonth: creditCard.expiryMonth,
      expiryYear: creditCard.expiryYear,
      ccv: creditCard.ccv,
    });
    if (cardErrors.length > 0) {
      return new Response(
        JSON.stringify({ error: cardErrors.join('. ') }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }
  }

  // ── Order validation ────────────────────────────────────────────────────
  const { data: order, error: orderError } = await supabase
    .from('orders')
    .select('id, user_id, status, total_amount, payment_attempts, last_payment_attempt_at, asaas_payment_id, delivery_type, shipping_service_id')
    .eq('id', orderId)
    .single();

  if (orderError || !order) {
    return new Response(
      JSON.stringify({ error: 'Pedido não encontrado' }),
      { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  if (order.user_id !== user.id) {
    return new Response(
      JSON.stringify({ error: 'Acesso não autorizado a este pedido' }),
      { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  if (order.payment_attempts >= 3) {
    return new Response(
      JSON.stringify({ error: 'Número máximo de tentativas de pagamento excedido.' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // ── P29: Duplicate charge check (only for first attempt) ────────────────
  if (config.checkDuplicateCharge && order.asaas_payment_id && order.status === 'aguardando_pagamento') {
    return new Response(
      JSON.stringify({ error: 'Este pedido já possui uma cobrança em processamento.' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  if (order.status !== 'aguardando_pagamento') {
    return new Response(
      JSON.stringify({ error: 'Este pedido já foi pago.' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // Valor mínimo de R$ 5 para cartão de crédito (exigência Asaas)
  const orderTotal = Number(order.total_amount);
  if (orderTotal < 5) {
    return new Response(
      JSON.stringify({ error: 'Pedidos via cartão devem ser de no mínimo R$ 5,00.' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // ── Delivery/pickup validation ────────────────────────────────────────
  if (!order.delivery_type || !['delivery', 'pickup'].includes(order.delivery_type)) {
    return new Response(
      JSON.stringify({ error: 'Selecione uma forma de entrega antes de finalizar o pedido.' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
  if (order.delivery_type === 'delivery' && !order.shipping_service_id) {
    return new Response(
      JSON.stringify({ error: 'Selecione um frete para entrega antes de finalizar o pedido.' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // ── Time window (only for retry) ────────────────────────────────────────
  if (config.checkTimeWindow && order.last_payment_attempt_at) {
    const lastAttempt = new Date(order.last_payment_attempt_at).getTime();
    const now = Date.now();
    const diffMinutes = (now - lastAttempt) / 1000 / 60;
    if (diffMinutes > 10) {
      return new Response(
        JSON.stringify({ error: 'Tempo limite para retentar o pagamento expirou. Faça um novo pedido.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }
  }

  // ── Asaas setup ─────────────────────────────────────────────────────────
  const asaasApiKey = Deno.env.get('ASAAS_API_KEY');
  const asaasEnv = Deno.env.get('ASAAS_ENVIRONMENT') || 'sandbox';
  if (!asaasApiKey) {
    throw new Error('ASAAS_API_KEY não configurada');
  }
  const baseUrl = asaasEnv === 'production'
    ? 'https://api.asaas.com'
    : 'https://api-sandbox.asaas.com';
  const asaasHeaders: Record<string, string> = {
    'access_token': asaasApiKey,
    'Content-Type': 'application/json',
    'User-Agent': 'JapasPesca/1.0.0',
  };

  // ── Payer email escada (spec seção 4, Fluxo C) ────────────────────────
  // O body é montado client-side com `email: user?.email || ''` — para
  // usuário só-telefone o e-mail chega vazio. Resolve server-side.
  const { data: profile } = await supabase
    .from('profiles')
    .select('card_contact_email')
    .eq('id', user.id)
    .single();

  const emailInput = {
    authEmail: user.email,
    authEmailConfirmed: !!user.email_confirmed_at,
    contactEmail: profile?.card_contact_email ?? null,
    userId: user.id,
  };

  const emailFromBody = String(customerData.email ?? '').trim();
  const resolvedCustomerEmail = emailFromBody || resolveOptionalCustomerEmail(emailInput);
  const customerDataForAsaas: Record<string, unknown> = {
    name: customerData.name,
    ...(resolvedCustomerEmail ? { email: resolvedCustomerEmail } : {}),
    cpfCnpj: customerData.cpfCnpj,
    phone: customerData.phone,
  };

  // ── Customer ────────────────────────────────────────────────────────────
  const customer = await findOrCreateCustomer(supabase, user.id, customerDataForAsaas, asaasApiKey, asaasEnv);

  // ── P01: Look up UUID in saved_payment_methods → Asaas token ────────────
  let cardToken = creditCardToken;
  if (cardToken && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cardToken)) {
    const { data: savedMethod } = await supabase
      .from('saved_payment_methods')
      .select('asaas_credit_card_token')
      .eq('id', cardToken)
      .maybeSingle();
    if (savedMethod?.asaas_credit_card_token) {
      cardToken = savedMethod.asaas_credit_card_token;
    }
  }

  // ── Build payment payload ───────────────────────────────────────────────
  const dueDate = new Date().toISOString().split('T')[0];
  const paymentPayload: Record<string, unknown> = {
    customer: customer.id,
    billingType: 'CREDIT_CARD',
    value: Number(order.total_amount),
    dueDate,
    remoteIp,
  };

  // Installment fields: only send when ≥2 parcels (1x = à vista, not installment)
  if (Number(installmentCount) >= 2) {
    const total = Number(order.total_amount);
    const count = Number(installmentCount);
    const installmentValue = Math.floor(total * 100 / count) / 100;
    paymentPayload.installmentCount = count;
    paymentPayload.installmentValue = installmentValue;
  }

  if (cardToken) {
    paymentPayload.creditCardToken = cardToken;
  } else if (creditCard && creditCardHolderInfo) {
    // New card — send raw data. Tokenization happens after approval.
    paymentPayload.creditCard = {
      holderName: creditCard.holderName,
      number: creditCard.number,
      expiryMonth: creditCard.expiryMonth,
      expiryYear: creditCard.expiryYear,
      ccv: creditCard.ccv,
    };
    paymentPayload.creditCardHolderInfo = {
      name: creditCardHolderInfo.name,
      email: String(creditCardHolderInfo.email ?? '').trim() || resolveCardholderEmail(emailInput),
      cpfCnpj: creditCardHolderInfo.cpfCnpj,
      postalCode: creditCardHolderInfo.postalCode,
      addressNumber: creditCardHolderInfo.addressNumber,
      addressComplement: creditCardHolderInfo.addressComplement,
      phone: creditCardHolderInfo.phone,
      mobilePhone: creditCardHolderInfo.mobilePhone,
    };
  } else {
    return new Response(
      JSON.stringify({ success: false, error: 'Dados do cartão não fornecidos.' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // ── Call Asaas API ──────────────────────────────────────────────────────
  const paymentResponse = await fetch(`${baseUrl}/v3/payments`, {
    method: 'POST',
    headers: asaasHeaders,
    body: JSON.stringify(paymentPayload),
  });

  const paymentResult = await paymentResponse.json();

  // ── Handle declined / error ─────────────────────────────────────────────
  if (!paymentResponse.ok) {
    const newAttempts = (order.payment_attempts || 0) + 1;
    await supabase
      .from('orders')
      .update({
        payment_attempts: newAttempts,
        last_payment_attempt_at: new Date().toISOString(),
      })
      .eq('id', orderId);

    const errorMessage = paymentResult?.errors?.[0]?.description
      || paymentResult?.error
      || 'Cartão recusado. Verifique os dados e tente novamente.';

    console.error('Asaas payment error:', paymentResponse.status, JSON.stringify(paymentResult));

    const responseBody: Record<string, unknown> = {
      success: false,
      error: errorMessage,
      attemptsRemaining: Math.max(0, 3 - newAttempts),
    };
    if (newAttempts >= 3) {
      responseBody.maxAttemptsReached = true;
    }

    return new Response(JSON.stringify(responseBody), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // ── Handle success ──────────────────────────────────────────────────────
  const asaasPaymentId: string = paymentResult.id;
  const paymentStatus: string = paymentResult.status;
  const asaasInstallmentId: string | undefined = paymentResult.installment;
  const invoiceNumber: string | undefined = paymentResult.invoiceNumber;

  const paymentData = {
    id: asaasPaymentId,
    status: paymentStatus,
    installments: paymentResult.installmentCount || Number(installmentCount),
    value: Number(order.total_amount),
    netValue: paymentResult.netValue ? Number(paymentResult.netValue) : undefined,
  };

  // ── Non-CONFIRMED (pending analysis, etc.) ─────────────────────────────
  if (paymentStatus !== 'CONFIRMED') {
    // asaas_payment_id em UPDATE próprio, isolado de colunas opcionais
    // (asaas_installment_id / asaas_invoice_number) que podem não existir no banco.
    const { error: pendingSaveError } = await supabase
      .from('orders')
      .update({
        asaas_payment_id: asaasPaymentId,
        payment_gateway: 'asaas',
        payment_method: 'credit_card',
        installments: Number(paymentResult.installmentCount) || Number(installmentCount) || 1,
        payment_attempts: (order.payment_attempts || 0) + 1,
        last_payment_attempt_at: new Date().toISOString(),
      })
      .eq('id', orderId);

    if (pendingSaveError) {
      throw pendingSaveError;
    }

    // Colunas opcionais — falhas aqui não podem impedir a gravação do payment_id.
    if (asaasInstallmentId || invoiceNumber) {
      const optionalData: Record<string, unknown> = {};
      if (asaasInstallmentId) optionalData.asaas_installment_id = asaasInstallmentId;
      if (invoiceNumber) optionalData.asaas_invoice_number = invoiceNumber;

      const { error: optionalError } = await supabase
        .from('orders')
        .update(optionalData)
        .eq('id', orderId);
      if (optionalError) {
        console.error('Falha ao gravar colunas opcionais Asaas (não-bloqueante):', optionalError.message);
      }
    }

    return new Response(
      JSON.stringify({ success: true, payment: paymentData, paymentStatus: paymentStatus }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }

  // ── Payment CONFIRMED ───────────────────────────────────────────────────
  // asaas_payment_id em UPDATE próprio, isolado de colunas opcionais.
  const { error: confirmedSaveError } = await supabase
    .from('orders')
    .update({
      status: 'em_preparo',
      asaas_payment_id: asaasPaymentId,
      payment_gateway: 'asaas',
      payment_method: 'credit_card',
      installments: Number(paymentResult.installmentCount) || Number(installmentCount) || 1,
      payment_attempts: (order.payment_attempts || 0) + 1,
      last_payment_attempt_at: new Date().toISOString(),
    })
    .eq('id', orderId);

  if (confirmedSaveError) {
    throw confirmedSaveError;
  }
  await triggerAutoFiscal(orderId);

  // Colunas opcionais — falhas aqui não podem impedir a gravação do payment_id.
  if (asaasInstallmentId || invoiceNumber) {
    const confirmedOptional: Record<string, unknown> = {};
    if (asaasInstallmentId) confirmedOptional.asaas_installment_id = asaasInstallmentId;
    if (invoiceNumber) confirmedOptional.asaas_invoice_number = invoiceNumber;

    const { error: confirmedOptionalError } = await supabase
      .from('orders')
      .update(confirmedOptional)
      .eq('id', orderId);
    if (confirmedOptionalError) {
      console.error('Falha ao gravar colunas opcionais Asaas (não-bloqueante):', confirmedOptionalError.message);
    }
  }

  // Decrementar estoque via shared handler
  await handlePaymentConfirmed(supabase, supabaseUrl, supabaseKey, orderId);

  // ── Extract token from Asaas response and save if requested ─────────────
  const paymentCard = paymentResult.creditCard as Record<string, unknown> | undefined;
  const paymentCardToken = paymentCard?.creditCardToken as string | undefined;
  const paymentCardBrand = paymentResult.creditCardBrandName
    || (paymentCard?.creditCardBrand as string)
    || (paymentCard?.brand as string)
    || '';
  const paymentLast4 = (paymentCard?.creditCardNumber as string)?.slice(-4)
    || (paymentCard?.lastFourDigits as string)
    || creditCard?.number?.slice(-4)
    || '';

  let cardInfo: Record<string, unknown> | undefined;

  if (paymentCardToken && saveCard && !cardToken && creditCard) {
    // New card — save for future purchases
    try {
      await supabase.from('saved_payment_methods').insert({
        user_id: user.id,
        payment_method: 'credit_card',
        asaas_credit_card_token: paymentCardToken,
        card_brand: paymentCardBrand,
        card_last4: paymentLast4,
        cardholder_name: creditCard.holderName,
        card_exp_month: creditCard.expiryMonth,
        card_exp_year: String(Number(creditCard.expiryYear) % 100).padStart(2, '0'),
      });
    } catch (e) {
      console.error('Erro ao salvar cartão tokenizado:', e);
    }
  }

  if (paymentCardToken) {
    cardInfo = {
      brand: paymentCardBrand,
      last4: paymentLast4,
      creditCardToken: paymentCardToken,
      cardExpiryMonth: creditCard?.expiryMonth || '',
      cardExpiryYear: creditCard?.expiryYear || '',
    };
  }

  // ── Return success ────────────────────────────────────────────────────
  return new Response(
    JSON.stringify({ success: true, payment: paymentData, cardInfo }),
    { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
  );
}
