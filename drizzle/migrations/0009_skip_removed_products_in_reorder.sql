DO $$ DECLARE definition text; needle text := E'  BEGIN\n    IF v_is_supplier_change'; BEGIN
 SELECT pg_get_functiondef('public.check_and_reorder()'::regprocedure) INTO definition;
 IF position(needle in definition) = 0 THEN RAISE EXCEPTION 'Unexpected check_and_reorder definition'; END IF;
 EXECUTE replace(definition, needle, E'  IF EXISTS (SELECT 1 FROM public.products WHERE id = v_product_id AND deleted_at IS NOT NULL) THEN RETURN NEW; END IF;\n  BEGIN\n    IF v_is_supplier_change');
END $$;
CREATE OR REPLACE FUNCTION public.reject_removed_product_in_new_sale() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE removed_at timestamptz;
BEGIN
 SELECT p.deleted_at INTO removed_at FROM public.products p WHERE p.id = NEW.product_id FOR SHARE;
 IF removed_at IS NOT NULL THEN
   RAISE EXCEPTION 'Produto excluído do catálogo. Remova-o do carrinho para continuar.';
 END IF;
 RETURN NEW;
END $$;