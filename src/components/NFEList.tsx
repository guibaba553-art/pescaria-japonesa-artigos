import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import {
  FileText, Download, AlertCircle, ArrowDown, ArrowUp, Calendar, Hash,
  Eye, Ban, Loader2, RefreshCw, User, DollarSign, ChevronLeft, ChevronRight,
} from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  NFE_PAGE_SIZE,
  getNfePageRange,
  getNfeTotalPages,
  normalizeNfeRow,
  shouldShowNfeDisabledAlert,
  type NFE,
  type NfeTabCounts,
  type NfeTabKey,
} from '@/lib/nfePagination';

interface NFEListProps {
  settings: any;
  systemEnabled?: boolean;
  tabCounts?: NfeTabCounts;
  onRefresh: () => void;
}

const NFE_SELECT: string =
  'id, order_id, nfe_number, nfe_key, nfe_xml_url, danfe_url, status, error_message, emitted_at, created_at, tipo, modelo, fornecedor_nome, fornecedor_cnpj, valor_total, orders(customers(full_name, company_name))';

const statusBadge = (status: string) => {
  if (status === 'success')
    return {
      cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
      accent: 'border-l-emerald-500',
      label: 'Emitida',
    };
  if (status === 'pending')
    return {
      cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30',
      accent: 'border-l-amber-500',
      label: 'Pendente',
    };
  if (status === 'cancelled')
    return {
      cls: 'bg-muted text-muted-foreground border-muted-foreground/30',
      accent: 'border-l-muted-foreground',
      label: 'Cancelada',
    };
  return {
    cls: 'bg-destructive/15 text-destructive border-destructive/30',
    accent: 'border-l-destructive',
    label: 'Erro',
  };
};

