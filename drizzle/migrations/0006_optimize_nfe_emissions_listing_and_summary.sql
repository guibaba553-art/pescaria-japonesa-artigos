CREATE INDEX IF NOT EXISTS idx_nfe_emissions_created_at_desc
  ON public.nfe_emissions (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nfe_emissions_tipo_modelo_created
  ON public.nfe_emissions (tipo, modelo, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nfe_emissions_order_id
  ON public.nfe_emissions (order_id);

CREATE INDEX IF NOT EXISTS idx_nfe_emissions_emitted_at_desc
  ON public.nfe_emissions (emitted_at DESC)
  WHERE emitted_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public.get_fiscal_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now_local timestamp;
  v_start_today timestamptz;
  v_start_month timestamptz;
  v_result jsonb;
  v_nfe_enabled boolean := false;
BEGIN
  IF v_uid IS NULL OR NOT (
    public.has_role(v_uid, 'admin'::app_role)
    OR public.has_role(v_uid, 'employee'::app_role)
  ) THEN
    RAISE EXCEPTION 'Sem permissão para consultar resumo fiscal';
  END IF;

  v_now_local := now() AT TIME ZONE 'America/Cuiaba';
  v_start_today := date_trunc('day', v_now_local) AT TIME ZONE 'America/Cuiaba';
  v_start_month := date_trunc('month', v_now_local) AT TIME ZONE 'America/Cuiaba';

  SELECT (
    COALESCE((SELECT bool_or(enabled) FROM public.focus_nfe_settings), false)
    OR COALESCE((SELECT bool_or(nfe_enabled) FROM public.fiscal_settings), false)
  ) INTO v_nfe_enabled;

  SELECT jsonb_build_object(
    'emitted_today', COUNT(*) FILTER (
      WHERE lower(coalesce(status, '')) IN ('authorized', 'autorizado', 'emitida', 'success')
        AND emitted_at >= v_start_today
    ),
    'emitted_month', COUNT(*) FILTER (
      WHERE lower(coalesce(status, '')) IN ('authorized', 'autorizado', 'emitida', 'success')
        AND emitted_at >= v_start_month
    ),
    'total_value_month', COALESCE(SUM(valor_total) FILTER (
      WHERE lower(coalesce(status, '')) IN ('authorized', 'autorizado', 'emitida', 'success')
        AND emitted_at >= v_start_month
    ), 0),
    'pending', COUNT(*) FILTER (
      WHERE lower(coalesce(status, '')) IN ('pending', 'processando')
    ),
    'errors', COUNT(*) FILTER (
      WHERE lower(coalesce(status, '')) IN ('error', 'erro', 'rejected')
    ),
    'cancelled', COUNT(*) FILTER (
      WHERE lower(coalesce(status, '')) IN ('cancelled', 'cancelado')
    ),
    'count_nfe', COUNT(*) FILTER (
      WHERE tipo = 'saida' AND (modelo = '55' OR modelo IS NULL)
    ),
    'count_nfce', COUNT(*) FILTER (
      WHERE tipo = 'saida' AND modelo = '65'
    ),
    'count_entrada', COUNT(*) FILTER (
      WHERE tipo = 'entrada'
    ),
    'nfe_system_enabled', v_nfe_enabled
  )
  INTO v_result
  FROM public.nfe_emissions;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_fiscal_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_fiscal_summary() TO authenticated, service_role;