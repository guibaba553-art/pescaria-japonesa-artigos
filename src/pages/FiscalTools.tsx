import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Calculator, Receipt, Loader2, Settings, TrendingUp, ArrowDownToLine, FileSpreadsheet, Wallet, FileBarChart } from "lucide-react";
import { Header } from "@/components/Header";
import type { NfeTabCounts } from "@/lib/nfePagination";

const NFEList = lazy(() =>
  import("@/components/NFEList").then((m) => ({ default: m.NFEList }))
);
const FiscalSystem = lazy(() =>
  import("@/components/FiscalSystem").then((m) => ({ default: m.FiscalSystem }))
);
const TaxProjection = lazy(() =>
  import("@/components/TaxProjection").then((m) => ({ default: m.TaxProjection }))
);
const NfeEntradaPendentes = lazy(() =>
  import("@/components/NfeEntradaPendentes").then((m) => ({ default: m.NfeEntradaPendentes }))
);
const XMLImporter = lazy(() =>
  import("@/components/XMLImporter").then((m) => ({ default: m.XMLImporter }))
);
const AccountantReport = lazy(() =>
  import("@/components/AccountantReport").then((m) => ({ default: m.AccountantReport }))
);
const ExpenseTracker = lazy(() =>
  import("@/components/ExpenseTracker").then((m) => ({ default: m.ExpenseTracker }))
);
const DREReport = lazy(() =>
  import("@/components/DREReport").then((m) => ({ default: m.DREReport }))
);

const FiscalTabFallback = () => (
  <div className="flex items-center justify-center py-16 text-muted-foreground">
    <Loader2 className="w-5 h-5 animate-spin mr-2" />
    Carregando módulo fiscal...
  </div>
);

interface FiscalKpis {
  emittedToday: number;
  emittedMonth: number;
  pending: number;
  errors: number;
  cancelled: number;
  totalValueMonth: number;
}

