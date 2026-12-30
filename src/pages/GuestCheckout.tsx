import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, CreditCard, Loader2, MapPin, QrCode, Store, Truck } from 'lucide-react';
import { Header } from '@/components/Header';
import Footer from '@/components/Footer';
import { MobileBottomNav } from '@/components/MobileBottomNav';
import type { CreditCardFormHandle } from '@/components/CreditCardForm';
import type { ShippingOption } from '@/components/ShippingCalculator';
import { AddressFields, type AddressFieldsValue } from '@/components/AddressFields';
import { DeliveryCoverageNotice } from '@/components/DeliveryCoverageNotice';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { useCart } from '@/hooks/useCart';
import { supabase } from '@/integrations/supabase/client';
import { formatCEP, formatCPF, formatPhone } from '@/utils/validation';
import { clearPendingGuestCheckout, onlyDigits, readPendingGuestCheckout, savePendingGuestCheckout, validateGuestAddress, validateGuestCustomer } from '@/lib/guestCheckout';
import { classifyDeliveryCity, PARTNER_SHIPPING_OPTION } from '@/lib/partnerDelivery';
import { selectPixGateway, type PixGateway } from '@/lib/pixGatewayRouter';
import { PAYMENT_CONFIG } from '@/config/constants';
import { toast } from 'sonner';

const PixPaymentDialog = lazy(() => import('@/components/PixPaymentDialog').then((module) => ({ default: module.PixPaymentDialog })));
const CreditCardForm = lazy(() => import('@/components/CreditCardForm').then((module) => ({ default: module.CreditCardForm })));

type DeliveryType = 'pickup' | 'delivery';
type PaymentMethod = 'pix' | 'credit_card';

type PendingOrder = {
  orderId: string;
  guestToken: string;
  totalAmount: number;
  gateway: PixGateway;
};

type PixData = {
  orderId: string;
  guestToken: string;
  gateway: PixGateway;
  qrCode: string;
  qrCodeBase64: string;
  expiresAt?: string;
};

type SavedCheckout = {
  savedAt: number;
  pendingOrder: PendingOrder;
  pix: PixData | null;
  customer: { name: string; cpf: string; phone: string };
  pickupPerson?: string;
  deliveryType: DeliveryType;
  address: AddressFieldsValue;
  paymentMethod: PaymentMethod;
};

const emptyAddress: AddressFieldsValue = {
  cep: '',
  street: '',
  number: '',
  complement: '',
  neighborhood: '',
  city: '',
  state: '',
};

