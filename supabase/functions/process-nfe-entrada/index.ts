import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.76.1";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Get authenticated user for rate limiting
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Authorization required' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: userError } = await supabaseClient.auth.getUser();
    if (userError || !user) {
      return new Response(
        JSON.stringify({ error: 'Invalid authentication' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Security: Rate limiting check (5 bulk imports per hour)
    const serviceClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // Security: only admins/employees may import NF-e (alters prices, stock, NCM)
    const { data: roleRows } = await serviceClient
      .from('user_roles')
      .select('role')
      .eq('user_id', user.id)
      .in('role', ['admin', 'employee']);

    if (!roleRows || roleRows.length === 0) {
      return new Response(
        JSON.stringify({ error: 'Acesso negado: apenas admins e funcionários podem importar NF-e' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: rateLimitCheck, error: rateLimitError } = await serviceClient.rpc(
      'check_fiscal_rate_limit',
      {
        p_user_id: user.id,
        p_function_name: 'process-nfe-entrada',
        p_max_requests: 5,
        p_window_hours: 1
      }
    );

    if (rateLimitError) {
      console.error('Rate limit check error:', rateLimitError);
    }

    if (!rateLimitCheck) {
      return new Response(
        JSON.stringify({ 
          error: 'Limite de importações excedido. Máximo de 5 importações em lote por hora. Tente novamente mais tarde.' 
        }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { nfeData } = await req.json();
    
    if (!nfeData) {
      throw new Error('NFe data is required');
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    console.log('Processing NFe entrada with', nfeData.produtos.length, 'products');

    // Calcular frete proporcional por produto baseado no valor
    const valorTotalProdutos = nfeData.produtos.reduce((sum: number, p: any) => sum + p.valor_total, 0);
    const freteTotal = nfeData.valor_frete || 0;

    // Peso total declarado no transporte (kg) — usado como fallback rateado
    const pesoBrutoTotalKg = Number(nfeData.peso_bruto_total_kg) || Number(nfeData.peso_liquido_total_kg) || 0;
    const quantidadeTotalItens = nfeData.produtos.reduce((sum: number, p: any) => sum + (Number(p.quantidade) || 0), 0);
    // Rateio simples: peso total / quantidade total (em gramas, por unidade)
    const pesoMedioPorUnidadeG = quantidadeTotalItens > 0 && pesoBrutoTotalKg > 0
      ? Math.round((pesoBrutoTotalKg * 1000) / quantidadeTotalItens)
      : 0;

    const produtosProcessados = [];

    for (const produto of nfeData.produtos) {
      // Margens individuais (PDV e Site) - com fallback para margem_lucro legado ou 30%
      const margemLegada = produto.margem_lucro ?? 30;
      const margemLucroPdv = produto.margem_lucro_pdv ?? margemLegada;
      const margemLucroSite = produto.margem_lucro_site ?? margemLegada;
      // Mantém variável "margemLucro" para compat com cálculo de custo médio
      const margemLucro = margemLucroPdv;
      
      // Calcular frete proporcional deste produto
      const freteProporcional = (produto.valor_total / valorTotalProdutos) * freteTotal;
      
      // Calcular impostos totais do produto
      const impostosTotal = (produto.icms || 0) + (produto.ipi || 0) + (produto.pis || 0) + (produto.cofins || 0);
      
      // Custo unitário da nova entrada = valor do produto + impostos + frete proporcional
      const custoNovaEntrada = produto.valor_unitario + (impostosTotal / produto.quantidade) + (freteProporcional / produto.quantidade);

      console.log(`Produto: ${produto.nome}`);
      console.log(`  Valor unitário: R$ ${produto.valor_unitario.toFixed(2)}`);
      console.log(`  Impostos/unid: R$ ${(impostosTotal / produto.quantidade).toFixed(2)}`);
      console.log(`  Frete/unid: R$ ${(freteProporcional / produto.quantidade).toFixed(2)}`);
      console.log(`  Custo nova entrada/unid: R$ ${custoNovaEntrada.toFixed(2)}`);
      console.log(`  Margem PDV: ${margemLucroPdv}% | Margem Site: ${margemLucroSite}%`);

      // Verificar se produto já existe — primeiro respeita vínculo manual,
      // depois tenta automaticamente por EAN, SKU e nome.
      let produtoExistente = null;

      // Prioridade 0: vínculo manual feito pelo admin na tela de revisão
      if (produto.vincular_produto_id) {
        const { data } = await supabase
          .from('products')
          .select('*').is('deleted_at', null)
          .eq('id', produto.vincular_produto_id)
          .maybeSingle();
        produtoExistente = data;
        console.log(`  Vínculo manual: ${produto.vincular_produto_id}`, produtoExistente ? '✓ encontrado' : '✗ não encontrado');
      }

      // Prioridade 1: Buscar por EAN (código de barras)
      if (!produtoExistente && produto.ean && produto.ean !== 'SEM GTIN') {
        const { data } = await supabase
          .from('products')
          .select('*').is('deleted_at', null)
          .eq('sku', produto.ean)
          .maybeSingle();
        produtoExistente = data;
        console.log(`  Buscando por EAN: ${produto.ean}`, produtoExistente ? '✓ encontrado' : '✗ não encontrado');
      }

      // Prioridade 2: Buscar por SKU
      if (!produtoExistente && produto.sku) {
        const { data } = await supabase
          .from('products')
          .select('*').is('deleted_at', null)
          .eq('sku', produto.sku)
          .maybeSingle();
        produtoExistente = data;
        console.log(`  Buscando por SKU: ${produto.sku}`, produtoExistente ? '✓ encontrado' : '✗ não encontrado');
      }

      // Prioridade 3: Buscar por nome
      if (!produtoExistente) {
        const { data } = await supabase
          .from('products')
          .select('*').is('deleted_at', null)
          .ilike('name', produto.nome)
          .maybeSingle();
        produtoExistente = data;
        console.log(`  Buscando por nome: ${produto.nome}`, produtoExistente ? '✓ encontrado' : '✗ não encontrado');
      }

      if (produtoExistente) {
        // Calcular custo médio ponderado
        const estoqueAtual = produtoExistente.stock;
        const precoAtual = produtoExistente.price;
        
        // Reverter o preço atual para custo (assumindo que foi aplicada a mesma margem)
        // Se não conseguirmos calcular, usar o preço atual como custo
        const custoAtual = precoAtual / (1 + margemLucro / 100);
        
        // Custo médio ponderado = (custo_atual * estoque_atual + custo_nova_entrada * qtd_nova) / (estoque_atual + qtd_nova)
        const custoMedioPonderado = estoqueAtual > 0 
          ? ((custoAtual * estoqueAtual) + (custoNovaEntrada * produto.quantidade)) / (estoqueAtual + produto.quantidade)
          : custoNovaEntrada;
        
        // Preço de venda PDV e Site, cada um com sua margem sobre o custo médio
        const precoVenda = custoMedioPonderado * (1 + margemLucroPdv / 100);
        const precoSite = custoMedioPonderado * (1 + margemLucroSite / 100);
        
        const novoEstoque = estoqueAtual + produto.quantidade;
        
        console.log(`  Estoque atual: ${estoqueAtual} (custo: R$ ${custoAtual.toFixed(2)})`);
        console.log(`  Custo médio ponderado: R$ ${custoMedioPonderado.toFixed(2)}`);
        console.log(`  Preço venda PDV: R$ ${precoVenda.toFixed(2)} | Site: R$ ${precoSite.toFixed(2)}`);
        
        const updateData: any = {
          stock: novoEstoque,
          price: precoVenda,
          min_sale_price: precoSite,
          updated_at: new Date().toISOString()
        };
        
        // Se o produto não tem SKU ou o SKU atual não é um EAN válido, atualizar com o EAN da nota
        if (produto.ean && produto.ean !== 'SEM GTIN' && !produtoExistente.sku) {
          updateData.sku = produto.ean;
          console.log(`  Atualizando EAN do produto: ${produto.ean}`);
        }

        // REGRA: NCM da nota prevalece sobre o cadastrado
        if (produto.ncm && produto.ncm !== produtoExistente.ncm) {
          updateData.ncm = produto.ncm;
          console.log(`  NCM atualizado: ${produtoExistente.ncm || 'vazio'} → ${produto.ncm} (prevalece o da NF)`);
        }
        
        const { error: updateError } = await supabase
          .from('products')
          .update(updateData)
          .eq('id', produtoExistente.id);

        if (updateError) throw updateError;

        // Adiciona quantidade entrada à fila de etiquetagem
        try {
          await supabase.rpc('add_label_pending', {
            p_product_id: produtoExistente.id,
            p_variation_id: null,
            p_qty: produto.quantidade,
          });
          console.log(`  ✓ +${produto.quantidade} etiquetas pendentes`);
        } catch (e) {
          console.warn('  ⚠ Falha ao registrar etiqueta pendente:', e);
        }

        console.log(`  ✓ Produto atualizado (estoque: ${novoEstoque})`);
        produtosProcessados.push({
          ...produtoExistente,
          stock: novoEstoque,
          price: precoVenda,
          ncm: updateData.ncm || produtoExistente.ncm,
          acao: 'atualizado'
        });
      } else {
        // Criar novo produto como RASCUNHO (não aparece na loja)
        // - include_in_nfe: false → oculto até admin revisar
        // - category: "Pendente Revisão" → fácil de filtrar no admin
        const precoVenda = custoNovaEntrada * (1 + margemLucroPdv / 100);
        const precoSite = custoNovaEntrada * (1 + margemLucroSite / 100);
        console.log(`  Criando produto como RASCUNHO (Pendente Revisão)`);
        console.log(`  Preço venda sugerido — PDV: R$ ${precoVenda.toFixed(2)} | Site: R$ ${precoSite.toFixed(2)}`);
        
        const skuValue = produto.ean && produto.ean !== 'SEM GTIN' ? produto.ean : produto.sku;
        
        // Peso unitário: prioriza o que veio do produto (g), senão usa rateio do peso bruto da NF
        const pesoUnitarioG = (Number(produto.peso_unitario_kg) || 0) > 0
          ? Math.round(Number(produto.peso_unitario_kg) * 1000)
          : pesoMedioPorUnidadeG;

        const { data: novoProduto, error: insertError } = await supabase
          .from('products')
          .insert({
            name: produto.nome,
            description: `[RASCUNHO - revisar] ${produto.nome}\nNCM: ${produto.ncm || 'N/A'}${produto.ean && produto.ean !== 'SEM GTIN' ? `\nEAN: ${produto.ean}` : ''}\nFornecedor: ${nfeData.fornecedor?.nome || 'N/A'}`,
            short_description: produto.nome,
            price: precoVenda,
            min_sale_price: precoSite,
            category: 'Pendente Revisão',
            stock: produto.quantidade,
            sku: skuValue || undefined,
            ncm: produto.ncm || null,
            featured: false,
            on_sale: false,
            include_in_nfe: false,
            // Peso e dimensões para cálculo de frete (preenche se vier na NF, admin pode revisar)
            weight_grams: pesoUnitarioG > 0 ? pesoUnitarioG : null,
            length_cm: Number(produto.comprimento_cm) > 0 ? Number(produto.comprimento_cm) : null,
            width_cm: Number(produto.largura_cm) > 0 ? Number(produto.largura_cm) : null,
            height_cm: Number(produto.altura_cm) > 0 ? Number(produto.altura_cm) : null,
          })
          .select()
          .single();

        if (insertError) throw insertError;

        // Adiciona o estoque inicial do rascunho à fila de etiquetagem
        try {
          await supabase.rpc('add_label_pending', {
            p_product_id: novoProduto.id,
            p_variation_id: null,
            p_qty: produto.quantidade,
          });
          console.log(`  ✓ +${produto.quantidade} etiquetas pendentes (rascunho)`);
        } catch (e) {
          console.warn('  ⚠ Falha ao registrar etiqueta pendente:', e);
        }

        console.log(`  ✓ Produto criado como rascunho`);
        produtosProcessados.push({
          ...novoProduto,
          acao: 'criado_rascunho'
        });
      }
    }

    // Registrar a NFe de entrada
    const { data: nfeEmission, error: nfeError } = await supabase
      .from('nfe_emissions')
      .insert({
        order_id: null,
        tipo: 'entrada',
        fornecedor_nome: nfeData.fornecedor.nome,
        fornecedor_cnpj: nfeData.fornecedor.cnpj,
        nfe_number: nfeData.numero,
        nfe_key: nfeData.chave_acesso || null,
        status: 'success',
        emitted_at: nfeData.data_emissao,
        products_count: nfeData.produtos.length
      })
      .select()
      .single();

    if (nfeError) throw nfeError;

    console.log('NFe entrada registrada com sucesso');

    return new Response(
      JSON.stringify({
        success: true,
        produtos: produtosProcessados,
        nfe_emission: nfeEmission,
        message: `${produtosProcessados.length} produto(s) processado(s) com sucesso`
      }),
      { 
        headers: { 
          ...corsHeaders, 
          'Content-Type': 'application/json' 
        } 
      }
    );

  } catch (error) {
    console.error('Error processing NFe entrada:', error);
    return new Response(
      JSON.stringify({ 
        error: error instanceof Error ? error.message : 'Erro desconhecido ao processar NFe de entrada' 
      }),
      { 
        status: 500, 
        headers: { 
          ...corsHeaders, 
          'Content-Type': 'application/json' 
        } 
      }
    );
  }
});