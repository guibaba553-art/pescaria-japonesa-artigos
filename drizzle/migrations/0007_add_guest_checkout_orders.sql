ALTER TABLE public.orders ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS guest_name text,
  ADD COLUMN IF NOT EXISTS guest_cpf text,
  ADD COLUMN IF NOT EXISTS guest_phone text,
  ADD COLUMN IF NOT EXISTS guest_access_token_hash text,
  ADD COLUMN IF NOT EXISTS guest_asaas_customer_id text;

CREATE UNIQUE INDEX IF NOT EXISTS orders_guest_access_token_hash_key
  ON public.orders (guest_access_token_hash)
  WHERE guest_access_token_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION public.create_guest_order(
  p_customer jsonb,
  p_order jsonb,
  p_items jsonb,
  p_token_hash text
)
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
  v_cpf := regexp_replace(COALESCE(p_customer->>'cpf', ''), '\\D', '', 'g');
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

  IF v_delivery = 'delivery' THEN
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
    ) RETURNING id INTO v_customer_id;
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

REVOKE ALL ON FUNCTION public.create_guest_order(jsonb, jsonb, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_guest_order(jsonb, jsonb, jsonb, text) TO service_role;