const money = (value: number) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export default function GuestCheckout() {
  const navigate = useNavigate();
  const { items, total, itemCount, clearCart } = useCart();
  const { state } = useLocation();
  const initialShipping = (state as { shipping?: ShippingOption } | null)?.shipping;
  const initialAddress = { ...emptyAddress, ...initialShipping?.address };
  const initialDelivery = initialShipping?.codigo === 'PARCEIRA' && classifyDeliveryCity(initialAddress.city, initialAddress.state) === 'partner';
  // Pedido já criado nesta aba: é retomado em vez de criar outro.
  const [saved] = useState(() => readPendingGuestCheckout<SavedCheckout>());
  const [editReceiving, setEditReceiving] = useState(!initialShipping && !saved);
  const cardRef = useRef<CreditCardFormHandle>(null);
  const submittingRef = useRef(false);
  const [customer, setCustomer] = useState(saved?.customer ?? { name: '', cpf: '', phone: '' });
  const [pickupPerson, setPickupPerson] = useState(saved?.pickupPerson ?? '');
  const [deliveryType, setDeliveryType] = useState<DeliveryType>(saved?.deliveryType ?? (initialDelivery ? 'delivery' : 'pickup'));
  const [address, setAddress] = useState<AddressFieldsValue>(saved?.address ?? initialAddress);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(saved?.paymentMethod ?? 'pix');
  const [installments, setInstallments] = useState(1);
  const [pendingOrder, setPendingOrder] = useState<PendingOrder | null>(saved?.pendingOrder ?? null);
  const [pix, setPix] = useState<PixData | null>(saved?.pix ?? null);
  const [pixOpen, setPixOpen] = useState(false);
  const [processing, setProcessing] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<{ orderId: string; deliveryType: DeliveryType } | null>(null);

  useEffect(() => {
    if (pendingOrder) {
      savePendingGuestCheckout({ pendingOrder, pix, customer, pickupPerson, deliveryType, address, paymentMethod }, saved?.pendingOrder.orderId === pendingOrder.orderId ? saved.savedAt : undefined);
    }
    // Os dados do cliente ficam travados depois que o pedido é criado.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingOrder, pix]);

  const finishOrder = (orderId: string) => {
    clearPendingGuestCheckout();
    clearCart();
    setPendingOrder(null);
    setPix(null);
    setPixOpen(false);
    setSuccess({ orderId, deliveryType });
  };

  const cancelPendingOrder = async () => {
    if (!pendingOrder || submittingRef.current) return;
    submittingRef.current = true;
    setProcessing('Cancelando o pedido...');
    setError('');
    try {
      const { data, error: invokeError } = await supabase.functions.invoke('cancel-checkout-order', {
        body: { orderId: pendingOrder.orderId, guestToken: pendingOrder.guestToken },
      });
      if (invokeError || !data?.success) {
        throw new Error(data?.error || 'Não foi possível cancelar. Se você já pagou, aguarde a confirmação.');
      }
      clearPendingGuestCheckout();
      setPendingOrder(null);
      setPix(null);
      setPixOpen(false);
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : 'Não foi possível cancelar o pedido.');
    } finally {
      submittingRef.current = false;
      setProcessing('');
    }
  };

  const shippingCost = deliveryType === 'delivery' ? PARTNER_SHIPPING_OPTION.valor : 0;
  const orderTotal = pendingOrder?.totalAmount ?? total + shippingCost;
  const coverage = deliveryType === 'delivery' && address.city
    ? classifyDeliveryCity(address.city, address.state)
    : null;
  const customerIsValid = validateGuestCustomer(customer) === null;
  const holderInfo = useMemo(() => customerIsValid
    ? {
        name: customer.name.trim(),
        email: 'guest@japaspesca.com.br',
        cpf: onlyDigits(customer.cpf),
        phone: onlyDigits(customer.phone),
      }
    : undefined, [customerIsValid, customer.name, customer.cpf, customer.phone]);

  const savedAddresses = useMemo(() => deliveryType === 'delivery' && address.cep ? [{ ...address, id: 'guest-address' }] : [], [deliveryType, address]);
  const addressComplete = validateGuestAddress(address) === null;

  const updateCustomer = (field: keyof typeof customer, value: string) => {
    const masked = field === 'cpf' ? formatCPF(value) : field === 'phone' ? formatPhone(value) : value;
    setCustomer((current) => ({ ...current, [field]: masked }));
    setError('');
  };

  const createOrder = async (): Promise<PendingOrder> => {
    const gateway = paymentMethod === 'credit_card' ? 'asaas' : selectPixGateway(total + shippingCost);
    const { data, error: invokeError } = await supabase.functions.invoke('create-guest-order', {
      body: {
        customer: {
          name: customer.name.trim(),
          cpf: onlyDigits(customer.cpf),
          phone: onlyDigits(customer.phone),
        },
        deliveryType,
        pickupPerson: deliveryType === 'pickup' ? pickupPerson.trim() || null : null,
        address: deliveryType === 'delivery' ? {
          ...address,
          cep: onlyDigits(address.cep),
          state: address.state.toUpperCase(),
        } : null,
        paymentMethod,
        paymentGateway: gateway,
        items: items.map((item) => ({
          productId: item.id,
          variationId: item.variationId || null,
          quantity: item.quantity,
        })),
      },
    });
    if (invokeError || !data?.success) {
      throw new Error(data?.error || invokeError?.message || 'Não foi possível criar o pedido.');
    }
    const order = {
      orderId: data.orderId as string,
      guestToken: data.guestToken as string,
      totalAmount: Number(data.totalAmount),
      gateway: gateway as PixGateway,
    };
    setPendingOrder(order);
    return order;
  };

  const openPix = (order: PendingOrder, result: { brCode?: string; brCodeBase64?: string; expiresAt?: string }) => {
    setPix({
      orderId: order.orderId,
      guestToken: order.guestToken,
      gateway: order.gateway,
      qrCode: result.brCode || '',
      qrCodeBase64: result.brCodeBase64 || '',
      expiresAt: result.expiresAt,
    });
    setPixOpen(true);
  };

  const generatePix = async (order: PendingOrder, refresh = false) => {
    const primary = order.gateway;
    const fnName = refresh
      ? 'refresh-pix'
      : primary === 'asaas' ? 'create-asaas-pix' : 'create-mercadopago-pix';
    const { data, error: invokeError } = await supabase.functions.invoke(fnName, {
      body: { orderId: order.orderId, guestToken: order.guestToken },
    });
    if (!invokeError && data?.success && data?.data) {
      openPix(order, data.data);
      return;
    }

    // Se o gateway principal estiver indisponível, tenta o outro sem criar outro pedido.
    if (!refresh) {
      const fallback: PixGateway = primary === 'asaas' ? 'mercadopago' : 'asaas';
      const fallbackFn = fallback === 'asaas' ? 'create-asaas-pix' : 'create-mercadopago-pix';
      const { data: fallbackData, error: fallbackError } = await supabase.functions.invoke(fallbackFn, {
        body: { orderId: order.orderId, guestToken: order.guestToken },
      });
      if (!fallbackError && fallbackData?.success && fallbackData?.data) {
        const fallbackOrder = { ...order, gateway: fallback };
        setPendingOrder(fallbackOrder);
        openPix(fallbackOrder, fallbackData.data);
        return;
      }
    }
    throw new Error(data?.error || invokeError?.message || 'Não foi possível gerar o PIX. Tente novamente.');
  };

  const handleSubmit = async () => {
    setError('');
    // O PIX deste pedido já existe: só reabre, sem novo pedido nem nova cobrança.
    if (pix && paymentMethod === 'pix') {
      setPixOpen(true);
      return;
    }
    if (submittingRef.current) return;
    if (!items.length && !pendingOrder) {
      setError('Seu carrinho está vazio.');
      return;
    }
    const customerError = validateGuestCustomer(customer);
    if (customerError) {
      setError(customerError);
      return;
    }
    if (deliveryType === 'delivery') {
      const addressError = validateGuestAddress(address);
      if (addressError) {
        setError(addressError);
        return;
      }
      if (coverage !== 'partner') {
        setError('Esta cidade não está na área de entrega. Escolha retirada na loja ou outro CEP.');
        return;
      }
    }
    if (paymentMethod === 'credit_card' && orderTotal < PAYMENT_CONFIG.CARD_MIN_ORDER_VALUE) {
      setError(`O valor mínimo para cartão é ${money(PAYMENT_CONFIG.CARD_MIN_ORDER_VALUE)}.`);
      return;
    }

    submittingRef.current = true;
    setProcessing(paymentMethod === 'pix' ? 'Gerando seu PIX...' : 'Processando o pagamento...');
    try {
      const order = pendingOrder ?? await createOrder();
      if (paymentMethod === 'pix') {
        await generatePix(order, !!pendingOrder);
        return;
      }

      const cardData = cardRef.current?.getData();
      if (!cardData) {
        setError('Confira os dados do cartão e do endereço de cobrança.');
        return;
      }
      let remoteIp = '127.0.0.1';
      try {
        const response = await fetch('https://api.ipify.org?format=json');
        const ipData = await response.json();
        remoteIp = ipData.ip || remoteIp;
      } catch {
        // O pagamento continua com o IP de contingência, como no checkout normal.
      }
      const { data, error: invokeError } = await supabase.functions.invoke(
        pendingOrder ? 'retry-payment-asaas' : 'create-payment-asaas',
        {
          body: {
            orderId: order.orderId,
            guestToken: order.guestToken,
            installmentCount: cardData.installmentCount || installments,
            saveCard: false,
            remoteIp,
            creditCard: cardData.creditCard,
            creditCardHolderInfo: cardData.creditCardHolderInfo,
            customerData: {
              name: customer.name.trim(),
              email: 'guest@japaspesca.com.br',
              cpfCnpj: onlyDigits(customer.cpf),
              phone: onlyDigits(customer.phone),
            },
          },
        },
      );
      if (invokeError || !data?.success) {
        throw new Error(data?.error || invokeError?.message || 'Pagamento não aprovado. Confira os dados e tente novamente.');
      }
      if (data.paymentStatus && data.paymentStatus !== 'CONFIRMED') {
        setError('Pagamento em análise. Não tente pagar novamente; aguarde a confirmação.');
        return;
      }
      finishOrder(order.orderId);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Não foi possível concluir a compra.');
    } finally {
      submittingRef.current = false;
      setProcessing('');
    }
  };

  if (success) {
    return (
      <div className="min-h-screen bg-background pt-20 lg:pt-32">
        <Header />
        <main className="container max-w-2xl py-12 px-4">
          <Card className="text-center">
            <CardContent className="py-12 space-y-5">
              <CheckCircle2 className="w-16 h-16 text-green-600 mx-auto" />
              <div className="space-y-2">
                <h1 className="text-2xl font-bold">Pedido recebido!</h1>
                <p className="text-muted-foreground">Número do pedido: <strong>{success.orderId.slice(0, 8)}</strong></p>
                <p className="text-sm text-muted-foreground">
                  {success.deliveryType === 'pickup'
                    ? 'A retirada será liberada após a confirmação do pagamento. Guarde o número do pedido.'
                    : 'Seu pedido será preparado para entrega após a confirmação do pagamento.'}
                </p>
              </div>
              <Button className="rounded-full" onClick={() => navigate('/')}>Voltar para a loja</Button>
            </CardContent>
          </Card>
        </main>
        <Footer />
        <MobileBottomNav />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background pt-20 lg:pt-32">
      <Header />
      <main className="container max-w-6xl py-8 px-4">
        <div className="mb-6">
          <h1 className="text-2xl md:text-3xl font-bold">Compra rápida</h1>
          <p className="text-muted-foreground mt-1">Finalize sem criar conta. Seus dados serão usados somente para este pedido.</p>
        </div>

        {!items.length && !pendingOrder ? (
          <Card><CardContent className="py-12 text-center space-y-4">
            <p>Seu carrinho está vazio.</p>
            <Button className="rounded-full" onClick={() => navigate('/produtos')}>Ver produtos</Button>
          </CardContent></Card>
        ) : (
          <div className="grid lg:grid-cols-[1fr_340px] gap-6 items-start">
            <div className="space-y-5">
              <Card>
                <CardHeader><CardTitle className="text-lg">1. Seus dados</CardTitle></CardHeader>
                <CardContent className="grid sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2 space-y-2">
                    <Label htmlFor="guest-name">Nome completo</Label>
                    <Input id="guest-name" disabled={!!pendingOrder} autoComplete="name" value={customer.name} onChange={(e) => updateCustomer('name', e.target.value)} placeholder="Seu nome e sobrenome" />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="guest-cpf">CPF</Label>
                    <Input id="guest-cpf" disabled={!!pendingOrder} inputMode="numeric" autoComplete="off" value={customer.cpf} onChange={(e) => updateCustomer('cpf', e.target.value)} placeholder="000.000.000-00" />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="guest-phone">Telefone com DDD</Label>
                    <Input id="guest-phone" disabled={!!pendingOrder} inputMode="tel" autoComplete="tel" value={customer.phone} onChange={(e) => updateCustomer('phone', e.target.value)} placeholder="(66) 99999-9999" />
                  </div>
                  {deliveryType === 'pickup' && (
                    <div className="sm:col-span-2 space-y-2">
                      <Label htmlFor="guest-pickup-person">Pessoa que vai retirar (opcional)</Label>
                      <Input id="guest-pickup-person" disabled={!!pendingOrder} maxLength={120} autoComplete="off" value={pickupPerson} onChange={(e) => setPickupPerson(e.target.value)} placeholder="Nome de quem vai retirar na loja" aria-describedby="guest-pickup-help" />
                      <p id="guest-pickup-help" className="text-xs text-muted-foreground">Preencha se outra pessoa for retirar. Se for você, pode deixar em branco.</p>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader><CardTitle className="text-lg">2. Como receber</CardTitle></CardHeader>
                <CardContent className="space-y-4">
                  {!editReceiving ? (
                    <div className="space-y-2">
                      <p className="font-medium">{deliveryType === 'delivery' ? 'Entrega pela transportadora parceira' : 'Retirada na loja · Sinop/MT'}</p>
                      {deliveryType === 'delivery' && addressComplete && <p className="text-sm text-muted-foreground">{address.street}, {address.number}{address.complement ? ` · ${address.complement}` : ''} — {address.neighborhood} · {address.city}/{address.state} · CEP {formatCEP(address.cep)}</p>}
                      <Button variant="link" className="px-0" disabled={!!pendingOrder} onClick={() => setEditReceiving(true)}>Alterar recebimento</Button>
                    </div>
                  ) : <div className="grid sm:grid-cols-2 gap-3">
                    <button type="button" disabled={!!pendingOrder} onClick={() => { setDeliveryType('pickup'); setError(''); }} className={`rounded-xl border p-4 text-left ${deliveryType === 'pickup' ? 'border-primary ring-2 ring-primary/20' : ''}`}>
                      <Store className="w-5 h-5 mb-2 text-primary" />
                      <span className="font-semibold block">Retirar na loja</span>
                      <span className="text-sm text-muted-foreground">Sinop/MT · sem frete</span>
                    </button>
                    <button type="button" disabled={!!pendingOrder} onClick={() => { setDeliveryType('delivery'); setError(''); }} className={`rounded-xl border p-4 text-left ${deliveryType === 'delivery' ? 'border-primary ring-2 ring-primary/20' : ''}`}>
                      <Truck className="w-5 h-5 mb-2 text-primary" />
                      <span className="font-semibold block">Entrega</span>
                      <span className="text-sm text-muted-foreground">Cidades parceiras · {money(PARTNER_SHIPPING_OPTION.valor)}</span>
                    </button>
                  </div>}
                  {deliveryType === 'delivery' && (
                    <div className="space-y-4">
                      {(editReceiving || !addressComplete) && <AddressFields value={address} onChange={setAddress} disabled={!!pendingOrder} />}
                      {coverage === 'unsupported' && <DeliveryCoverageNotice city={address.city} state={address.state} />}
                      {coverage === 'pickup' && <p className="text-sm rounded-lg bg-muted p-3">Este CEP é de Sinop. Selecione <strong>Retirar na loja</strong> para continuar sem frete.</p>}
                      {coverage === 'partner' && <p className="text-sm rounded-lg bg-green-50 text-green-800 p-3 flex items-center gap-2"><MapPin className="w-4 h-4" /> Entrega disponível para {address.city}/{address.state}. Frete fixo de {money(shippingCost)}.</p>}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader><CardTitle className="text-lg">3. Pagamento</CardTitle></CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid sm:grid-cols-2 gap-3">
                    <button type="button" disabled={!!pendingOrder} onClick={() => setPaymentMethod('pix')} className={`rounded-xl border p-4 text-left ${paymentMethod === 'pix' ? 'border-primary ring-2 ring-primary/20' : ''}`}>
                      <QrCode className="w-5 h-5 mb-2 text-primary" />
                      <span className="font-semibold block">PIX</span>
                      <span className="text-sm text-muted-foreground">Aprovação rápida</span>
                    </button>
                    <button type="button" disabled={!!pendingOrder} onClick={() => setPaymentMethod('credit_card')} className={`rounded-xl border p-4 text-left ${paymentMethod === 'credit_card' ? 'border-primary ring-2 ring-primary/20' : ''}`}>
                      <CreditCard className="w-5 h-5 mb-2 text-primary" />
                      <span className="font-semibold block">Cartão de crédito</span>
                      <span className="text-sm text-muted-foreground">Sem salvar o cartão</span>
                    </button>
                  </div>
                  {paymentMethod === 'credit_card' && (
                    <Suspense fallback={<p role="status">Carregando formulário do cartão...</p>}>
                    <CreditCardForm
                      ref={cardRef}
                      totalAmount={orderTotal}
                      onInstallmentChange={setInstallments}
                      saveCard={false}
                      allowSaveCard={false}
                      initialHolderInfo={holderInfo}
                      savedAddresses={savedAddresses}
                      loading={!!processing}
                    />
                    </Suspense>
                  )}
                </CardContent>
              </Card>

              {error && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">{error}</div>}
              <Button size="lg" className="w-full rounded-full" onClick={handleSubmit} disabled={!!processing}>
                {processing ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />{processing}</> : paymentMethod === 'pix' ? (pix ? <><QrCode className="w-4 h-4 mr-2" />Ver PIX gerado</> : 'Gerar PIX e continuar') : `Pagar ${money(orderTotal)}`}
              </Button>
              <p className="text-xs text-center text-muted-foreground">{pix && paymentMethod === 'pix'
                ? 'Seu PIX já foi gerado. Toque no botão acima para ver o QR Code novamente — nenhum pedido novo será criado.'
                : 'Não crie uma segunda cobrança: se o pagamento estiver em análise, aguarde a confirmação.'}</p>
              {pendingOrder && (
                <Button variant="link" className="w-full text-muted-foreground" disabled={!!processing} onClick={cancelPendingOrder}>Cancelar este pedido e começar de novo</Button>
              )}
            </div>

            <Card className="lg:sticky lg:top-24">
              <CardHeader><CardTitle className="text-lg">Resumo do pedido</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-3 max-h-64 overflow-auto">
                  {items.map((item) => (
                    <div key={item.cartItemKey} className="flex justify-between gap-3 text-sm">
                      <span>{item.quantity}× {item.name}</span>
                      <span className="whitespace-nowrap">{money(item.price * item.quantity)}</span>
                    </div>
                  ))}
                </div>
                <Separator />
                <div className="flex justify-between text-sm"><span>{itemCount} item(ns)</span><span>{money(total)}</span></div>
                <div className="flex justify-between text-sm"><span>Frete</span><span>{shippingCost ? money(shippingCost) : 'Grátis'}</span></div>
                <Separator />
                <div className="flex justify-between font-bold text-lg"><span>Total</span><span>{money(orderTotal)}</span></div>
              </CardContent>
            </Card>
          </div>
        )}
      </main>
      <Footer />
      <MobileBottomNav />

      {pix && pixOpen && (
        <Suspense fallback={<p role="status">Abrindo PIX...</p>}>
        <PixPaymentDialog
          open
          onOpenChange={(open) => { if (!open) setPixOpen(false); }}
          orderId={pix.orderId}
          guestToken={pix.guestToken}
          gateway={pix.gateway}
          qrCode={pix.qrCode}
          qrCodeBase64={pix.qrCodeBase64}
          expiresAt={pix.expiresAt}
          redirectTo={null}
          onRefreshPix={pendingOrder ? async () => {
            try {
              setProcessing('Gerando novo PIX...');
              await generatePix(pendingOrder, true);
            } catch (refreshError) {
              toast.error(refreshError instanceof Error ? refreshError.message : 'Não foi possível renovar o PIX.');
            } finally {
              setProcessing('');
            }
          } : undefined}
          onPaymentConfirmed={() => finishOrder(pix.orderId)}
        />
        </Suspense>
      )}
    </div>
  );
}
