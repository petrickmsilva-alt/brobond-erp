// ============================================================================
// COMMERCE — /commerce/fila (observabilidade: outbox, publicações, webhooks).
// Contrato: estados/tentativas reais de CADA fila; sem modal; erro honesto.
// ============================================================================
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../components/ui';
import CommerceFilaPage from './FilaPage';

vi.mock('../../auth/AuthContext', () => ({ useAuth: vi.fn() }));
import { useAuth } from '../../auth/AuthContext';
const authMock = vi.mocked(useAuth);
beforeEach(() => {
  authMock.mockReturnValue({ user: { id: 1, perfil: 'gerente' } } as any);
});

vi.mock('../../lib/api', () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  },
}));

import { apiFetch, ApiError } from '../../lib/api';
const fetchMock = vi.mocked(apiFetch);

const EVENTOS = {
  outbox: [
    { id: 1, tipo: 'pedido.convertido', chave: 'SAL1', estado: 'PENDENTE', tentativas: 0, ultimo_erro: null, proxima_tentativa_em: null, atualizado_em: '2026-10-28T12:00:00Z' },
    { id: 2, tipo: 'evento.enviado', chave: 'PED-2', estado: 'PROCESSADO', tentativas: 1, ultimo_erro: null, proxima_tentativa_em: null, atualizado_em: '2026-10-28T12:01:00Z' },
  ],
  publicacoes: [
    { id: 9, produto_id: 7, canal: 'MERCADOLIVRE', estado: 'ERROR', tentativas: 3, ultimo_erro: 'Timeout do canal', atualizado_em: '2026-10-28T09:00:00Z' },
  ],
  webhooks: [
    { id: 5, provider: 'mercadopago', status: 'processado', erro: null, criado_em: '2026-10-28T10:00:00Z', processado_em: '2026-10-28T10:00:02Z' },
  ],
};

// Painel multi-loja: DUAS lojas independentes, uma delas com pendência real.
const LOJAS = {
  multi_store_habilitado: true,
  dry_run: true,
  lojas: [
    {
      store_key: 'RETAIL',
      status: { store_key: 'RETAIL', habilitada: true, configurada: true, url: 'https://brobond.com.br', motivo: null },
      conexao: { ok: true },
      vinculos: { total: 12, por_status: { LINKED: 12 } },
      pendentes: [{ produto_id: 7, sku: 'BB-7', nome: 'Camiseta', motivo: 'Sem vínculo nesta loja.' }],
      estoque: { sincronizado_em: '2026-10-28T12:00:00Z' },
      pedidos_importados: 3,
      estado: { ultimo_pedido_em: '2026-10-28T11:00:00Z', ultima_sincronizacao_estoque_em: '2026-10-28T12:00:00Z', ultima_publicacao_em: null, ultimo_erro: null, tentativas: 0 },
    },
    {
      store_key: 'WHOLESALE',
      status: { store_key: 'WHOLESALE', habilitada: true, configurada: false, url: 'https://atacado.brobond.com.br', motivo: 'Faltam WOOCOMMERCE_WHOLESALE_CK/CS.' },
      conexao: null,
      vinculos: { total: 0, por_status: {} },
      pendentes: [],
      estoque: { sincronizado_em: null },
      pedidos_importados: 0,
      estado: { ultimo_pedido_em: null, ultima_sincronizacao_estoque_em: null, ultima_publicacao_em: null, ultimo_erro: 'Falha de autenticação (401) na última tentativa.', tentativas: 2 },
    },
  ],
};

