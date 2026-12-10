import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CalendarDays } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { HOLIDAY_NOTICE_END, isHolidayNoticeActive } from '@/lib/holidayNotice';
import noticeAsset from '@/assets/aviso-recesso-dezembro-2026.jpeg.asset.json';

const SESSION_KEY = 'japas-recesso-dezembro-2026-visto';
const STOREFRONT_PATHS = ['/', '/produtos', '/checkout', '/checkout/entrega'];

export function HolidayNotice() {
  const { pathname } = useLocation();
  const [active, setActive] = useState(() => isHolidayNoticeActive());
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(SESSION_KEY) === '1';
    } catch {
      return false;
    }
  });
  const storefront = STOREFRONT_PATHS.includes(pathname) || pathname.startsWith('/produto/') || pathname.startsWith('/retirada/');

  useEffect(() => {
    const check = () => setActive(isHolidayNoticeActive());
    check();
    // The short interval also handles sleep/resume and clock changes.
    const interval = window.setInterval(check, 30_000);
    const timeout = window.setTimeout(check, Math.max(0, Math.min(HOLIDAY_NOTICE_END - Date.now(), 2_147_483_647)));
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  function dismiss() {
    setDismissed(true);
    try {
      sessionStorage.setItem(SESSION_KEY, '1');
    } catch {
      // Still allow closing when browser storage is unavailable.
    }
  }

  if (!active || !storefront) return null;

  return (
    <>
      {(pathname.startsWith('/checkout') || pathname.startsWith('/retirada/')) && (
        <aside role="status" className="fixed inset-x-0 bottom-20 z-40 mx-auto flex w-[calc(100%-2rem)] max-w-lg items-center gap-3 rounded-lg border border-primary/30 bg-background p-3 text-sm text-foreground shadow-lg md:bottom-6">
          <CalendarDays className="h-5 w-5 shrink-0 text-primary" />
          <p>Estamos em recesso. <strong>Retiradas somente a partir de 28/12/2026.</strong></p>
        </aside>
      )}
      <Dialog open={!dismissed} onOpenChange={(open) => { if (!open) dismiss(); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md gap-3 overflow-y-auto rounded-lg p-4 pt-10">
          <DialogTitle className="text-center tracking-normal">Aviso de recesso</DialogTitle>
          <img
            src={noticeAsset.url}
            alt="Japa Pesca e Conveniência: recesso de 11 a 28 de dezembro."
            width={768}
            height={1087}
            className="mx-auto h-auto max-h-[46dvh] w-full object-contain"
          />
          <DialogDescription className="text-center text-foreground">
            Você pode comprar pelo site durante o recesso, mas <strong>seu produto só poderá ser retirado a partir de 28 de dezembro de 2026.</strong>
          </DialogDescription>
          <Button className="w-full" onClick={dismiss}>Entendi, continuar comprando</Button>
        </DialogContent>
      </Dialog>
    </>
  );
}