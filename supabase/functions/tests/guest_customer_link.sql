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