export default function FiscalTools() {
  const navigate = useNavigate();
  const { isAdmin, permissions, loading } = useAuth();
  const canView = isAdmin || permissions.fiscal;
  const [fiscalSettings, setFiscalSettings] = useState<any>(null);
  const [nfeSystemEnabled, setNfeSystemEnabled] = useState(false);
  const [kpis, setKpis] = useState<FiscalKpis>({
    emittedToday: 0, emittedMonth: 0, pending: 0, errors: 0, cancelled: 0, totalValueMonth: 0,
  });
  const [tabCounts, setTabCounts] = useState<NfeTabCounts>({ nfe: 0, nfce: 0, entrada: 0 });

  useEffect(() => {
    if (!loading && !canView) {
      navigate('/admin');
    }
  }, [canView, loading, navigate]);

  const loadSummary = useCallback(async () => {
    try {
      const { data, error } = await supabase.rpc('get_fiscal_summary');
      if (error || !data) return;
      const s = data as Record<string, any>;
      setKpis({
        emittedToday: Number(s.emitted_today ?? 0),
        emittedMonth: Number(s.emitted_month ?? 0),
        pending: Number(s.pending ?? 0),
        errors: Number(s.errors ?? 0),
        cancelled: Number(s.cancelled ?? 0),
        totalValueMonth: Number(s.total_value_month ?? 0),
      });
      setTabCounts({
        nfe: Number(s.count_nfe ?? 0),
        nfce: Number(s.count_nfce ?? 0),
        entrada: Number(s.count_entrada ?? 0),
      });
      setNfeSystemEnabled(Boolean(s.nfe_system_enabled));
    } catch (err) {
      console.error('Erro ao carregar resumo fiscal:', err);
    }
  }, []);

  const loadFiscalSettings = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('fiscal_settings')
        .select('*')
        .maybeSingle();

      if (error) throw error;
      setFiscalSettings(data);
      if (data?.nfe_enabled) setNfeSystemEnabled(true);
    } catch (error) {
      console.error('Erro ao carregar configurações fiscais:', error);
    }
  }, []);

  const refreshFiscalHeader = useCallback(() => {
    loadFiscalSettings();
    loadSummary();
  }, [loadFiscalSettings, loadSummary]);

  useEffect(() => {
    if (!loading && canView) {
      refreshFiscalHeader();
    }
  }, [loading, canView, refreshFiscalHeader]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin" />
      </div>
    );
  }

  if (!canView) {
    return null;
  }

  return (
    <div className="min-h-screen bg-muted/30">
      <Header />

      {/* Commercial dark banner */}
      <div className="bg-foreground text-background py-8">
        <div className="container mx-auto px-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/20 text-primary mb-3">
            <Calculator className="w-3.5 h-3.5" />
            <span className="text-[11px] font-bold uppercase tracking-wider">Fiscal</span>
          </div>
          <h1 className="text-3xl md:text-4xl font-display font-black tracking-tight">
            Ferramentas Fiscais
          </h1>
          <p className="text-sm text-background/60 mt-1">
            Calculadora, importação XML/Excel e emissão de NFe.
          </p>
        </div>
      </div>

      <div className="container mx-auto p-6 -mt-4 space-y-6">
        {/* KPIs fiscais */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          <KpiBox label="NFe hoje" value={String(kpis.emittedToday)} accent="text-green-600" icon={<Receipt className="w-4 h-4" />} />
          <KpiBox label="NFe no mês" value={String(kpis.emittedMonth)} accent="text-green-600" icon={<Receipt className="w-4 h-4" />} />
          <KpiBox label="Valor do mês" value={kpis.totalValueMonth.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} icon={<Calculator className="w-4 h-4" />} />
          <KpiBox label="Pendentes" value={String(kpis.pending)} accent="text-yellow-600" icon={<Loader2 className="w-4 h-4" />} />
          <KpiBox label="Erros" value={String(kpis.errors)} accent="text-red-600" icon={<Receipt className="w-4 h-4" />} />
          <KpiBox label="Canceladas" value={String(kpis.cancelled)} accent="text-muted-foreground" icon={<Receipt className="w-4 h-4" />} />
        </div>

        <Tabs defaultValue="taxes" className="space-y-6">
          <TabsList className="grid w-full grid-cols-8">
            <TabsTrigger value="taxes">
              <TrendingUp className="w-4 h-4 mr-2" />
              <span className="hidden sm:inline">Impostos</span>
            </TabsTrigger>
            <TabsTrigger value="dre">
              <FileBarChart className="w-4 h-4 mr-2" />
              <span className="hidden sm:inline">DRE</span>
            </TabsTrigger>
            <TabsTrigger value="gastos">
              <Wallet className="w-4 h-4 mr-2" />
              <span className="hidden sm:inline">Gastos e Entradas</span>
            </TabsTrigger>
            <TabsTrigger value="nfe">
              <Receipt className="w-4 h-4 mr-2" />
              <span className="hidden sm:inline">Notas Fiscais</span>
            </TabsTrigger>
            <TabsTrigger value="entrada">
              <ArrowDownToLine className="w-4 h-4 mr-2" />
              <span className="hidden sm:inline">Notas de Entrada</span>
            </TabsTrigger>
            <TabsTrigger value="contador">
              <FileSpreadsheet className="w-4 h-4 mr-2" />
              <span className="hidden sm:inline">Contador</span>
            </TabsTrigger>
            <TabsTrigger value="system">
              <Settings className="w-4 h-4 mr-2" />
              <span className="hidden sm:inline">Sistema Fiscal</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="dre">
            <Suspense fallback={<FiscalTabFallback />}>
              <DREReport />
            </Suspense>
          </TabsContent>

          <TabsContent value="taxes">
            <Suspense fallback={<FiscalTabFallback />}>
              <TaxProjection />
            </Suspense>
          </TabsContent>

          <TabsContent value="gastos">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Wallet className="w-5 h-5" /> Gastos e Entradas
                </CardTitle>
                <CardDescription>
                  Visão consolidada do mês: entradas (vendas do site e PDV) e saídas (custos fixos e variáveis). Navegue pelos meses para ver o histórico completo.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Suspense fallback={<FiscalTabFallback />}>
                  <ExpenseTracker />
                </Suspense>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="nfe">
            <Card>
              <CardHeader>
                <CardTitle>Notas Fiscais Emitidas</CardTitle>
                <CardDescription>
                  Visualize notas de entrada e saída separadamente
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Suspense fallback={<FiscalTabFallback />}>
                  <NFEList
                    settings={fiscalSettings}
                    systemEnabled={nfeSystemEnabled}
                    tabCounts={tabCounts}
                    onRefresh={refreshFiscalHeader}
                  />
                </Suspense>
              </CardContent>
            </Card>
          </TabsContent>


          <TabsContent value="entrada">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ArrowDownToLine className="w-5 h-5" />
                  Notas Fiscais de Entrada
                </CardTitle>
                <CardDescription>
                  Revise as notas baixadas automaticamente da Focus NFe ou importe manualmente um XML/PDF de uma nota recebida.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Tabs defaultValue="auto" className="space-y-4">
                  <TabsList>
                    <TabsTrigger value="auto">Recebidas automaticamente</TabsTrigger>
                    <TabsTrigger value="manual">Importar manualmente</TabsTrigger>
                  </TabsList>
                  <TabsContent value="auto">
                    <Suspense fallback={<FiscalTabFallback />}>
                      <NfeEntradaPendentes />
                    </Suspense>
                  </TabsContent>
                  <TabsContent value="manual">
                    <div className="text-xs text-muted-foreground bg-muted/50 rounded-md p-3 mb-4">
                      📄 Use esta opção quando receber uma NF-e que não foi baixada automaticamente
                      (ex.: fornecedor enviou o XML por e-mail). Faça upload do XML (.xml) ou do
                      DANFE em PDF — o sistema extrai os produtos, permite ajustar a margem de lucro
                      e soma ao estoque, marcando os novos itens como pendentes de etiqueta.
                    </div>
                    <Suspense fallback={<FiscalTabFallback />}>
                      <XMLImporter />
                    </Suspense>
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="contador">
            <Suspense fallback={<FiscalTabFallback />}>
              <AccountantReport />
            </Suspense>
          </TabsContent>

          <TabsContent value="system">
            <Suspense fallback={<FiscalTabFallback />}>
              <FiscalSystem />
            </Suspense>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

function KpiBox({
  label, value, icon, accent,
}: { label: string; value: string; icon: React.ReactNode; accent?: string }) {
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground uppercase tracking-wider">{label}</span>
          <span className="text-muted-foreground">{icon}</span>
        </div>
        <div className={`text-lg font-bold mt-1 ${accent || ''}`}>{value}</div>
      </CardContent>
    </Card>
  );
}
