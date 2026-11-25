// UFs cujas SEFAZ rejeitam indIEDest = 2 (Contribuinte Isento de IE) — Rejeição SEFAZ 805.
export const UFS_SEM_CONTRIBUINTE_ISENTO = new Set([
  'AM', 'BA', 'CE', 'GO', 'MG', 'MS', 'MT', 'PA', 'PE', 'RN', 'SE', 'SP',
]);

export interface DestinatarioIEInput {
  hasCnpj: boolean;
  ie?: string | null;
  ieIndicador?: string | number | null;
  uf?: string | null;
}

export interface DestinatarioIEResult {
  indicador_inscricao_estadual_destinatario: 1 | 2 | 9;
  inscricao_estadual_destinatario?: string;
}

/**
 * Resolve indIEDest (1=Contribuinte, 2=Isento, 9=Não Contribuinte) e a IE numérica
 * respeitando o cadastro do cliente e bloqueando indIEDest=2 nas UFs que retornam SEFAZ 805.
 */
export function resolveDestinatarioIE(input: DestinatarioIEInput): DestinatarioIEResult {
  if (!input.hasCnpj) {
    return { indicador_inscricao_estadual_destinatario: 9 };
  }

  const ieDigits = (input.ie || '').replace(/\D/g, '');
  const rawInd = input.ieIndicador != null ? String(input.ieIndicador).trim() : '';
  const uf = (input.uf || '').trim().toUpperCase();

  // Com IE numérica válida cadastrada, envia como Contribuinte ICMS (1)
  // mesmo que o operador tenha deixado ie_indicador em '9' por engano.
  if (ieDigits.length > 0) {
    return {
      indicador_inscricao_estadual_destinatario: 1,
      inscricao_estadual_destinatario: ieDigits,
    };
  }

  // Sem IE numérica e marcado como Não Contribuinte (9)
  if (rawInd === '9') {
    return { indicador_inscricao_estadual_destinatario: 9 };
  }

  // Sem IE numérica: só envia 2 (Contribuinte Isento) se explicitamente marcado como '2'
  // E a UF de destino aceitar indIEDest=2; caso contrário envia 9 (Não Contribuinte).
  if (rawInd === '2' && uf && !UFS_SEM_CONTRIBUINTE_ISENTO.has(uf)) {
    return { indicador_inscricao_estadual_destinatario: 2 };
  }

  return { indicador_inscricao_estadual_destinatario: 9 };
}