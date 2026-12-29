import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { Loader2, Truck, Store } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { formatCEP, sanitizeNumericInput } from '@/utils/validation';

import { classifyDeliveryCity, lookupCepCity, PARTNER_SHIPPING_OPTION } from '@/lib/partnerDelivery';
import { AddressFields, type AddressFieldsValue } from '@/components/AddressFields';
import { DeliveryCoverageNotice } from '@/components/DeliveryCoverageNotice';

export interface ShippingOption {
  address?: AddressFieldsValue;
  codigo: string;
  nome: string;
  valor: number;
  prazoEntrega: number;
  company?: string | null;
  servico?: string | null;
}

interface ShippingProduct {
  id?: string;
  variationId?: string;
  quantity: number;
  price?: number;
}

interface ShippingCalculatorProps {
  onSelectShipping?: (option: ShippingOption) => void;
  products?: ShippingProduct[];
  collectAddress?: boolean;
}

export function ShippingCalculator({ onSelectShipping, collectAddress = true }: ShippingCalculatorProps) {
  const [cep, setCep] = useState('');
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<ShippingOption[]>([]);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const { toast } = useToast();

  // Opção de retirada na loja
  const pickupOption: ShippingOption = {
    codigo: 'RETIRADA',
    nome: 'Retirar na Loja',
    valor: 0,
    prazoEntrega: 0,
  };

  const handleCepChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const numeric = sanitizeNumericInput(e.target.value);
    if (numeric.length <= 8) setCep(numeric);
  };

  const [address, setAddress] = useState<AddressFieldsValue>({ cep: '', street: '', number: '', complement: '', neighborhood: '', city: '', state: '' });

  const [coverageMsg, setCoverageMsg] = useState<string | null>(null);
  const [unsupportedLoc, setUnsupportedLoc] = useState<{ city: string; state: string } | null>(null);

  // Frete pela transportadora parceira: identifica a cidade pelo CEP
  const fetchShippingForCep = async (cepDestino: string): Promise<ShippingOption[] | null> => {
    setCoverageMsg(null);
    setUnsupportedLoc(null);
    const loc = await lookupCepCity(cepDestino);
    if (!loc) {
      toast({ title: 'CEP não encontrado', description: 'Confira o CEP digitado', variant: 'destructive' });
      return null;
    }
    const cov = classifyDeliveryCity(loc.city, loc.state);
    const foundAddress = { cep: cepDestino, street: loc.street || '', neighborhood: loc.neighborhood || '', city: loc.city, state: loc.state, number: '', complement: '' };
    setAddress(foundAddress);
    if (cov === 'partner') return [{ ...PARTNER_SHIPPING_OPTION, address: foundAddress }];
    if (cov === 'pickup') {
      setCoverageMsg('Para Sinop o pedido é retirado na loja (grátis).');
      handleSelectOption(pickupOption);
      return [];
    }
    setUnsupportedLoc({ city: loc.city, state: loc.state });
    return [];
  };

  const calculateShipping = async () => {
    if (!cep || cep.length !== 8) {
      toast({ title: 'CEP inválido', description: 'Informe um CEP válido com 8 dígitos', variant: 'destructive' });
      return;
    }
    setLoading(true);
    setOptions([]);
    setSelectedOption(null);
    onSelectShipping?.(pickupOption);
    try {
      const opts = await fetchShippingForCep(cep);
      if (opts) setOptions(opts);
    } finally {
      setLoading(false);
    }
  };

  // Remove a opção "Retirar na Loja" e qualquer transportadora que a loja não consiga
  // gerar etiqueta (hoje só compramos etiqueta pelo Melhor Envio — opções "frenet-..."
  // não são oferecidas ao cliente para evitar pedido sem como despachar).
  const filterDeliveryOnly = (opts: ShippingOption[]) =>
    opts.filter(
      (o) =>
        o.codigo !== 'RETIRADA' &&
        !o.codigo.startsWith('frenet-') &&
        !/retir/i.test(o.nome) &&
        !/retir/i.test(o.servico || '')
    );

  // Identifica o mais barato e o mais rápido em uma lista de opções
  const getHighlights = (opts: ShippingOption[]) => {
    if (!opts || opts.length === 0) return { cheapestCode: null, fastestCode: null };
    const cheapest = [...opts].sort((a, b) => a.valor - b.valor)[0];
    const fastest = [...opts].sort((a, b) => a.prazoEntrega - b.prazoEntrega)[0];
    return {
      cheapestCode: cheapest?.codigo ?? null,
      fastestCode: fastest?.codigo ?? null,
    };
  };

  // Ordena: mais barato primeiro, depois mais rápido, depois o resto por preço
  const sortByCheapestThenFastest = (opts: ShippingOption[]) => {
    const { cheapestCode, fastestCode } = getHighlights(opts);
    return [...opts].sort((a, b) => {
      if (a.codigo === cheapestCode) return -1;
      if (b.codigo === cheapestCode) return 1;
      if (a.codigo === fastestCode) return -1;
      if (b.codigo === fastestCode) return 1;
      return a.valor - b.valor;
    });
  };

  const handleSelectOption = (option: ShippingOption) => {
    setSelectedOption(option.codigo);
    onSelectShipping?.(option.codigo === 'PARCEIRA' ? { ...option, address } : option);
  };

  return (
    <div className="space-y-4">

      {/* Opção de Retirada na Loja */}
      <div className="space-y-2">
        <Label>Opções de Entrega</Label>
        <Card
          className={`p-3 cursor-pointer transition-all ${
            selectedOption === 'RETIRADA' ? 'border-primary bg-primary/5 border-2' : 'hover:border-accent'
          }`}
          onClick={() => handleSelectOption(pickupOption)}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Store className="h-5 w-5 text-primary" />
              <div>
                <p className="font-medium">Retirar na Loja</p>
                <p className="text-sm text-muted-foreground">Disponível imediatamente - Sinop/MT</p>
              </div>
            </div>
            <p className="font-bold text-lg text-green-600">GRÁTIS</p>
          </div>
        </Card>
      </div>

      {/* Cálculo de Frete por CEP avulso */}
      {(
        <div className="space-y-2">
          <Label htmlFor="cep">Ou calcule o frete para outro CEP</Label>
          <div className="flex gap-2">
            <Input
              id="cep"
              placeholder="00000-000"
              value={formatCEP(cep)}
              onChange={handleCepChange}
              maxLength={9}
              className="flex-1"
            />
            <Button onClick={calculateShipping} disabled={loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Calcular'}
            </Button>
          </div>
        </div>
      )}

      {collectAddress && selectedOption === 'PARCEIRA' && (
        <div className="space-y-3">
          <p className="text-sm font-medium">Endereço de entrega</p>
          <AddressFields value={address} onChange={(next) => {
            setAddress(next);
            if (classifyDeliveryCity(next.city, next.state) === 'partner') {
              onSelectShipping?.({ ...PARTNER_SHIPPING_OPTION, address: next });
            } else {
              onSelectShipping?.(pickupOption);
            }
          }} />
        </div>
      )}

      {coverageMsg && <p className="text-sm text-muted-foreground">{coverageMsg}</p>}
      {unsupportedLoc && (
        <DeliveryCoverageNotice city={unsupportedLoc.city} state={unsupportedLoc.state} showPickupHint={false} />
      )}

      {options.length > 0 && (() => {
        const delivery = filterDeliveryOnly(options);
        if (delivery.length === 0) return null;
        const { cheapestCode, fastestCode } = getHighlights(delivery);
        return (
          <div className="space-y-2">
            {sortByCheapestThenFastest(delivery).map((option) => {
              const isCheapest = option.codigo === cheapestCode;
              const isFastest = option.codigo === fastestCode && !isCheapest;
              return (
                <Card
                  key={option.codigo}
                  className={`p-3 cursor-pointer transition-all ${
                    selectedOption === option.codigo
                      ? 'border-primary bg-primary/5 border-2'
                      : 'hover:border-accent'
                  }`}
                  onClick={() => handleSelectOption(option)}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Truck className="h-4 w-4 text-muted-foreground" />
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="font-medium">{option.nome}</p>
                          {isCheapest && (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                              Mais barato
                            </span>
                          )}
                          {isFastest && (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-400 border border-blue-500/30">
                              Mais rápido
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {option.prazoEntrega > 0 ? `Entrega em ${option.prazoEntrega} dias úteis` : 'Entrega regional — valor fixo'}
                        </p>
                      </div>
                    </div>
                    <p className="font-bold text-lg">
                      {option.valor === 0 ? 'GRÁTIS' : `R$ ${option.valor.toFixed(2).replace('.', ',')}`}
                    </p>
                  </div>
                </Card>
              );
            })}
          </div>
        );
      })()}

    </div>
  );
}