/** Roteia por caminho: cada tela só recebe o formato que sabe ler. */
const WEBHOOKS = {
  webhook_habilitado: true,
  total: 3,
  por_status: { enfileirado: 1, processado: 1, erro: 1 },
  entregas: [
    { id: 21, topic: 'order.created', recurso: 'order', external_resource_id: '8801', status: 'processado', attempts: 1, assinatura_ok: true, received_at: '2026-10-28T12:00:00Z', processed_at: '2026-10-28T12:00:01Z', last_error: null },
    { id: 22, topic: 'order.updated', recurso: 'order', external_resource_id: '8802', status: 'erro', attempts: 3, assinatura_ok: true, received_at: '2026-10-28T12:05:00Z', processed_at: null, last_error: 'A loja respondeu 502.' },
  ],
};

const DIVERGENCIAS = {
  total: 2,
  por_categoria: { CATALOGO: 1, PRECO: 1, ESTOQUE: 0, PEDIDOS: 0 },
  divergencias: [
    { id: 31, categoria: 'CATALOGO', tipo: 'PRODUTO_SEM_VINCULO', classificacao: 'AUTOMATICA', produto_id: 7, sku: 'BB-7', pedido_ref: null, detalhe: 'Produto visível no site sem vínculo nesta loja.', status: 'ABERTA', detectada_em: '2026-10-28T12:00:00Z' },
    { id: 32, categoria: 'PRECO', tipo: 'PRECO_AUSENTE', classificacao: 'HUMANA', produto_id: 8, sku: 'BB-8', pedido_ref: null, detalhe: 'O anúncio está sem preço na loja — republicar exige decisão humana.', status: 'ABERTA', detectada_em: '2026-10-28T12:00:00Z' },
  ],
};

function rota(respostas: { eventos?: unknown; lojas?: unknown; webhooks?: unknown; divergencias?: unknown } = {}) {
  return async (caminho: string) => {
    const alvo = String(caminho);
    if (alvo.includes('/webhooks')) {
      const r = respostas.webhooks ?? WEBHOOKS;
      if (r instanceof Error) throw r;
      return r;
    }
    if (alvo.includes('/divergencias')) {
      const r = respostas.divergencias ?? DIVERGENCIAS;
      if (r instanceof Error) throw r;
      return r;
    }
    if (alvo.includes('/commerce/woocommerce/lojas')) {
      const r = respostas.lojas ?? LOJAS;
      if (r instanceof Error) throw r;
      return r;
    }
    const r = respostas.eventos ?? EVENTOS;
    if (r instanceof Error) throw r;
    return r;
  };
}

function renderPagina() {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/commerce/fila']}>
        <CommerceFilaPage />
      </MemoryRouter>
    </ToastProvider>
  );
}

