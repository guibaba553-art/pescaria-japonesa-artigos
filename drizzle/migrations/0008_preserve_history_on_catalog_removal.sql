ALTER TABLE public.products ADD COLUMN deleted_at timestamptz;
COMMENT ON COLUMN public.products.deleted_at IS 'Removed from active catalog, preserving sales, fiscal, stock and media history.';
CREATE INDEX products_active_name_id_idx ON public.products (name, id) WHERE deleted_at IS NULL;
DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_functiondef('public.search_products(text,text)'::regprocedure) INTO definition;
 IF position('WHERE p.pdv_only = false' in definition) = 0 THEN RAISE EXCEPTION 'Unexpected search_products definition'; END IF;
 EXECUTE replace(definition, 'WHERE p.pdv_only = false', 'WHERE p.deleted_at IS NULL AND p.pdv_only = false');
END $$;
CREATE FUNCTION public.reject_removed_product_in_new_sale() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.products p WHERE p.id = NEW.product_id AND p.deleted_at IS NOT NULL) THEN
   RAISE EXCEPTION 'Produto excluído do catálogo. Remova-o do carrinho para continuar.';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reject_removed_product_in_new_sale BEFORE INSERT ON public.order_items FOR EACH ROW EXECUTE FUNCTION public.reject_removed_product_in_new_sale();