export function NFEList({ settings, systemEnabled, tabCounts, onRefresh }: NFEListProps) {
  const [activeTab, setActiveTab] = useState<NfeTabKey>('nfe');
  const [pageByTab, setPageByTab] = useState<Record<NfeTabKey, number>>({
    nfe: 1,
    nfce: 1,
    entrada: 1,
  });
  const [nfes, setNfes] = useState<NFE[]>([]);
  const [counts, setCounts] = useState<NfeTabCounts>(
    tabCounts ?? { nfe: 0, nfce: 0, entrada: 0 },
  );
  const [resolvedEnabled, setResolvedEnabled] = useState<boolean>(
    Boolean(systemEnabled || settings?.nfe_enabled),
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<NFE | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const { toast } = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (tabCounts) setCounts(tabCounts);
  }, [tabCounts?.nfe, tabCounts?.nfce, tabCounts?.entrada]);

  useEffect(() => {
    if (systemEnabled !== undefined || settings?.nfe_enabled) {
      setResolvedEnabled(Boolean(systemEnabled || settings?.nfe_enabled));
    }
  }, [systemEnabled, settings?.nfe_enabled]);

  const currentPage = pageByTab[activeTab];

  const loadTabPage = useCallback(
    async (tab: NfeTabKey, page: number, options?: { silent?: boolean; attempt?: number }) => {
      const silent = options?.silent ?? false;
      const attempt = options?.attempt ?? 0;
      const seq = ++requestSeqRef.current;

      if (silent) setRefreshing(true);
      else setLoading(true);

      try {
        const { from, to } = getNfePageRange(page, NFE_PAGE_SIZE);

        const query =
          tab === 'nfe'
            ? supabase
                .from('nfe_emissions')
                .select(NFE_SELECT, { count: 'exact' })
                .eq('tipo', 'saida')
                .or('modelo.eq.55,modelo.is.null')
                .order('created_at', { ascending: false })
                .range(from, to)
            : tab === 'nfce'
              ? supabase
                  .from('nfe_emissions')
                  .select(NFE_SELECT, { count: 'exact' })
                  .eq('tipo', 'saida')
                  .eq('modelo', '65')
                  .order('created_at', { ascending: false })
                  .range(from, to)
              : supabase
                  .from('nfe_emissions')
                  .select(NFE_SELECT, { count: 'exact' })
                  .eq('tipo', 'entrada')
                  .order('created_at', { ascending: false })
                  .range(from, to);

        const { data, count, error } = await query;
        if (error) throw error;
        if (seq !== requestSeqRef.current) return;

        setNfes((data || []).map(normalizeNfeRow));
        if (typeof count === 'number') {
          setCounts((prev) => (prev[tab] === count ? prev : { ...prev, [tab]: count }));
        }
      } catch (error: any) {
        if (seq !== requestSeqRef.current) return;
        const msg = String(error?.message || '');
        const isNetwork =
          msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('network');
        if (isNetwork && attempt < 2) {
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          if (seq === requestSeqRef.current) {
            return loadTabPage(tab, page, { silent, attempt: attempt + 1 });
          }
          return;
        }
        if (!isNetwork) {
          toastRef.current({ title: 'Erro ao carregar NF-es', description: msg, variant: 'destructive' });
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [],
  );

  const handleCheckStatus = async (nfe: NFE) => {
    setCheckingId(nfe.id);
    try {
      const { data, error } = await supabase.functions.invoke('check-nfe-status');
      if (error) throw error;
      const result = (data as any)?.results?.find((r: any) => r.id === nfe.id);
      await loadTabPage(activeTab, currentPage, { silent: true });
      if (result?.focusStatus === 'autorizado' || result?.updated) {
        toast({ title: 'Status atualizado', description: `SEFAZ: ${result.focusStatus || 'atualizado'}` });
      } else {
        toast({ title: 'Ainda em processamento', description: 'A SEFAZ ainda não retornou autorização. Tente novamente em alguns segundos.' });
      }
      onRefresh?.();
    } catch (err: any) {
      toast({ title: 'Erro ao verificar', description: err?.message || 'Erro desconhecido', variant: 'destructive' });
    } finally {
      setCheckingId(null);
    }
  };

  const handleCancel = async () => {
    if (!cancelTarget) return;
    if (cancelReason.trim().length < 15) {
      toast({
        title: 'Justificativa muito curta',
        description: 'A SEFAZ exige no mínimo 15 caracteres.',
        variant: 'destructive',
      });
      return;
    }
    setCancelling(true);
    try {
      const { data, error } = await supabase.functions.invoke('cancel-nfe', {
        body: { nfe_id: cancelTarget.id, justificativa: cancelReason.trim() },
      });
      if (error) throw error;
      if ((data as any)?.error) throw new Error((data as any).error);
      toast({
        title: 'NF-e cancelada',
        description: `Protocolo: ${(data as any)?.protocolo_cancelamento || 'OK'}`,
      });
      setCancelTarget(null);
      setCancelReason('');
      await loadTabPage(activeTab, currentPage, { silent: true });
      onRefresh?.();
    } catch (err: any) {
      toast({
        title: 'Falha no cancelamento',
        description: err?.message || 'Erro desconhecido',
        variant: 'destructive',
      });
    } finally {
      setCancelling(false);
    }
  };

  // Busca a página atual sempre que a aba ou o número da página mudar
  useEffect(() => {
    loadTabPage(activeTab, currentPage);
  }, [activeTab, currentPage, loadTabPage]);

  // Realtime (com debounce) + atualização quando a aba do navegador volta a ficar visível
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleSilentRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.visibilityState === 'visible') {
          loadTabPage(activeTab, currentPage, { silent: true });
        }
      }, 600);
    };

    const channel = supabase
      .channel('nfe-emissions-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'nfe_emissions' },
        scheduleSilentRefresh,
      )
      .subscribe();

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadTabPage(activeTab, currentPage, { silent: true });
      }
    }, 60000);

    const onVisible = () => {
      if (document.visibilityState === 'visible') scheduleSilentRefresh();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [activeTab, currentPage, loadTabPage]);

  const goToPage = (tab: NfeTabKey, nextPage: number) => {
    const totalPages = getNfeTotalPages(counts[tab], NFE_PAGE_SIZE);
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    setPageByTab((prev) => ({ ...prev, [tab]: clamped }));
  };

  const renderNFEGrid = (tab: NfeTabKey, emptyLabel: string, isEntrada = false, labelPrefix = 'NF-e') => {
    if (loading) {
      return (
        <div className="flex items-center justify-center py-12 text-muted-foreground">
          <Loader2 className="w-5 h-5 animate-spin mr-2" />
          Carregando notas fiscais...
        </div>
      );
    }

    if (nfes.length === 0) {
      return (
        <div className="flex flex-col items-center justify-center py-16 text-muted-foreground rounded-xl border border-dashed bg-muted/30">
          <FileText className="w-14 h-14 mb-3 opacity-40" />
          <p className="text-sm font-medium">Nenhuma {emptyLabel} registrada</p>
        </div>
      );
    }

    const page = pageByTab[tab];
    const totalCount = counts[tab];
    const totalPages = getNfeTotalPages(totalCount, NFE_PAGE_SIZE);
    const { from } = getNfePageRange(page, NFE_PAGE_SIZE);
    const rangeStart = from + 1;
    const rangeEnd = from + nfes.length;

    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {nfes.map((nfe) => {
            const s = statusBadge(nfe.status);
            return (
              <Card key={nfe.id} className={`border-l-4 ${s.accent} transition-all hover:shadow-md`}>
              <div className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {isEntrada ? (
                      <>
                        <p className="font-semibold truncate">
                          {nfe.fornecedor_nome || 'Fornecedor não informado'}
                        </p>
                        <p className="text-xs text-muted-foreground font-mono truncate">
                          {nfe.fornecedor_cnpj || '-'}
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="font-semibold">
                          {labelPrefix} {nfe.nfe_number || '—'}
                        </p>
                        <p className="text-xs text-muted-foreground font-mono truncate">
                          {nfe.order_id ? `Pedido #${nfe.order_id.slice(0, 8)}` : 'Sem pedido'}
                        </p>
                      </>
                    )}
                  </div>
                  <Badge variant="outline" className={s.cls}>
                    {s.label}
                  </Badge>
                </div>

                {nfe.nfe_key && (
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono">
                    <Hash className="w-3 h-3" />
                    <span className="truncate">{nfe.nfe_key}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {(nfe.customer_name || nfe.customer_company_name) && (
                    <span className="flex items-center gap-1.5 min-w-0">
                      <User className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {nfe.customer_company_name || nfe.customer_name}
                      </span>
                    </span>
                  )}
                  {nfe.valor_total !== null && nfe.valor_total !== undefined && (
                    <span className="flex items-center gap-1.5">
                      <DollarSign className="w-3.5 h-3.5 shrink-0" />
                      {nfe.valor_total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t flex-wrap">
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Calendar className="w-3.5 h-3.5" />
                    {nfe.emitted_at
                      ? new Date(nfe.emitted_at).toLocaleString('pt-BR')
                      : new Date(nfe.created_at).toLocaleString('pt-BR')}
                  </span>
                  {nfe.status === 'pending' && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleCheckStatus(nfe)}
                      disabled={checkingId === nfe.id}
                      className="h-7 gap-1"
                    >
                      {checkingId === nfe.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      Verificar status
                    </Button>
                  )}
                  {nfe.status === 'success' && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {nfe.danfe_url && (
                        <Button
                          size="sm"
                          variant="default"
                          onClick={() => window.open(nfe.danfe_url!, '_blank')}
                          className="h-7 gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Visualizar
                        </Button>
                      )}
                      {nfe.nfe_xml_url && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => window.open(nfe.nfe_xml_url!, '_blank')}
                          className="h-7 gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          XML
                        </Button>
                      )}
                      {!isEntrada && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => { setCancelTarget(nfe); setCancelReason(''); }}
                          className="h-7 gap-1 text-destructive hover:text-destructive border-destructive/30 hover:bg-destructive/10"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          Cancelar
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {nfe.status === 'error' && nfe.error_message && (
                  <p className="text-xs text-destructive bg-destructive/10 p-2 rounded">
                    {nfe.error_message}
                  </p>
                )}
              </div>
            </Card>
            );
          })}
        </div>

        {totalPages > 1 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t text-xs text-muted-foreground">
            <span>
              Mostrando {rangeStart}–{rangeEnd} de {totalCount.toLocaleString('pt-BR')} notas
              {refreshing ? ' · Atualizando...' : ''}
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => goToPage(tab, page - 1)}
                disabled={page <= 1 || loading}
                className="h-8 gap-1"
              >
                <ChevronLeft className="w-4 h-4" />
                Anterior
              </Button>
              <span className="px-2 font-medium text-foreground">
                Página {page} de {totalPages}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => goToPage(tab, page + 1)}
                disabled={page >= totalPages || loading}
                className="h-8 gap-1"
              >
                Próxima
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const totalAllTabs = counts.nfe + counts.nfce + counts.entrada;
  if (shouldShowNfeDisabledAlert({ loading, nfeSystemEnabled: resolvedEnabled, totalCount: totalAllTabs })) {
    return (
      <Alert>
        <AlertCircle className="h-4 w-4" />
        <AlertDescription>
          Sistema de NF-e está desabilitado. Ative nas configurações para começar a emitir notas fiscais.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <>
      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as NfeTabKey)}
        className="space-y-4"
      >
        <TabsList className="grid w-full grid-cols-3 h-11">
          <TabsTrigger value="nfe" className="gap-2">
            <ArrowUp className="w-4 h-4" />
            NF-e
            <Badge variant="secondary" className="h-5 min-w-5 px-1.5">{counts.nfe}</Badge>
          </TabsTrigger>
          <TabsTrigger value="nfce" className="gap-2">
            <ArrowUp className="w-4 h-4" />
            NFC-e
            <Badge variant="secondary" className="h-5 min-w-5 px-1.5">{counts.nfce}</Badge>
          </TabsTrigger>
          <TabsTrigger value="entrada" className="gap-2">
            <ArrowDown className="w-4 h-4" />
            Entrada
            <Badge variant="secondary" className="h-5 min-w-5 px-1.5">{counts.entrada}</Badge>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="nfe">{renderNFEGrid('nfe', 'NF-e de saída', false, 'NF-e')}</TabsContent>
        <TabsContent value="nfce">{renderNFEGrid('nfce', 'NFC-e', false, 'NFC-e')}</TabsContent>
        <TabsContent value="entrada">{renderNFEGrid('entrada', 'nota de entrada', true)}</TabsContent>
      </Tabs>

      <AlertDialog open={!!cancelTarget} onOpenChange={(open) => { if (!open && !cancelling) { setCancelTarget(null); setCancelReason(''); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar NF-e {cancelTarget?.nfe_number ? `nº ${cancelTarget.nfe_number}` : ''}</AlertDialogTitle>
            <AlertDialogDescription>
              O cancelamento só é aceito pela SEFAZ até <strong>24 horas após a autorização</strong>.
              Informe uma justificativa (mínimo 15 caracteres).
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="cancel-reason">Justificativa</Label>
            <Textarea
              id="cancel-reason"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value.slice(0, 255))}
              placeholder="Ex: Erro na quantidade de produtos lançados na nota fiscal"
              rows={3}
              disabled={cancelling}
            />
            <p className="text-xs text-muted-foreground text-right">{cancelReason.length}/255 (mín. 15)</p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelling}>Voltar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleCancel(); }}
              disabled={cancelling || cancelReason.trim().length < 15}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {cancelling ? (<><Loader2 className="w-4 h-4 mr-2 animate-spin" />Cancelando...</>) : 'Confirmar cancelamento'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
