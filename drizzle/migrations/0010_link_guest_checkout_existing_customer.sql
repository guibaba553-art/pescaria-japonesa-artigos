CREATE INDEX IF NOT EXISTS customers_normalized_cpf_idx ON public.customers ((regexp_replace(cpf, '[^0-9]', '', 'g')));

CREATE OR REPLACE FUNCTION public.create_guest_order(p_customer jsonb, p_order jsonb, p_items jsonb, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_customer_id uuid;
  v_order_id uuid;
  v_item jsonb;
  v_normalized_items jsonb := '[]'::jsonb;
  v_total numeric := 0;
  v_shipping numeric := 0;
  v_qty numeric;
  v_price numeric;
  v_product public.products%ROWTYPE;
  v_variation public.product_variations%ROWTYPE;
  v_product_base numeric;
  v_product_promo boolean;
  v_variation_promo boolean;
  v_delivery text;
  v_name text;
  v_cpf text;
  v_phone text;
BEGIN
  v_name := trim(COALESCE(p_customer->>'name', ''));
  v_cpf := regexp_replace(COALESCE(p_customer->>'cpf', ''), '[^0-9]', '', 'g');
  v_phone := regexp_replace(COALESCE(p_customer->>'phone', ''), '\\D', '', 'g');
  v_delivery := COALESCE(p_order->>'delivery_type', 'pickup');

  IF char_length(v_name) < 3 OR char_length(v_cpf) <> 11 OR char_length(v_phone) < 10 THEN
    RAISE EXCEPTION 'Dados do cliente incompletos';
  END IF;
  IF p_token_hash IS NULL OR char_length(p_token_hash) < 32 THEN
    RAISE EXCEPTION 'Código de acesso ausente';
  END IF;
  IF v_delivery NOT IN ('pickup', 'delivery') THEN
    RAISE EXCEPTION 'Forma de entrega inválida';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Pedido sem produtos';
  END IF;

  IF v_delivery = 'delivery' THEN
    v_shipping := 15;
    IF NULLIF(trim(COALESCE(p_order->>'shipping_cep', '')), '') IS NULL
       OR NULLIF(trim(COALESCE(p_order->>'shipping_street', '')), '') IS NULL
       OR NULLIF(trim(COALESCE(p_order->>'shipping_number', '')), '') IS NULL
       OR NULLIF(trim(COALESCE(p_order->>'shipping_neighborhood', '')), '') IS NULL
       OR NULLIF(trim(COALESCE(p_order->>'shipping_city', '')), '') IS NULL
       OR NULLIF(trim(COALESCE(p_order->>'shipping_uf', '')), '') IS NULL THEN
      RAISE EXCEPTION 'Endereço de entrega incompleto';
    END IF;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := (v_item->>'quantity')::numeric;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Quantidade inválida';
    END IF;

    v_variation := NULL;
    v_product := NULL;
    IF NULLIF(v_item->>'variation_id', '') IS NOT NULL THEN
      SELECT * INTO v_variation
      FROM public.product_variations
      WHERE id = (v_item->>'variation_id')::uuid
      FOR UPDATE;
      IF v_variation.id IS NULL THEN
        RAISE EXCEPTION 'Variação não encontrada';
      END IF;
      SELECT * INTO v_product
      FROM public.products
      WHERE id = v_variation.product_id
      FOR UPDATE;
    ELSE
      SELECT * INTO v_product
      FROM public.products
      WHERE id = (v_item->>'product_id')::uuid
      FOR UPDATE;
    END IF;

    IF v_product.id IS NULL THEN
      RAISE EXCEPTION 'Produto não encontrado';
    END IF;

    v_product_base := CASE
      WHEN COALESCE(v_product.min_sale_price, 0) > 0 THEN v_product.min_sale_price
      ELSE v_product.price
    END;
    v_product_promo := v_product.on_sale IS TRUE
      AND v_product.sale_price IS NOT NULL
      AND v_product.sale_price < v_product_base
      AND COALESCE(v_product.sale_channel, 'site') <> 'pdv'
      AND v_product.sale_ends_at IS NOT NULL
      AND v_product.sale_ends_at > now()
      AND (v_product.sale_starts_at IS NULL OR v_product.sale_starts_at <= now())
      AND (v_product.sale_limit_qty IS NULL OR COALESCE(v_product.sale_sold_qty, 0) < v_product.sale_limit_qty);

    IF v_variation.id IS NOT NULL THEN
      v_variation_promo := v_variation.on_sale IS TRUE
        AND v_variation.sale_price IS NOT NULL
        AND v_variation.sale_price < CASE
          WHEN COALESCE(v_variation.min_sale_price, 0) > 0 THEN v_variation.min_sale_price
          ELSE v_variation.price
        END
        AND COALESCE(v_variation.sale_channel, 'site') <> 'pdv'
        AND v_variation.sale_ends_at IS NOT NULL
        AND v_variation.sale_ends_at > now()
        AND (v_variation.sale_starts_at IS NULL OR v_variation.sale_starts_at <= now())
        AND (v_variation.sale_limit_qty IS NULL OR COALESCE(v_variation.sale_sold_qty, 0) < v_variation.sale_limit_qty);

      IF v_variation_promo THEN
        v_price := v_variation.sale_price;
      ELSIF COALESCE(v_variation.min_sale_price, 0) > 0 THEN
        v_price := v_variation.min_sale_price;
      ELSIF COALESCE(v_product.min_sale_price, 0) > 0 THEN
        v_price := v_product.min_sale_price;
      ELSIF v_product_promo AND v_product_base > 0 THEN
        v_price := v_variation.price * (1 - v_product.sale_price / v_product_base);
      ELSE
        v_price := v_variation.price;
      END IF;
    ELSIF v_product_promo THEN
      v_price := v_product.sale_price;
    ELSIF COALESCE(v_product.min_sale_price, 0) > 0 THEN
      v_price := v_product.min_sale_price;
    ELSE
      v_price := v_product.price;
    END IF;

    IF v_price IS NULL OR v_price <= 0 THEN
      RAISE EXCEPTION 'Produto sem preço disponível';
    END IF;

    v_price := round(v_price, 2);
    v_total := v_total + (v_price * v_qty);
    v_normalized_items := v_normalized_items || jsonb_build_object(
      'product_id', v_product.id,
      'variation_id', v_variation.id,
      'quantity', v_qty,
      'price_at_purchase', v_price
    );
  END LOOP;

  -- Link the purchase, never authenticate by CPF or overwrite the existing customer.
  -- Serialize quick purchases of the same normalized CPF to avoid duplicate inserts.
  PERFORM pg_advisory_xact_lock(hashtextextended('guest-customer:' || v_cpf, 0));
  SELECT c.id INTO v_customer_id
  FROM public.customers c
  WHERE regexp_replace(c.cpf, '[^0-9]', '', 'g') = v_cpf
  ORDER BY c.created_at, c.id
  LIMIT 1;

  IF v_delivery = 'delivery' AND v_customer_id IS NULL THEN
    INSERT INTO public.customers (
      full_name, cpf, phone, cep, street, number, complemento,
      neighborhood, municipio, uf, created_by
    ) VALUES (
      v_name, v_cpf, v_phone,
      regexp_replace(p_order->>'shipping_cep', '\\D', '', 'g'),
      p_order->>'shipping_street', p_order->>'shipping_number',
      NULLIF(p_order->>'shipping_complement', ''),
      p_order->>'shipping_neighborhood', p_order->>'shipping_city',
      upper(p_order->>'shipping_uf'), NULL
    ) ON CONFLICT (cpf) DO NOTHING RETURNING id INTO v_customer_id;
    IF v_customer_id IS NULL THEN
      SELECT c.id INTO v_customer_id FROM public.customers c
      WHERE regexp_replace(c.cpf, '[^0-9]', '', 'g') = v_cpf
      ORDER BY c.created_at, c.id LIMIT 1;
    END IF;
  END IF;

  INSERT INTO public.orders (
    user_id, total_amount, shipping_cost, status, delivery_type,
    shipping_address, shipping_cep, shipping_recipient_name, shipping_recipient_phone,
    shipping_street, shipping_number, shipping_complement, shipping_neighborhood,
    shipping_city, shipping_uf, shipping_service_id, payment_method, payment_gateway,
    installments, source, customer_id, guest_name, guest_cpf, guest_phone,
    guest_access_token_hash
  ) VALUES (
    NULL, round(v_total + v_shipping, 2), v_shipping,
    'aguardando_pagamento', v_delivery,
    COALESCE(p_order->>'shipping_address', 'Retirada na loja'),
    COALESCE(p_order->>'shipping_cep', ''), v_name, v_phone,
    p_order->>'shipping_street', p_order->>'shipping_number',
    NULLIF(p_order->>'shipping_complement', ''), p_order->>'shipping_neighborhood',
    p_order->>'shipping_city', upper(COALESCE(p_order->>'shipping_uf', '')),
    NULL, p_order->>'payment_method', p_order->>'payment_gateway', 1,
    'site', v_customer_id, v_name, v_cpf, v_phone, p_token_hash
  ) RETURNING id INTO v_order_id;

  INSERT INTO public.order_items (order_id, product_id, variation_id, quantity, price_at_purchase)
  SELECT v_order_id,
    (it->>'product_id')::uuid,
    NULLIF(it->>'variation_id', '')::uuid,
    (it->>'quantity')::numeric,
    (it->>'price_at_purchase')::numeric
  FROM jsonb_array_elements(v_normalized_items) AS it;

  PERFORM public.reserve_stock_for_order(v_order_id, v_normalized_items, 30);
  PERFORM public.consume_promo_limits(v_normalized_items);

  RETURN jsonb_build_object('order_id', v_order_id, 'total_amount', round(v_total + v_shipping, 2));
END;
$function$;

-- Regression tests run transactionally with the migration. Fixtures are rolled back.
DO $tests$
DECLARE
  customer_id uuid;
  product_id uuid;
  result jsonb;
  saved public.orders%ROWTYPE;
  original jsonb;
  customer_input jsonb;
  order_input jsonb;
  items jsonb;
  mode text;
BEGIN
  BEGIN
    INSERT INTO public.products(name,description,price,category,stock)
    VALUES ('Teste transacional compra rápida','Teste sem cobrança',10,'Teste',100)
    RETURNING id INTO product_id;
    INSERT INTO public.customers(full_name,cpf,phone,street,cep,number,neighborhood)
    VALUES ('Cadastro preservado','98765432101','66911111111','Endereço anterior','78880000','1','Centro')
    RETURNING id INTO customer_id;
    SELECT to_jsonb(c) INTO original FROM public.customers c WHERE id=customer_id;
    customer_input := '{"name":"Nome desta compra","cpf":"98765432101","phone":"66922222222"}';
    items := jsonb_build_array(jsonb_build_object('product_id',product_id,'quantity',1));
    FOR mode IN SELECT unnest(ARRAY['delivery','delivery','pickup']) LOOP
      order_input := jsonb_build_object('delivery_type',mode,'shipping_cep','78880000',
        'shipping_street','Rua desta compra','shipping_number','12','shipping_neighborhood','Centro',
        'shipping_city','Vera','shipping_uf','MT','payment_method','pix','payment_gateway','mercadopago');
      result := public.create_guest_order(customer_input,order_input,items,repeat(md5(gen_random_uuid()::text),2));
      SELECT * INTO saved FROM public.orders WHERE id=(result->>'order_id')::uuid;
      IF saved.customer_id IS DISTINCT FROM customer_id THEN RAISE EXCEPTION 'CPF existente deve vincular ao mesmo cliente: %',mode; END IF;
      IF saved.user_id IS NOT NULL OR saved.guest_name <> 'Nome desta compra'
        OR saved.guest_phone <> '66922222222' OR saved.shipping_street <> 'Rua desta compra' THEN
        RAISE EXCEPTION 'Dados da compra separados e visitante sem acesso à conta';
      END IF;
      IF (SELECT to_jsonb(c) FROM public.customers c WHERE id=customer_id) IS DISTINCT FROM original THEN
        RAISE EXCEPTION 'Cadastro existente foi alterado';
      END IF;
      IF (SELECT count(*) FROM public.customers WHERE cpf='98765432101') <> 1 THEN
        RAISE EXCEPTION 'Cadastro duplicado';
      END IF;
      IF result - 'order_id' - 'total_amount' <> '{}'::jsonb THEN RAISE EXCEPTION 'Resposta expõe dados do cadastro'; END IF;
    END LOOP;
    UPDATE public.customers SET cpf='987.654.321-01' WHERE id=customer_id;
    result := public.create_guest_order(customer_input,order_input,items,repeat(md5(gen_random_uuid()::text),2));
    IF (SELECT o.customer_id FROM public.orders o WHERE o.id=(result->>'order_id')::uuid) IS DISTINCT FROM customer_id THEN
      RAISE EXCEPTION 'CPF com pontuação deve vincular ao mesmo cliente';
    END IF;
    -- A new CPF creates one delivery customer and reuses it on the next order.
    customer_input := jsonb_set(customer_input,'{cpf}','"98765432102"');
    order_input := jsonb_set(order_input,'{delivery_type}','"delivery"');
    result := public.create_guest_order(customer_input,order_input,items,repeat(md5(gen_random_uuid()::text),2));
    SELECT o.customer_id INTO customer_id FROM public.orders o WHERE id=(result->>'order_id')::uuid;
    IF customer_id IS NULL THEN RAISE EXCEPTION 'Novo cliente de entrega não criado'; END IF;
    result := public.create_guest_order(customer_input,order_input,items,repeat(md5(gen_random_uuid()::text),2));
    IF (SELECT o.customer_id FROM public.orders o WHERE id=(result->>'order_id')::uuid) IS DISTINCT FROM customer_id THEN
      RAISE EXCEPTION 'Entrega repetida deve reutilizar o cliente';
    END IF;
    RAISE SQLSTATE 'PZ001' USING MESSAGE='Fixtures rolled back; all guest linking assertions passed';
  EXCEPTION WHEN SQLSTATE 'PZ001' THEN
    RAISE NOTICE 'Guest customer linking: all assertions passed; fixtures rolled back';
  END;
END
$tests$;
