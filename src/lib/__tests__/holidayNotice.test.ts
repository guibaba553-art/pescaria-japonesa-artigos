import { describe, expect, it } from 'vitest';
import { isHolidayNoticeActive } from '../holidayNotice';

describe('aviso de recesso de dezembro de 2026', () => {
  it('avisa antes do recesso para compras feitas em 10 de dezembro', () => {
    expect(isHolidayNoticeActive(new Date('2026-12-10T17:32:00-04:00'))).toBe(true);
  });

  it('continua ativo até o fim do dia 27 no horário de Sinop', () => {
    expect(isHolidayNoticeActive(new Date('2026-12-27T23:59:59.999-04:00'))).toBe(true);
  });

  it('para automaticamente em 28 de dezembro à meia-noite em Sinop', () => {
    expect(isHolidayNoticeActive(new Date('2026-12-28T00:00:00-04:00'))).toBe(false);
  });

  it('não volta a aparecer após o retorno', () => {
    expect(isHolidayNoticeActive(new Date('2027-12-10T12:00:00-04:00'))).toBe(false);
  });
});