import { describe, it, expect } from 'vitest';
import {
  NFE_PAGE_SIZE,
  getNfePageRange,
  getNfeTotalPages,
  normalizeNfeRow,
  shouldShowNfeDisabledAlert,
} from '@/lib/nfePagination';

describe('nfePagination', () => {
  it('computes 0-based range for each page and clamps invalid pages to 1', () => {
    expect(NFE_PAGE_SIZE).toBe(24);
    expect(getNfePageRange(1, 24)).toEqual({ from: 0, to: 23 });
    expect(getNfePageRange(2, 24)).toEqual({ from: 24, to: 47 });
    expect(getNfePageRange(0, 24)).toEqual({ from: 0, to: 23 });
    expect(getNfePageRange(-3, 24)).toEqual({ from: 0, to: 23 });
  });

  it('computes total pages with a minimum of 1', () => {
    expect(getNfeTotalPages(0, 24)).toBe(1);
    expect(getNfeTotalPages(24, 24)).toBe(1);
    expect(getNfeTotalPages(93, 24)).toBe(4);
    expect(getNfeTotalPages(3416, 24)).toBe(143);
  });

  it('normalizes nested orders.customers relation into flat customer fields', () => {
    const withObject = normalizeNfeRow({
      id: 'nfe-1',
      order_id: 'ord-1',
      nfe_number: '12973',
      nfe_key: '5126...',
      nfe_xml_url: 'https://example.com/1.xml',
      danfe_url: 'https://example.com/1.pdf',
      status: 'success',
      error_message: null,
      emitted_at: '2026-11-24T15:00:00Z',
      created_at: '2026-11-24T15:00:00Z',
      tipo: 'saida',
      modelo: '65',
      fornecedor_nome: null,
      fornecedor_cnpj: null,
      valor_total: 99.5,
      orders: { customers: { full_name: 'João Silva', company_name: 'Pesca MT' } },
    });
    expect(withObject.customer_name).toBe('João Silva');
    expect(withObject.customer_company_name).toBe('Pesca MT');
    expect(withObject.valor_total).toBe(99.5);

    const withNull = normalizeNfeRow({
      id: 'nfe-2',
      order_id: 'ord-2',
      nfe_number: null,
      nfe_key: null,
      nfe_xml_url: null,
      danfe_url: null,
      status: 'error',
      error_message: 'Rejeição',
      emitted_at: null,
      created_at: '2026-11-24T15:00:00Z',
      tipo: 'saida',
      modelo: '55',
      fornecedor_nome: null,
      fornecedor_cnpj: null,
      valor_total: null,
      orders: null,
    });
    expect(withNull.customer_name).toBeNull();
    expect(withNull.customer_company_name).toBeNull();
  });

  it('never shows disabled alert while loading or when Focus/legacy NF-e is enabled or invoices exist', () => {
    expect(shouldShowNfeDisabledAlert({ loading: true, nfeSystemEnabled: false, totalCount: 0 })).toBe(false);
    expect(shouldShowNfeDisabledAlert({ loading: false, nfeSystemEnabled: true, totalCount: 0 })).toBe(false);
    expect(shouldShowNfeDisabledAlert({ loading: false, nfeSystemEnabled: false, totalCount: 10 })).toBe(false);
    expect(shouldShowNfeDisabledAlert({ loading: false, nfeSystemEnabled: false, totalCount: 0 })).toBe(true);
  });
});