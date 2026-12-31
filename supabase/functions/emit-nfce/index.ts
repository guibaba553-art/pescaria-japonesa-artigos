import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getGuestFiscalCustomer } from "../_shared/guestAccess.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface CartItem {
  product_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  ncm?: string;
  cfop?: string;
  csosn?: string;
  origem?: string;
  unidade?: string;
  cest?: string;
}

interface RequestBody {
  items: CartItem[];
  payment_method: 'dinheiro' | 'cartao_credito' | 'cartao_debito' | 'pix' | 'outros';
  total_amount: number;
  customer?: {
    cpf?: string;
    cnpj?: string;
    nome?: string;
  };
  order_id?: string;
}

// Mapeia método de pagamento para código Focus NFe
function getPaymentCode(method: string): string {
  const map: Record<string, string> = {
    dinheiro: '01',
    cartao_credito: '03',
    cartao_debito: '04',
    pix: '17',
    outros: '99',
  };
  return map[method] || '99';
}

// Limpa CPF/CNPJ removendo pontuação
function cleanDoc(doc?: string): string {
  return (doc || '').replace(/\D/g, '');
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // Autenticação
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Não autorizado' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const bearerToken = authHeader.replace('Bearer ', '').trim();
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const internalSecret = req.headers.get('x-internal-secret') || '';
    // Modo interno: chamada vinda do trigger/edge function auto-emit-fiscal.
    // Usa Bearer = service role + header x-internal-secret = service role.
    const isInternalCall = !!serviceRoleKey && bearerToken === serviceRoleKey && internalSecret === serviceRoleKey;

    let userIdForRateLimit: string;

    if (isInternalCall) {
      // Lê user_id (operador) do payload pré-parseado mais à frente.
      // Aqui só marcamos que pular auth e usar _internal_user_id depois.
      userIdForRateLimit = ''; // será preenchido após o parse do body
    } else {
      const { data: { user }, error: authError } = await supabase.auth.getUser(bearerToken);

      if (authError || !user) {
        return new Response(JSON.stringify({ error: 'Não autorizado' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Verificar role admin/employee
      const { data: roleCheck } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', user.id)
        .in('role', ['admin', 'employee']);

      if (!roleCheck || roleCheck.length === 0) {
        return new Response(JSON.stringify({ error: 'Acesso negado' }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Rate limiting
      const { data: rateLimitCheck } = await supabase.rpc('check_fiscal_rate_limit', {
        p_user_id: user.id,
        p_function_name: 'emit-nfce',
        p_max_requests: 100,
        p_window_hours: 1,
      });

      if (!rateLimitCheck) {
        return new Response(
          JSON.stringify({ error: 'Limite de emissões excedido. Máximo 100 NFC-e por hora.' }),
          { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      userIdForRateLimit = user.id;
    }

    // Stub para compatibilidade com referências a `user.id` no resto da função.
    // No modo interno, será sobrescrito após parse do body.
    let user = { id: userIdForRateLimit } as { id: string };


    const body = (await req.json()) as RequestBody & { _internal_user_id?: string; guest_order?: boolean };

    if (isInternalCall) {
      const internalUserId = body._internal_user_id;
      if (internalUserId) {
        user = { id: internalUserId };
        const { data: rateLimitCheck } = await supabase.rpc('check_fiscal_rate_limit', {
          p_user_id: internalUserId,
          p_function_name: 'emit-nfce',
          p_max_requests: 100,
          p_window_hours: 1,
        });
        if (!rateLimitCheck) {
          return new Response(JSON.stringify({ error: 'Limite de emissões excedido (interno).' }), {
            status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      } else if (body.guest_order === true) {
        // Pedido de visitante: não há usuário para limitar, mas a chamada interna
        // continua protegida pela service role e pelo pedido já validado.
        user = { id: 'guest' };
      } else {
        return new Response(JSON.stringify({ error: 'Chamada interna sem _internal_user_id' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    // Idempotência: se já existe uma emissão bem-sucedida ou pendente recente
    // para este pedido, não duplicar. Evita corrida entre trigger e frontend.
    if (body.order_id) {
      const { data: existing } = await supabase
        .from('nfe_emissions')
        .select('id, status, nfe_number, nfe_key, danfe_url, created_at')
        .eq('order_id', body.order_id)
        .eq('modelo', '65')
        .in('status', ['success', 'pending', 'processing'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (existing) {
        return new Response(
          JSON.stringify({
            success: true,
            skipped: true,
            reason: 'already_emitted_or_in_progress',
            emission_id: existing.id,
            status: existing.status,
            nfe_number: existing.nfe_number,
            nfe_key: existing.nfe_key,
            danfe_url: existing.danfe_url,
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
        );
      }
    }

    // The customer link identifies history, not the recipient data for this purchase.
    // Applies to both the admin button and automatic emission.
    if (body.order_id) {
      const { data: order, error: orderError } = await supabase.from('orders')
        .select('user_id, guest_name, guest_cpf, guest_phone')
        .eq('id', body.order_id).maybeSingle();
      if (orderError) throw orderError;
      const guestCustomer = order && getGuestFiscalCustomer(order);
      if (guestCustomer) {
        body.customer = { cpf: guestCustomer.cpf, nome: guestCustomer.full_name };
      }
    }

    if (!body.items || body.items.length === 0) {
      return new Response(JSON.stringify({ error: 'Itens são obrigatórios' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }


    // Buscar configurações Focus NFe
    const { data: focusSettings, error: focusError } = await supabase
      .from('focus_nfe_settings')
      .select('*')
      .limit(1)
      .maybeSingle();

    if (focusError || !focusSettings?.enabled) {
      return new Response(
        JSON.stringify({ error: 'Focus NFe não está habilitada nas configurações' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // CSC: a Focus NFe usa o CSC cadastrado no painel deles para a empresa.
    // Não enviamos csc_id/csc_token no payload — a Focus assina o QR Code
    // automaticamente com o CSC vinculado ao CNPJ no painel.

    // Buscar dados da empresa emitente
    const { data: company, error: companyError } = await supabase
      .from('company_fiscal_data')
      .select('*')
      .limit(1)
      .maybeSingle();

    if (companyError || !company) {
      return new Response(
        JSON.stringify({ error: 'Dados fiscais da empresa não cadastrados' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const isProducao = focusSettings.ambiente === 'producao';

    // Em produção usamos o Token Principal (mesmo usado para gestão da empresa).
    // Em homologação seguimos com o token de homologação.
    const focusToken = isProducao
      ? Deno.env.get('FOCUS_NFE_TOKEN_PRINCIPAL')
      : Deno.env.get('FOCUS_NFE_TOKEN_HOMOLOGACAO');

    if (!focusToken) {
      return new Response(
        JSON.stringify({
          error: isProducao
            ? 'Token Principal Focus NFe não configurado (FOCUS_NFE_TOKEN_PRINCIPAL)'
            : 'Token Focus NFe de HOMOLOGAÇÃO não configurado',
        }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const focusBaseUrl = isProducao
      ? 'https://api.focusnfe.com.br'
      : 'https://homologacao.focusnfe.com.br';

    const nfceSeries = String(focusSettings.serie_nfce || 1);
    const configuredNextNumber = Math.max(Number(focusSettings.proximo_numero_nfce || 1), 1);
    let nextNumberCursor = configuredNextNumber;
    let currentNfceNumber = configuredNextNumber;
    const getCurrentNfceNumber = () => String(currentNfceNumber);

    const reserveNfceNumber = async (minNumber = 1) => {
      const desiredNumber = Math.max(minNumber, 1);

      if (!focusSettings.id) {
        currentNfceNumber = Math.max(nextNumberCursor, desiredNumber);
        nextNumberCursor = currentNfceNumber + 1;
        return currentNfceNumber;
      }

      for (let reserveAttempt = 1; reserveAttempt <= 8; reserveAttempt += 1) {
        const reservedNumber = Math.max(nextNumberCursor, desiredNumber);
        const { data, error } = await supabase
          .from('focus_nfe_settings')
          .update({
            proximo_numero_nfce: reservedNumber + 1,
            updated_at: new Date().toISOString(),
          })
          .eq('id', focusSettings.id)
          .eq('proximo_numero_nfce', nextNumberCursor)
          .select('proximo_numero_nfce')
          .maybeSingle();

        if (!error && data) {
          currentNfceNumber = reservedNumber;
          nextNumberCursor = reservedNumber + 1;
          return reservedNumber;
        }

        const { data: latestSettings, error: latestSettingsError } = await supabase
          .from('focus_nfe_settings')
          .select('proximo_numero_nfce')
          .eq('id', focusSettings.id)
          .single();

        if (latestSettingsError || !latestSettings) {
          console.error('Erro ao recarregar sequência NFC-e:', latestSettingsError);
          break;
        }

        nextNumberCursor = Math.max(Number(latestSettings.proximo_numero_nfce || 1), desiredNumber);
      }

      throw new Error('Não foi possível reservar a próxima numeração da NFC-e. Tente novamente.');
    };

    const ensureNextNfceNumberAtLeast = async (minNextNumber: number) => {
      if (!focusSettings.id || !Number.isFinite(minNextNumber) || minNextNumber < 1) return;
      if (minNextNumber <= nextNumberCursor) return;

      const { error } = await supabase
        .from('focus_nfe_settings')
        .update({
          proximo_numero_nfce: minNextNumber,
          updated_at: new Date().toISOString(),
        })
        .eq('id', focusSettings.id)
        .lt('proximo_numero_nfce', minNextNumber);

      if (error) {
        console.error('Erro ao sincronizar próximo número da NFC-e:', error);
        return;
      }

      nextNumberCursor = minNextNumber;
    };

    // Determinar destinatário
    // Se CPF/CNPJ vazio => "consumidor não identificado" (omite bloco destinatário)
    const cpf = cleanDoc(body.customer?.cpf);
    const cnpj = cleanDoc(body.customer?.cnpj);
    const hasIdentification = (cpf && cpf.length === 11) || (cnpj && cnpj.length === 14);

    // Validação SEFAZ: vendas acima de R$ 10.000 exigem CPF/CNPJ
    if (!hasIdentification && body.total_amount > 10000) {
      return new Response(
        JSON.stringify({
          error: 'Vendas acima de R$ 10.000 exigem identificação do consumidor (CPF ou CNPJ)',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Montar itens da NFC-e
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const round4 = (n: number) => Math.round(n * 10000) / 10000;
    const focusItems = body.items.map((item, idx) => {
      const rawNcm = (item.ncm || focusSettings.ncm_padrao || '').replace(/\D/g, '');
      const ncm = rawNcm.length === 8 ? rawNcm : '';
      if (!ncm) {
        throw new Error(
          `NCM ausente ou inválido no item "${item.name}". Cadastre o NCM (8 dígitos) no produto ou defina um NCM padrão nas Configurações Focus NFe.`
        );
      }
      // CRÍTICO: vProd da SEFAZ é validado como qCom(4 dec) × vUnCom(2 dec).
      // Calcular valor_bruto a partir dos valores JÁ arredondados, senão dá
      // rejeição "Valor do Produto difere... Valor Unitario × Quantidade".
      const qty = round4(item.quantity);
      const unit = round2(item.unit_price);
      const bruto = round2(qty * unit);
      return {
        numero_item: idx + 1,
        codigo_produto: item.product_id.substring(0, 30),
        descricao: item.name,
        codigo_ncm: ncm,
        cfop: item.cfop || focusSettings.cfop_padrao || '5102',
        unidade_comercial: item.unidade || focusSettings.unidade_padrao || 'UN',
        quantidade_comercial: qty.toFixed(4),
        valor_unitario_comercial: unit.toFixed(2),
        valor_unitario_tributavel: unit.toFixed(2),
        unidade_tributavel: item.unidade || focusSettings.unidade_padrao || 'UN',
        quantidade_tributavel: qty.toFixed(4),
        valor_bruto: bruto.toFixed(2),
        icms_origem: item.origem || focusSettings.origem_padrao || '0',
        icms_situacao_tributaria: item.csosn || focusSettings.csosn_padrao || '102',
        ...(item.cest ? { cest: item.cest } : {}),
      };
    });

    // Total recalculado a partir dos itens já arredondados (.toFixed(2))
    // para casar exatamente com o que a SEFAZ valida no XML. Usar
    // body.total_amount direto causa Rejeição "Ausência de troco" por
    // diferenças de centavos.
    const totalItens = round2(
      focusItems.reduce((sum, it) => sum + Number(it.valor_bruto), 0)
    );
    const totalPagamentoStr = totalItens.toFixed(2);

    const userPrefix = user.id.substring(0, 8);
    const buildFreshRef = () =>
      `nfce-${userPrefix}-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    let ref = buildFreshRef();

    const issuerUf = (company.uf || '').toUpperCase();
    const timezoneOffset = issuerUf === 'AC' ? '-05:00' : ['AM', 'MT', 'MS', 'RO', 'RR'].includes(issuerUf) ? '-04:00' : '-03:00';

    const buildDataEmissao = (futureOffsetMinutes: number) => {
      const now = new Date(Date.now() + futureOffsetMinutes * 60 * 1000);
      const timezoneOffsetMs = Number(timezoneOffset.slice(0, 3)) * 60 * 60 * 1000;
      const localIssuerTime = new Date(now.getTime() + timezoneOffsetMs);
      const pad = (n: number) => String(n).padStart(2, '0');

      return (
        `${localIssuerTime.getUTCFullYear()}-${pad(localIssuerTime.getUTCMonth() + 1)}-${pad(localIssuerTime.getUTCDate())}` +
        `T${pad(localIssuerTime.getUTCHours())}:${pad(localIssuerTime.getUTCMinutes())}:${pad(localIssuerTime.getUTCSeconds())}${timezoneOffset}`
      );
    };

    const buildPayload = (dataEmissao: string): Record<string, unknown> => {
      const payload: Record<string, unknown> = {
        natureza_operacao: 'Venda ao consumidor',
        data_emissao: dataEmissao,
        tipo_documento: 1,
        finalidade_emissao: 1,
        numero: getCurrentNfceNumber(),
        serie: nfceSeries,
        cnpj_emitente: cleanDoc(company.cnpj),
        nome_emitente: company.razao_social,
        nome_fantasia_emitente: company.nome_fantasia || company.razao_social,
        logradouro_emitente: company.logradouro,
        numero_emitente: company.numero,
        ...(company.complemento ? { complemento_emitente: company.complemento } : {}),
        bairro_emitente: company.bairro,
        municipio_emitente: company.municipio,
        uf_emitente: company.uf,
        cep_emitente: cleanDoc(company.cep),
        inscricao_estadual_emitente: company.inscricao_estadual,
        regime_tributario_emitente: company.regime_tributario === 'simples_nacional' ? 1 : 3,
        presenca_comprador: 1,
        modalidade_frete: 9,
        local_destino: 1,
        consumidor_final: 1,
        indicador_inscricao_estadual_destinatario: 9,
        // CSC: assinado automaticamente pela Focus NFe com base no CSC
        // cadastrado no painel da Focus para o CNPJ emitente.
        items: focusItems,
        formas_pagamento: [
          {
            forma_pagamento: getPaymentCode(body.payment_method),
            valor_pagamento: totalPagamentoStr,
          },
        ],
      };

      if (hasIdentification) {
        if (cpf) {
          payload.cpf_destinatario = cpf;
        } else if (cnpj) {
          payload.cnpj_destinatario = cnpj;
        }
        if (body.customer?.nome) {
          payload.nome_destinatario = body.customer.nome;
        }
      }

      return payload;
    };

    await reserveNfceNumber(configuredNextNumber);

    let futureOffsetMinutes = 0;
    let dataEmissao = buildDataEmissao(futureOffsetMinutes);
    let payload = buildPayload(dataEmissao);

    console.log('Emitindo NFC-e:', {
      ref,
      identified: hasIdentification,
      total: body.total_amount,
      issuerUf,
      timezoneOffset,
      futureOffsetMinutes,
      dataEmissao,
      nfceSeries,
      nfceNumber: currentNfceNumber,
    });

    // Registrar emissão pendente
    const { data: emission, error: emissionError } = await supabase
      .from('nfe_emissions')
        .insert({
        order_id: body.order_id || '00000000-0000-0000-0000-000000000000',
        status: 'pending',
        modelo: '65',
        ambiente: focusSettings.ambiente,
        tipo: 'saida',
        ref_focus: ref,
          nfe_number: getCurrentNfceNumber(),
        valor_total: body.total_amount,
        products_count: body.items.length,
      })
      .select()
      .single();

    if (emissionError) {
      console.error('Erro ao registrar emissão:', emissionError);
    }

    const auth = btoa(`${focusToken}:`);

    // Wrapper com timeout (25s) por chamada à Focus, evitando que a função fique pendurada.
    const focusFetch = async (url: string, init: RequestInit) => {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 25000);
      try {
        return await fetch(url, { ...init, signal: ac.signal });
      } finally {
        clearTimeout(t);
      }
    };

    const sendToFocus = async (currentRef: string, currentPayload: Record<string, unknown>) => {
      const url = `${focusBaseUrl}/v2/nfce?ref=${encodeURIComponent(currentRef)}`;
      const response = await focusFetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(currentPayload),
      });

      const responseText = await response.text();
      let result: any;
      try {
        result = JSON.parse(responseText);
      } catch {
        result = { mensagem: responseText || `HTTP ${response.status}` };
      }

      return { response, result, responseText };
    };

    const fetchExistingNfce = async (existingRef: string) => {
      const url = `${focusBaseUrl}/v2/nfce/${encodeURIComponent(existingRef)}`;
      const response = await focusFetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Basic ${auth}`,
        },
      });

      const responseText = await response.text();
      let result: any;
      try {
        result = JSON.parse(responseText);
      } catch {
        result = { mensagem: responseText || `HTTP ${response.status}` };
      }

      return { response, result, responseText };
    };

    let { response, result, responseText } = await sendToFocus(ref, payload);

    const normalize = (r: any) =>
      JSON.stringify(r).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

    let attempt = 1;
    let duplicityCount = 0;
    const maxAttempts = 10;

    while (((!response.ok) || String(result.status || '').toLowerCase() === 'erro_autorizacao') && attempt < maxAttempts) {
      const normalizedError = normalize(result);
      const isLateEmissionError = normalizedError.includes('data-hora de emissao atrasada');
      const isDuplicityError =
        normalizedError.includes('duplicidade') ||
        normalizedError.includes('rejeicao: 539') ||
        normalizedError.includes('rejeicao 539') ||
        normalizedError.includes('chave de acesso');

      if (!isLateEmissionError && !isDuplicityError) break;

      attempt += 1;
      ref = buildFreshRef();

      if (isDuplicityError) {
        duplicityCount += 1;
        // Salto agressivo já na 1ª duplicidade — evita ficar batendo número-a-número
        // contra a SEFAZ quando a sequência local ficou para trás.
        const jumpSize =
          duplicityCount >= 5 ? 100 :
          duplicityCount >= 3 ? 50 :
          duplicityCount >= 2 ? 20 :
          10;

        await reserveNfceNumber(currentNfceNumber + jumpSize);
      }

      futureOffsetMinutes = isLateEmissionError ? 3 : Math.max(futureOffsetMinutes, 1);
      dataEmissao = buildDataEmissao(futureOffsetMinutes);
      payload = buildPayload(dataEmissao);

      console.log('Retry NFC-e:', {
        attempt,
        ref,
        reason: isDuplicityError ? 'duplicidade-539' : 'data-hora atrasada',
        duplicityCount,
        futureOffsetMinutes,
        dataEmissao,
        nfceSeries,
        nfceNumber: currentNfceNumber,
      });

      if (emission) {
        await supabase
          .from('nfe_emissions')
          .update({
            ref_focus: ref,
            nfe_number: getCurrentNfceNumber(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', emission.id);
      }

      ({ response, result, responseText } = await sendToFocus(ref, payload));
    }

    const finalStatus = String(result.status || '').toLowerCase();
    const isAuthorizationErrorStatus =
      finalStatus === 'erro_autorizacao' || finalStatus === 'denegado' || finalStatus === 'rejeitado';

    if (!response.ok || isAuthorizationErrorStatus) {
      if (!response.ok) {
        console.error('Focus NFe error:', response.status, responseText);
      } else {
        console.error('Focus NFe authorization error:', finalStatus, responseText);
      }

      // 401 = token inválido para o ambiente configurado
      if (!response.ok && response.status === 401) {
        const envLabel = isProducao ? 'PRODUÇÃO' : 'HOMOLOGAÇÃO';
        const errMsg = `Token Focus NFe de ${envLabel} inválido ou não autorizado. Verifique o token cadastrado em Secrets ou troque o ambiente nas Configurações.`;
        if (emission) {
          await supabase.from('nfe_emissions').update({ status: 'error', error_message: errMsg }).eq('id', emission.id);
        }
        return new Response(
          JSON.stringify({ error: errMsg }),
          { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const finalNormalizedError = normalize(result);
      const isDuplicityError =
        finalNormalizedError.includes('duplicidade') ||
        finalNormalizedError.includes('rejeicao: 539') ||
        finalNormalizedError.includes('rejeicao 539') ||
        finalNormalizedError.includes('chave de acesso');

      if (isDuplicityError) {
        await ensureNextNfceNumberAtLeast(currentNfceNumber + 1);
      }

      if (isDuplicityError && body.order_id) {
        const { data: previousEmissions } = await supabase
          .from('nfe_emissions')
          .select('id, ref_focus')
          .eq('order_id', body.order_id)
          .not('ref_focus', 'is', null)
          .order('created_at', { ascending: false });

        for (const previousEmission of previousEmissions || []) {
          if (!previousEmission.ref_focus || previousEmission.ref_focus === ref) continue;

          const existing = await fetchExistingNfce(previousEmission.ref_focus);
          const existingStatus = String(existing.result?.status || '').toLowerCase();

          if (existing.response.ok && existingStatus === 'autorizado') {
            const recoveredData = {
              status: 'success',
              ref_focus: previousEmission.ref_focus,
              nfe_number: existing.result.numero || null,
              nfe_key: existing.result.chave_nfe || existing.result.chave_nfce || null,
              nfe_xml_url: existing.result.caminho_xml_nota_fiscal
                ? `${focusBaseUrl}${existing.result.caminho_xml_nota_fiscal}`
                : null,
              danfe_url: existing.result.caminho_danfe
                ? `${focusBaseUrl}${existing.result.caminho_danfe}`
                : null,
              protocolo: existing.result.protocolo || null,
              emitted_at: existing.result.data_emissao || new Date().toISOString(),
              error_message: null,
              updated_at: new Date().toISOString(),
            };

            if (emission) {
              await supabase.from('nfe_emissions').update(recoveredData).eq('id', emission.id);
            }

            await supabase.from('nfe_emissions').update(recoveredData).eq('id', previousEmission.id);

            const recoveredNumber = Number(existing.result.numero || 0);
            if (Number.isFinite(recoveredNumber) && recoveredNumber > 0) {
              await ensureNextNfceNumberAtLeast(recoveredNumber + 1);
            }

            return new Response(
              JSON.stringify({
                success: true,
                recovered_existing_nfce: true,
                ref: previousEmission.ref_focus,
                status: existing.result.status,
                consumidor_identificado: hasIdentification,
                nfce: existing.result,
              }),
              { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            );
          }
        }
      }

      const errorMessage =
        result.mensagem_sefaz || result.mensagem || result.erros?.[0]?.mensagem || JSON.stringify(result);

      const enrichedErrorMessage = isDuplicityError
        ? `${errorMessage}. Último número tentado: ${getCurrentNfceNumber()}. A sequência continuará automaticamente a partir do próximo número livre.`
        : errorMessage;

      if (emission) {
        await supabase
          .from('nfe_emissions')
          .update({
            status: 'error',
            error_message: enrichedErrorMessage,
          })
          .eq('id', emission.id);
      }
      return new Response(
        JSON.stringify({ error: enrichedErrorMessage || 'Erro ao emitir NFC-e', details: result }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Confirma na emissora o número/chave definitivos: a resposta do envio pode
    // trazer dados de uma tentativa anterior (caso da NFC-e 12208 gravada como 10047).
    if (String(result.status || '').toLowerCase() === 'autorizado') {
      try {
        const confirmed = await fetchExistingNfce(ref);
        if (confirmed.response.ok && String(confirmed.result?.status || '').toLowerCase() === 'autorizado' && confirmed.result?.numero) {
          result = { ...result, ...confirmed.result };
        }
      } catch (e) {
        console.error('Falha ao confirmar NFC-e na emissora:', e);
      }
    }

    const emittedNumber = Number(result.numero || getCurrentNfceNumber());
    if (Number.isFinite(emittedNumber) && emittedNumber > 0) {
      await ensureNextNfceNumberAtLeast(emittedNumber + 1);
    }

    // Atualizar emissão com resultado
    if (emission) {
      await supabase
        .from('nfe_emissions')
        .update({
          status: result.status === 'autorizado' ? 'success' : 'pending',
          nfe_number: result.numero || getCurrentNfceNumber() || null,
          nfe_key: result.chave_nfe || result.chave_nfce || null,
          nfe_xml_url: result.caminho_xml_nota_fiscal
            ? `${focusBaseUrl}${result.caminho_xml_nota_fiscal}`
            : null,
          danfe_url: result.caminho_danfe
            ? `${focusBaseUrl}${result.caminho_danfe}`
            : null,
          protocolo: result.protocolo || null,
          emitted_at: result.status === 'autorizado' ? new Date().toISOString() : null,
          error_message: null,
        })
        .eq('id', emission.id);
    }

    return new Response(
      JSON.stringify({
        success: true,
        ref,
        status: result.status,
        consumidor_identificado: hasIdentification,
        nfce: result,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Erro ao emitir NFC-e:', error);
    return new Response(
      JSON.stringify({ error: (error as Error).message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
