export const NFE_PAGE_SIZE = 24;

export type NfeTabKey = 'nfe' | 'nfce' | 'entrada';

export interface NfeTabCounts {
  nfe: number;
  nfce: number;
  entrada: number;
}

export interface NFE {
  id: string;
  order_id: string | null;
  nfe_number: string | null;
  nfe_key: string | null;
  nfe_xml_url: string | null;
  danfe_url: string | null;
  status: string;
  error_message: string | null;
  emitted_at: string | null;
  created_at: string;
  tipo: string;
  modelo: string | null;
  fornecedor_nome: string | null;
  fornecedor_cnpj: string | null;
  valor_total: number | null;
  customer_name: string | null;
  customer_company_name: string | null;
}

export function getNfePageRange(
  page: number,
  pageSize = NFE_PAGE_SIZE,
): { from: number; to: number } {
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const safeSize = Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : NFE_PAGE_SIZE;
  const from = (safePage - 1) * safeSize;
  return { from, to: from + safeSize - 1 };
}

export function getNfeTotalPages(totalCount: number, pageSize = NFE_PAGE_SIZE): number {
  if (!Number.isFinite(totalCount) || totalCount <= 0) return 1;
  const safeSize = Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : NFE_PAGE_SIZE;
  return Math.max(1, Math.ceil(totalCount / safeSize));
}

export function normalizeNfeRow(raw: any): NFE {
  const orderRel = Array.isArray(raw?.orders) ? raw.orders[0] : raw?.orders;
  const customerRel = Array.isArray(orderRel?.customers)
    ? orderRel.customers[0]
    : orderRel?.customers;

  return {
    id: raw.id,
    order_id: raw.order_id ?? null,
    nfe_number: raw.nfe_number ?? null,
    nfe_key: raw.nfe_key ?? null,
    nfe_xml_url: raw.nfe_xml_url ?? null,
    danfe_url: raw.danfe_url ?? null,
    status: raw.status,
    error_message: raw.error_message ?? null,
    emitted_at: raw.emitted_at ?? null,
    created_at: raw.created_at,
    tipo: raw.tipo,
    modelo: raw.modelo ?? null,
    fornecedor_nome: raw.fornecedor_nome ?? null,
    fornecedor_cnpj: raw.fornecedor_cnpj ?? null,
    valor_total: raw.valor_total !== null && raw.valor_total !== undefined ? Number(raw.valor_total) : null,
    customer_name: customerRel?.full_name ?? raw.customer_name ?? null,
    customer_company_name: customerRel?.company_name ?? raw.customer_company_name ?? null,
  };
}

export function shouldShowNfeDisabledAlert(opts: {
  loading: boolean;
  nfeSystemEnabled: boolean;
  totalCount: number;
}): boolean {
  if (opts.loading) return false;
  if (opts.nfeSystemEnabled) return false;
  return opts.totalCount === 0;
}