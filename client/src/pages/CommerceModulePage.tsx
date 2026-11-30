import { lazy, type ComponentType } from 'react';
import type { Module } from '../modules';

// Cada página vira um chunk próprio: antes, este arquivo importava as 18
// estaticamente e qualquer página de Commerce baixava o código de todas.
// O Suspense fica no ModulePage (`<SubPageLoading />`), que já envolve o
// dispatcher — nenhuma tela precisa de fallback local.
const CommerceProdutosPage = lazy(() => import('./commerce/ProdutosPage'));
const CommerceProdutoNovoPage = lazy(() => import('./commerce/ProdutoNovoPage'));
const CommerceProdutoDetalhePage = lazy(() => import('./commerce/ProdutoDetalhePage'));
const CommercePublicacoesPage = lazy(() => import('./commerce/PublicacoesPage'));
const CommercePedidosPage = lazy(() => import('./commerce/PedidosPage'));
const CommercePedidoDetalhePage = lazy(() => import('./commerce/PedidoDetalhePage'));
const CommerceTrendsPage = lazy(() => import('./commerce/TrendsPage'));
const CommerceDeliveryPage = lazy(() => import('./commerce/DeliveryPage'));
const CommerceFilaPage = lazy(() => import('./commerce/FilaPage'));
const CommerceNotificacoesPage = lazy(() => import('./commerce/NotificacoesPage'));
const CommercePromocoesPage = lazy(() => import('./commerce/PromocoesPage'));
const CommercePromocaoFormPage = lazy(() => import('./commerce/PromocaoFormPage'));
const CommerceCuponsPage = lazy(() => import('./commerce/CuponsPage'));
const CommerceCupomFormPage = lazy(() => import('./commerce/CupomFormPage'));
const CommercePrecosPage = lazy(() => import('./commerce/PrecosPage'));
const CommerceOmnichannelPage = lazy(() => import('./commerce/OmnichannelPage'));
const CommercePagamentosPage = lazy(() => import('./commerce/PagamentosPage'));
const PaymentEnginePage = lazy(() => import('./commerce/PaymentEnginePage'));

/** Dispatcher das páginas operacionais de Commerce. */
type PaginaCommerce = ComponentType;
const COMMERCE_PAGES: Record<string, PaginaCommerce> = {
  'commerce-produtos': CommerceProdutosPage,
  'commerce-produtos-novo': CommerceProdutoNovoPage,
  'commerce-produtos-detalhe': CommerceProdutoDetalhePage,
  'commerce-publicacoes': CommercePublicacoesPage,
  'commerce-pedidos': CommercePedidosPage,
  'commerce-pedido-detalhe': CommercePedidoDetalhePage,
  'commerce-trends': CommerceTrendsPage,
  'commerce-delivery': CommerceDeliveryPage,
  'commerce-fila': CommerceFilaPage,
  'commerce-notificacoes': CommerceNotificacoesPage,
  'commerce-promocoes': CommercePromocoesPage,
  'commerce-promocao-nova': CommercePromocaoFormPage,
  'commerce-promocao-editar': CommercePromocaoFormPage,
  'commerce-precos': CommercePrecosPage,
  'commerce-omnichannel': CommerceOmnichannelPage,
  'commerce-pagamentos': CommercePagamentosPage,
  'commerce-providers': PaymentEnginePage,
  'commerce-cupons': CommerceCuponsPage,
  'commerce-cupom-novo': CommerceCupomFormPage,
  'commerce-cupom-editar': CommerceCupomFormPage,
};

export default function CommerceModulePage({ module }: { module: Module }) {
  if (module.space === 'commerce') {
    const Pagina = COMMERCE_PAGES[module.id];
    if (Pagina) return <Pagina />;
    // Módulo commerce sem página = erro honesto (nunca placeholder com métricas vazias).
    return (
      <div className="rounded-xl border border-line bg-surface p-6 text-sm text-muted">
        Página do módulo “{module.label}” não registrada no dispatcher — corrija o deploy ou contate o suporte.
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-line bg-surface p-6 text-sm text-muted">
      Página não registrada neste espaço.
    </div>
  );
}