describe('Commerce — Fila de sincronização (/commerce/fila)', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('exibe outbox, publicações e webhooks com estados/tentativas reais', async () => {
    fetchMock.mockImplementation(rota());
    renderPagina();
    expect(await screen.findByText('pedido.convertido')).toBeInTheDocument();
    expect(screen.getByText('Timeout do canal')).toBeInTheDocument();
    expect(screen.getByText('mercadopago')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sem eventos: estado vazio honesto (nunca linhas fictícias)', async () => {
    fetchMock.mockImplementation(rota({ eventos: { outbox: [], publicacoes: [], webhooks: [] } }));
    renderPagina();
    expect((await screen.findAllByText(/nenhum|vazia|vazio/i)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('erro da API vira Alert honesto', async () => {
    fetchMock.mockImplementation(rota({ eventos: new ApiError(500, 'Outbox fora do ar.') }));
    renderPagina();
    expect(await screen.findByText('Outbox fora do ar.')).toBeInTheDocument();
  });

  it('distingue BLOQUEADO (configuração) de ERRO e de OBSOLETO — sem oferecer retry onde ele não resolve', async () => {
    const eventos = {
      outbox: [
        { id: 1, tipo: 'sincronizacao', chave: 'pedido:2:ORDER_CREATED', estado: 'BLOQUEADO', tentativas: 1, ultimo_erro: 'Canal sem provedor configurado.', motivo_encerramento: null, encerrado_em: null, encerrado_por: null, proxima_tentativa_em: null, atualizado_em: '2026-11-11T12:00:00Z' },
        { id: 2, tipo: 'sincronizacao', chave: 'pedido:2:ORDER_EXPIRED', estado: 'OBSOLETO', tentativas: 1, ultimo_erro: null, motivo_encerramento: 'Pedido EXPIRADO: o aviso foi ultrapassado pelo estado terminal.', encerrado_em: '2026-11-11T12:05:00Z', encerrado_por: 'Reconciliação', proxima_tentativa_em: null, atualizado_em: '2026-11-11T12:05:00Z' },
        { id: 3, tipo: 'sincronizacao', chave: 'pedido:2:PAYMENT_FAILED', estado: 'ERRO', tentativas: 10, ultimo_erro: 'Tentativas esgotadas (10): provedor respondeu 502.', motivo_encerramento: null, encerrado_em: null, encerrado_por: null, proxima_tentativa_em: null, atualizado_em: '2026-11-11T12:06:00Z' },
      ],
      publicacoes: [],
      webhooks: [],
    };
    fetchMock.mockImplementation(rota({ eventos }));
    renderPagina();
    expect(await screen.findByText('Bloqueado (configuração)')).toBeInTheDocument();
    expect(screen.getByText('Obsoleto')).toBeInTheDocument();
    expect(screen.getByText('Erro')).toBeInTheDocument();
    // Bloqueado pede configuração; obsoleto está encerrado; só o ERRO oferece reenfileirar.
    expect(screen.getByText('Configure o canal')).toBeInTheDocument();
    expect(screen.getByText('Encerrado')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Reenfileirar evento/ })).toHaveLength(1);
    // O motivo do encerramento aparece no lugar de um "erro" inexistente.
    expect(screen.getByText(/ultrapassado pelo estado terminal/)).toBeInTheDocument();
  });

  it('contabiliza INDETERMINADO e exige confirmação inline antes de reenfileirar', async () => {
    const eventos = {
      outbox: [
        { id: 19, tipo: 'sincronizacao', chave: 'pedido:19:ORDER_CREATED', estado: 'INDETERMINADO', tentativas: 10, ultimo_erro: 'Resultado externo incerto.', motivo_encerramento: null, encerrado_em: null, encerrado_por: null, proxima_tentativa_em: '2026-11-05T12:00:00Z', atualizado_em: '2026-11-05T12:00:00Z' },
      ],
      publicacoes: [],
      webhooks: [],
    };
    fetchMock.mockImplementation(rota({ eventos }));
    renderPagina();

    expect(await screen.findByText('Indeterminados')).toBeInTheDocument();
    const card = screen.getByText('Indeterminados').parentElement;
    expect(card?.textContent).toContain('1');

    await userEvent.click(screen.getByRole('button', { name: 'Reenfileirar evento 19' }));
    expect(await screen.findByText(/Reenfileirar pode duplicar pedido, pagamento ou publicação/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Reenfileirar agora' }));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/commerce/outbox/19/reprocessar', expect.objectContaining({ method: 'POST' }))
    );
  });

  it('oculta ações operacionais da fila para operador sem alçada de gerente', async () => {
    authMock.mockReturnValue({ user: { id: 2, perfil: 'operador' } } as any);
    const eventos = {
      outbox: [
        { id: 21, tipo: 'sincronizacao', chave: 'pedido:21:ORDER_CREATED', estado: 'ERRO', tentativas: 10, ultimo_erro: 'Falha técnica.', motivo_encerramento: null, encerrado_em: null, encerrado_por: null, proxima_tentativa_em: null, atualizado_em: '2026-11-05T12:00:00Z' },
      ],
      publicacoes: [],
      webhooks: [],
    };
    fetchMock.mockImplementation(rota({ eventos }));
    renderPagina();
    expect(await screen.findByText('Falha técnica.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reenfileirar evento/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Reconciliar fila/ })).toBeNull();
    expect(screen.getByText('Ação restrita a gerente/admin')).toBeInTheDocument();
  });

  it('ação "Reconciliar fila" chama o endpoint oficial', async () => {
    fetchMock.mockImplementation(rota());
    renderPagina();
    await screen.findByText('pedido.convertido');
    const botao = screen.getByRole('button', { name: /Reconciliar fila/ });
    botao.click();
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/commerce/outbox/reconciliar', expect.objectContaining({ method: 'POST' }))
    );
  });
});

describe('Commerce — painel WooCommerce multi-loja (dentro de /commerce/fila)', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('mostra RETAIL e WHOLESALE como lojas INDEPENDENTES, com dado real de cada uma', async () => {
    fetchMock.mockImplementation(rota());
    renderPagina();
    expect(await screen.findByText('Varejo (brobond.com.br)')).toBeInTheDocument();
    expect(screen.getByText('Atacado (atacado.brobond.com.br)')).toBeInTheDocument();
    // RETAIL configurada e sincronizada; WHOLESALE incompleta, com erro próprio.
    expect(screen.getByText('Configurada')).toBeInTheDocument();
    expect(screen.getByText('Incompleta')).toBeInTheDocument();
    expect(screen.getByText('Faltam WOOCOMMERCE_WHOLESALE_CK/CS.')).toBeInTheDocument();
    expect(screen.getByText(/Último erro: Falha de autenticação/)).toBeInTheDocument();
    expect(screen.getByText('Nunca sincronizado')).toBeInTheDocument();
    // modo de homologação declarado na tela (nenhuma escrita foi feita)
    expect(screen.getByText('Homologação (sem escrita)')).toBeInTheDocument();
  });

  it('loja incompleta NÃO pode sincronizar; a configurada pode (ações independentes)', async () => {
    fetchMock.mockImplementation(rota());
    renderPagina();
    await screen.findByText('Varejo (brobond.com.br)');
    expect(screen.getByLabelText('Sincronizar estoque da loja RETAIL')).toBeEnabled();
    expect(screen.getByLabelText('Sincronizar estoque da loja WHOLESALE')).toBeDisabled();
    expect(screen.getByLabelText('Importar pedidos da loja WHOLESALE')).toBeDisabled();
  });

  it('erro no painel de lojas não derruba a fila: cada bloco erra por conta própria', async () => {
    fetchMock.mockImplementation(rota({ lojas: new ApiError(403, 'Apenas gerentes e administradores operam as lojas.') }));
    renderPagina();
    expect(await screen.findByText('Apenas gerentes e administradores operam as lojas.')).toBeInTheDocument();
    // A fila continua renderizando o próprio dado.
    expect(await screen.findByText('pedido.convertido')).toBeInTheDocument();
  });
});

describe('Commerce — webhooks e divergências no painel multi-loja', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('mostra estado dos webhooks, último evento, pendentes e falhas por loja', async () => {
    fetchMock.mockImplementation(rota());
    renderPagina();
    await screen.findByText('Varejo (brobond.com.br)');
    expect(await screen.findAllByText('Webhooks')).not.toHaveLength(0);
    expect(screen.getAllByText('order.created').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Habilitado').length).toBeGreaterThan(0);
  });

  it('lista divergências por categoria com a classificação (automática × humana)', async () => {
    fetchMock.mockImplementation(rota());
    renderPagina();
    await screen.findByText('Varejo (brobond.com.br)');
    expect((await screen.findAllByText(/Produto visível no site sem vínculo/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText('requer análise humana').length).toBeGreaterThan(0);
  });

  it('falha ao carregar webhooks/divergências não derruba o painel das lojas', async () => {
    fetchMock.mockImplementation(rota({ webhooks: new ApiError(500, 'Inbox fora do ar.'), divergencias: new ApiError(500, 'Divergências fora do ar.') }));
    renderPagina();
    expect(await screen.findByText('Varejo (brobond.com.br)')).toBeInTheDocument();
  });
});
