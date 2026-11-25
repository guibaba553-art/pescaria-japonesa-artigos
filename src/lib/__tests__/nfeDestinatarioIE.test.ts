import { describe, expect, it } from 'vitest';
import { resolveDestinatarioIE } from '../../../supabase/functions/_shared/nfeDestinatarioIE';

describe('resolveDestinatarioIE', () => {
  it('envia indicador 9 (Não Contribuinte) para CNPJ cadastrado como ie_indicador 9 com IE "ISENTO" em SP', () => {
    expect(
      resolveDestinatarioIE({
        hasCnpj: true,
        ie: 'ISENTO',
        ieIndicador: '9',
        uf: 'SP',
      })
    ).toEqual({ indicador_inscricao_estadual_destinatario: 9 });
  });

  it('envia indicador 1 e dígitos da IE para CNPJ contribuinte com IE válida', () => {
    expect(
      resolveDestinatarioIE({
        hasCnpj: true,
        ie: '13.456.789-0',
        ieIndicador: '1',
        uf: 'MT',
      })
    ).toEqual({
      indicador_inscricao_estadual_destinatario: 1,
      inscricao_estadual_destinatario: '134567890',
    });
  });

  it('envia indicador 1 com IE quando há IE numérica cadastrada mesmo se ie_indicador ficou como 9', () => {
    expect(
      resolveDestinatarioIE({
        hasCnpj: true,
        ie: '134617002',
        ieIndicador: '9',
        uf: 'MT',
      })
    ).toEqual({
      indicador_inscricao_estadual_destinatario: 1,
      inscricao_estadual_destinatario: '134617002',
    });
  });

  it('converte ie_indicador 2 para 9 em UF que proíbe Contribuinte Isento (evita SEFAZ 805)', () => {
    expect(
      resolveDestinatarioIE({
        hasCnpj: true,
        ie: 'ISENTO',
        ieIndicador: '2',
        uf: 'SP',
      })
    ).toEqual({ indicador_inscricao_estadual_destinatario: 9 });

    expect(
      resolveDestinatarioIE({
        hasCnpj: true,
        ie: '',
        ieIndicador: '2',
        uf: 'MT',
      })
    ).toEqual({ indicador_inscricao_estadual_destinatario: 9 });
  });

  it('mantém indicador 2 apenas quando explicitamente marcado e a UF permite', () => {
    expect(
      resolveDestinatarioIE({
        hasCnpj: true,
        ie: '',
        ieIndicador: '2',
        uf: 'RS',
      })
    ).toEqual({ indicador_inscricao_estadual_destinatario: 2 });
  });

  it('envia indicador 9 por padrão quando CNPJ não tem IE nem indicador preenchido', () => {
    expect(
      resolveDestinatarioIE({
        hasCnpj: true,
        ie: null,
        ieIndicador: null,
        uf: 'RS',
      })
    ).toEqual({ indicador_inscricao_estadual_destinatario: 9 });
  });

  it('sempre envia indicador 9 para pessoa física (CPF)', () => {
    expect(
      resolveDestinatarioIE({
        hasCnpj: false,
        ie: '123456789',
        ieIndicador: '1',
        uf: 'MT',
      })
    ).toEqual({ indicador_inscricao_estadual_destinatario: 9 });
  });
});