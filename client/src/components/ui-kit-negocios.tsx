// ============================================================================
// Design System — componentes base (Etapa 1).
//
// Complementa components/ui.tsx sem alterá-lo. Regras:
//   • cores só via tokens semânticos (src/index.css → surface, line, ink...);
//   • estado nunca depende só de cor: sempre há texto (ou ícone + texto);
//   • loading / erro / vazio têm componente próprio e reutilizável.
// ============================================================================
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Minus, RotateCcw, Search, type LucideIcon } from 'lucide-react';

// cx() local (herdado do kit legado, sem mudança visual)
function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

// ----------------------------------------------------------------------------
// Superfícies
// ----------------------------------------------------------------------------

/** Cartão padrão do ERP (superfície + borda 1px, sem sombra pesada). */
export function Card({ className = '', children, as: Tag = 'section' }: { className?: string; children: ReactNode; as?: 'section' | 'div' | 'article' }) {
  return <Tag className={`rounded-xl border border-line bg-surface shadow-card dark:shadow-none ${className}`}>{children}</Tag>;
}

/** Cabeçalho de cartão: título, legenda opcional e ações à direita. */
export function CardHeader({ title, subtitle, icon: Icon, actions }: { title: ReactNode; subtitle?: ReactNode; icon?: LucideIcon; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          {Icon && <Icon className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />}
          <span className="truncate">{title}</span>
        </h2>
        {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Estados: carregando, vazio e erro
// ----------------------------------------------------------------------------

/** Bloco animado de carregamento. Decorativo: quem usa informa o texto com LoadingState. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-md bg-line/70 ${className}`} />;
}

/** Estado de carregamento de uma seção (lista de linhas esqueleto). */
export function LoadingState({ rows = 3, label = 'Carregando dados…' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-2.5 px-4 py-4">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={`h-4 ${i % 3 === 2 ? 'w-2/3' : 'w-full'}`} />
      ))}
    </div>
  );
}

/** Estado de erro de uma seção, com ação para tentar de novo. Mensagem em linguagem de usuário. */
export function ErrorState({ message, onRetry, title = 'Não foi possível carregar esta seção' }: { message?: string; onRetry?: () => void; title?: string }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 px-4 py-6 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
        <div>
          <p className="text-sm font-semibold text-ink">{title}</p>
          {message && <p className="text-xs text-muted">{message}</p>}
        </div>
      </div>
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn-secondary !py-1.5 text-xs">
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Tentar novamente
        </button>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Status e variações
// ----------------------------------------------------------------------------

type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'muted';

const STATUS_TONE: Record<StatusTone, { chip: string; dot: string }> = {
  success: { chip: 'bg-success/10 text-success ring-success/30', dot: 'bg-success' },
  warning: { chip: 'bg-warning/10 text-warning ring-warning/30', dot: 'bg-warning' },
  danger: { chip: 'bg-danger/10 text-danger ring-danger/30', dot: 'bg-danger' },
  info: { chip: 'bg-info/10 text-info ring-info/30', dot: 'bg-info' },
  muted: { chip: 'bg-line/50 text-muted ring-line', dot: 'bg-muted' },
};

/**
 * Vocabulário de status do ERP (contas, estoque, pedidos). O texto sempre aparece
 * junto da cor e do ponto, para não depender só de cor (acessibilidade).
 */
export const STATUS_PRESETS: Record<string, { label: string; tone: StatusTone }> = {
  pago: { label: 'Pago', tone: 'success' },
  ativo: { label: 'Ativo', tone: 'success' },
  normal: { label: 'Normal', tone: 'success' },
  aberto: { label: 'Aberto', tone: 'warning' },
  pendente: { label: 'Pendente', tone: 'warning' },
  baixo: { label: 'Baixo', tone: 'warning' },
  parcial: { label: 'Parcial', tone: 'info' },
  vencido: { label: 'Vencido', tone: 'danger' },
  critico: { label: 'Crítico', tone: 'danger' },
  zerado: { label: 'Zerado', tone: 'muted' },
  inativo: { label: 'Inativo', tone: 'muted' },
  cancelado: { label: 'Cancelado', tone: 'muted' },
};

export function StatusBadge({ status, label, tone }: { status: string; label?: string; tone?: StatusTone }) {
  const preset = STATUS_PRESETS[status.toLowerCase()];
  const t = tone ?? preset?.tone ?? 'muted';
  const text = label ?? preset?.label ?? status;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${STATUS_TONE[t].chip}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${STATUS_TONE[t].dot}`} aria-hidden="true" />
      {text}
    </span>
  );
}

/**
 * Variação em relação ao período anterior. Usa seta + texto ("aumento"/"queda"),
 * então o sentido também é lido sem cor. `inverter` = para custos (subir é ruim).
 */
export function DeltaBadge({ valor, unidade = '%', inverter = false }: { valor: number | null; unidade?: '%' | ' p.p.'; inverter?: boolean }) {
  if (valor === null || !Number.isFinite(valor)) {
    return <span className="text-xs text-muted">sem comparação</span>;
  }
  if (Math.abs(valor) < 0.05) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-muted">
        <Minus className="h-3 w-3" aria-hidden="true" /> estável
      </span>
    );
  }
  const sobe = valor > 0;
  const bom = inverter ? !sobe : sobe;
  const Icon = sobe ? ArrowUpRight : ArrowDownRight;
  const texto = `${Math.abs(valor).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}${unidade}`;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-semibold ${bom ? 'text-success' : 'text-danger'}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{texto}</span>
      <span className="sr-only">{`${sobe ? 'aumento' : 'queda'} de ${texto} em relação ao período anterior`}</span>
    </span>
  );
}

/** Indicador de KPI: rótulo, valor grande, variação e legenda. Pode ser link para o detalhe. */
export function StatCard({
  label,
  value,
  hint,
  delta,
  deltaUnit,
  inverterDelta,
  icon: Icon,
  to,
  testId,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  delta?: number | null;
  deltaUnit?: '%' | ' p.p.';
  inverterDelta?: boolean;
  icon?: LucideIcon;
  to?: string;
  testId?: string;
}) {
  const corpo = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-semibold uppercase tracking-wide text-muted">{label}</span>
        {Icon && <Icon className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />}
      </div>
      <div className="mt-2 truncate font-mono text-2xl font-semibold tabular-nums tracking-tight text-ink" title={typeof value === 'string' ? value : undefined}>
        {value}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {delta !== undefined && <DeltaBadge valor={delta} unidade={deltaUnit} inverter={inverterDelta} />}
        {hint && <span className="truncate text-xs text-muted">{hint}</span>}
      </div>
    </>
  );
  const base = 'block rounded-xl border border-line bg-surface p-4 shadow-card dark:shadow-none';
  if (to) {
    return (
      <Link to={to} data-testid={testId} className={`${base} transition-colors hover:border-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}>
        {corpo}
      </Link>
    );
  }
  return (
    <div data-testid={testId} className={base}>
      {corpo}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Filtros e busca
// ----------------------------------------------------------------------------

/** Barra de filtros: campos simples na linha; quebra em telas pequenas. */
export function FilterBar({ children, actions, label = 'Filtros' }: { children: ReactNode; actions?: ReactNode; label?: string }) {
  return (
    <div role="search" aria-label={label} className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-3">
      {children}
      {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Campo de busca com rótulo acessível e botão de limpar. */
export function SearchInput({ value, onChange, placeholder = 'Buscar…', label = 'Buscar' }: { value: string; onChange: (v: string) => void; placeholder?: string; label?: string }) {
  const id = useId();
  return (
    <div className="relative min-w-[12rem] flex-1">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
      <input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="input pl-8"
      />
    </div>
  );
}

// ----------------------------------------------------------------------------
// Sobreposições: drawer e tooltip
// ----------------------------------------------------------------------------

/**
 * PAINEL LATERAL REMOVIDO (ZERO MODAL / ZERO DRAWER).
 *
 * Este componente era um drawer sobreposto (`fixed inset-0` + `role="dialog"`),
 * ou seja, exatamente o padrão que o BROBOND ERP proíbe: usado como página
 * disfarçada para filtros e cadastros rápidos.
 *
 * Não existe substituto com o mesmo nome de propósito. Quem precisa de
 * formulário usa PÁGINA (`/recurso/novo`, `/recurso/:id/editar`, ver
 * `pages/RegistroPage.tsx`); quem precisa de confirmação usa
 * `ConfirmacaoInline`; quem precisa de um bloco auxiliar usa `PainelInline`
 * (`components/ui.tsx`), que ocupa faixa do layout e não sobrepõe a tela.
 *
 * O gate `npm run audit:ux` falha se um drawer/sheet/modal voltar ao código.
 */

/** Dica de texto ao passar o mouse ou focar. Para ícones e abreviações; o texto também vai ao aria-describedby. */
export function Tooltip({ content, children }: { content: string; children: ReactNode }) {
  const id = useId();
  return (
    <span className="group relative inline-flex">
      <span aria-describedby={id}>{children}</span>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-40 mb-1.5 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-[11px] font-medium text-surface shadow-modal group-hover:block group-focus-within:block"
      >
        {content}
      </span>
    </span>
  );
}

// ----------------------------------------------------------------------------
// Abas (tabs) — alternância entre visões do mesmo bloco
// ----------------------------------------------------------------------------

/**
 * Abas acessíveis (tablist/tab) com navegação por setas (esquerda/direita,
 * Home/End) além do clique/toque. Usado onde o bloco tem visões alternativas
 * (ex.: níveis do estoque valorizado).
 */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { key: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  const atual = Math.max(
    0,
    tabs.findIndex((t) => t.key === value)
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    let proximo: number | null = null;
    if (e.key === 'ArrowRight') proximo = (atual + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') proximo = (atual - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') proximo = 0;
    else if (e.key === 'End') proximo = tabs.length - 1;
    if (proximo !== null) {
      e.preventDefault();
      onChange(tabs[proximo].key);
      // O foco acompanha a aba (padrão WAI-APG de ativação automática).
      // currentTarget é a tablist (dona do onKeyDown); os filhos são as abas.
      (e.currentTarget.children[proximo] as HTMLElement | undefined)?.focus();
    }
  };

  return (
    <div role="tablist" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-canvas p-1 text-xs" onKeyDown={onKeyDown}>
      {tabs.map((t, i) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={t.key === value}
          tabIndex={i === atual ? 0 : -1}
          onClick={() => onChange(t.key)}
          className={`whitespace-nowrap rounded-md px-2.5 py-1.5 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
            t.key === value ? 'bg-surface text-ink shadow-card dark:shadow-none' : 'text-muted hover:text-ink-soft'
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Combobox — seleção com busca (listas vindas do servidor)
// ----------------------------------------------------------------------------

export type ComboboxOption = { value: string; label: string; hint?: string };

/**
 * Seleção em lista com filtro por texto. Acessível: input com role=combobox,
 * lista com role=listbox/option, navegação por setas + Enter/Esc, e a lista
 * fecha ao clicar fora. As opções vêm do chamador (ex.: grupos de canal do
 * /api/negocios/canais) — o componente nunca inventa opção.
 */
export function Combobox({
  label,
  value,
  onChange,
  options,
  placeholder = 'Selecionar…',
  hint,
  id: idProp,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: ComboboxOption[];
  placeholder?: string;
  hint?: string;
  id?: string;
}) {
  const baseId = useId();
  const id = idProp ?? `${baseId}-combo`;
  const listId = `${baseId}-lista`;
  const hintId = `${baseId}-dica`;
  const selecionada = options.find((o) => o.value === value) ?? null;

  const [aberta, setAberta] = useState(false);
  const [texto, setTexto] = useState<string | null>(null); // null = mostra o rótulo selecionado
  const [destaque, setDestaque] = useState(0);
  const caixaRef = useRef<HTMLDivElement>(null);

  const normalizar = (s: string) => s.trim().toLowerCase();
  const filtradas = texto === null || texto === '' ? options : options.filter((o) => normalizar(o.label).includes(normalizar(texto)));
  const visivel = texto ?? selecionada?.label ?? '';

  // Fecha ao clicar fora; ao fechar sem escolher, volta ao rótulo selecionado.
  useEffect(() => {
    if (!aberta) return;
    const onDoc = (e: MouseEvent) => {
      if (caixaRef.current && !caixaRef.current.contains(e.target as Node)) {
        setAberta(false);
        setTexto(null);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [aberta]);

  const escolher = (v: string) => {
    onChange(v);
    setAberta(false);
    setTexto(null);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setAberta(true);
      setDestaque((d) => Math.min(filtradas.length - 1, (aberta ? d : -1) + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setDestaque((d) => Math.max(0, d - 1));
    } else if (e.key === 'Enter') {
      if (aberta && filtradas[destaque]) {
        e.preventDefault();
        escolher(filtradas[destaque].value);
      }
    } else if (e.key === 'Escape') {
      setAberta(false);
      setTexto(null);
    }
  };

  return (
    <div ref={caixaRef} className="relative min-w-[11rem]">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          role="combobox"
          aria-expanded={aberta}
          aria-controls={listId}
          aria-activedescendant={aberta && filtradas[destaque] ? `${listId}-${destaque}` : undefined}
          aria-describedby={hint ? hintId : undefined}
          autoComplete="off"
          placeholder={placeholder}
          value={visivel}
          onChange={(e) => {
            setTexto(e.target.value);
            setAberta(true);
            setDestaque(0);
          }}
          // Ao focar, limpa o campo para receber o filtro (sem isso, o texto
          // novo seria grudado ao rótulo exibido). A opção atual continua
          // marcada na lista; sair sem escolher restaura o rótulo.
          onFocus={() => {
            setTexto('');
            setAberta(true);
            setDestaque(0);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            // Saiu sem escolher (Tab ou clique fora): fecha e restaura o rótulo.
            // (Escolher com o mouse usa mousedown com preventDefault, que não
            // dispara blur — não há corrida aqui.)
            setAberta(false);
            setTexto(null);
          }}
          className="input pr-8"
        />
        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
      </div>
      {hint && (
        <p id={hintId} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      )}
      {aberta && (
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          className="absolute z-30 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-line bg-surface py-1 shadow-modal"
        >
          {filtradas.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted" aria-disabled="true">
              Nenhuma opção encontrada.
            </li>
          )}
          {filtradas.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={o.value === value}
              onMouseDown={(e) => {
                // mousedown (antes do blur) para escolher antes de fechar.
                e.preventDefault();
                escolher(o.value);
              }}
              onMouseEnter={() => setDestaque(i)}
              className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm ${
                i === destaque ? 'bg-canvas text-ink' : 'text-ink-soft'
              }`}
            >
              <span>
                {o.label}
                {o.hint && <span className="block text-xs text-muted">{o.hint}</span>}
              </span>
              {o.value === value && <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Data e intervalo de datas
// ----------------------------------------------------------------------------

/**
 * Campo de data com rótulo, dica e erro acessíveis. Usa o seletor nativo do
 * navegador (type=date): funciona com teclado, leitor de tela e traz o
 * calendário próprio do celular — sem reinventar calendário.
 */
export function DatePicker({
  label,
  value,
  onChange,
  hint,
  error,
  min,
  max,
  id: idProp,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  error?: string | null;
  min?: string;
  max?: string;
  id?: string;
}) {
  const baseId = useId();
  const id = idProp ?? `${baseId}-data`;
  const descId = `${baseId}-desc`;
  const temDesc = hint || error;
  return (
    <div>
      <label htmlFor={id} className="label">
        <span className="inline-flex items-center gap-1.5">
          <CalendarDays className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          {label}
        </span>
      </label>
      <input
        id={id}
        type="date"
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={temDesc ? descId : undefined}
        className={`input ${error ? '!border-danger' : ''}`}
      />
      {temDesc && (
        <p id={descId} className={`mt-1 text-xs ${error ? 'text-danger' : 'text-muted'}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

/**
 * Intervalo de datas (De/Até) com legenda e erro do intervalo. O erro (ex.:
 * data inicial depois da final) é anunciado (aria-live) e associado ao grupo.
 */
export function DateRangePicker({
  legend,
  de,
  ate,
  onChange,
  error,
  hint,
}: {
  legend: string;
  de: string;
  ate: string;
  onChange: (v: { de: string; ate: string }) => void;
  error?: string | null;
  hint?: string;
}) {
  const baseId = useId();
  // group + contents (em vez de fieldset): mesma semântica anunciada, sem o
  // bug histórico de fieldset com display:contents em alguns navegadores.
  return (
    <div role="group" aria-label={legend} className="contents">
      <DatePicker label="De" value={de} onChange={(v) => onChange({ de: v, ate })} max={ate || undefined} />
      <DatePicker label="Até" value={ate} onChange={(v) => onChange({ de, ate: v })} min={de || undefined} />
      {(error || hint) && (
        <p id={`${baseId}-erro`} aria-live="polite" className={`w-full text-xs ${error ? 'text-danger' : 'text-muted'}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Tabela de dados + paginação
// ----------------------------------------------------------------------------

export type DataTableColumn<T> = {
  key: string;
  header: string;
  align?: 'left' | 'right' | 'center';
  render: (row: T) => ReactNode;
  /**
   * Coluna ORDENÁVEL: o campo do recurso que o servidor aceita em `sort`.
   * Sem esta chave, a coluna não é ordenável (ex.: coluna de ações).
   */
  sortKey?: string;
};

/** Estado de ordenação atual (server-side). `dir` alterna asc → desc → nenhum. */
export type DataTableSort = { field: string; dir: 'asc' | 'desc' } | null;

const ALIGN: Record<string, string> = { left: 'text-left', right: 'text-right', center: 'text-center' };

/**
 * Tabela de dados com cabeçalho, legenda para leitor de tela e estado vazio.
 * As linhas e a ordenação vêm prontas do chamador (em geral, do servidor).
 */
export function DataTable<T>({
  columns,
  rows,
  caption,
  empty,
  getRowKey,
  sort = null,
  onSort,
}: {
  columns: DataTableColumn<T>[];
  rows: T[];
  caption: string;
  empty: ReactNode;
  getRowKey: (row: T, index: number) => string | number;
  /**
   * ORDENAÇÃO SERVER-SIDE (opcional). Quando `onSort` é informado, cada coluna
   * com `sortKey` ganha um botão no cabeçalho; o chamador traduz o clique em
   * `sort`/`dir` na consulta — a tabela nunca reordena a página atual no
   * cliente (isso ordenaria só 25 linhas e mentiria sobre o total).
   */
  sort?: DataTableSort;
  onSort?: (campo: string) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => {
              const ativa = !!sort && !!c.sortKey && sort.field === c.sortKey;
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={ativa ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  className={ALIGN[c.align ?? 'left']}
                >
                  {onSort && c.sortKey ? (
                    <button
                      type="button"
                      onClick={() => onSort(c.sortKey!)}
                      className="inline-flex items-center gap-1 font-semibold hover:text-navy-900 dark:hover:text-white"
                      title={`Ordenar por ${c.header}`}
                    >
                      {c.header}
                      <span aria-hidden="true" className={ativa ? 'text-navy-700 dark:text-navy-200' : 'text-slate-300'}>
                        {ativa && sort!.dir === 'desc' ? '↓' : '↑'}
                      </span>
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="py-8 text-center text-sm text-muted">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row, i) => (
              <tr key={getRowKey(row, i)}>
                {columns.map((c) => (
                  <td key={c.key} className={ALIGN[c.align ?? 'left']}>
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Controles de formulário (migrados do kit legado em 2026-12-18 — kit único)
// ----------------------------------------------------------------------------

// ----------------------------------------------------------------------------
// Switch — liga/desliga (role="switch"). Espaço e Enter alternam (botão nativo).
// ----------------------------------------------------------------------------

export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
  description,
  id,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: ReactNode;
  description?: ReactNode;
  id?: string;
}) {
  const autoId = useId();
  const buttonId = id ?? autoId;
  const labelId = `${buttonId}-rotulo`;
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <span id={labelId} className="block text-sm font-medium text-slate-800 dark:text-slate-100">
          {label}
        </span>
        {description && <span className="block text-xs text-slate-500 dark:text-navy-300">{description}</span>}
      </div>
      <button
        type="button"
        role="switch"
        id={buttonId}
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-navy-500/50',
          checked ? 'bg-navy-700' : 'bg-slate-300 dark:bg-navy-700',
          disabled && 'cursor-not-allowed opacity-60'
        )}
      >
        <span className={cx('inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform', checked ? 'translate-x-5' : 'translate-x-0.5')} aria-hidden="true" />
      </button>
    </div>
  );
}

export type MenuItem = { id: string; label: ReactNode; onSelect: () => void; disabled?: boolean; danger?: boolean; icon?: ReactNode };

export function Dropdown({
  trigger,
  items,
  label,
  align = 'end',
  disabled = false,
  className,
}: {
  trigger: ReactNode;
  items: MenuItem[];
  /** Nome acessível do gatilho (útil quando o gatilho é só um ícone). */
  label?: string;
  align?: 'start' | 'end';
  disabled?: boolean;
  className?: string;
}) {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const gatilho = useRef<HTMLButtonElement>(null);
  const itens = useRef(new Map<string, HTMLButtonElement>());
  const foco = useRef<'primeiro' | 'ultimo' | null>(null);
  const menuId = useId();

  const habilitados = () => items.filter((i) => !i.disabled).map((i) => i.id);

  // Ao abrir por teclado, leva o foco ao primeiro (ou último) item habilitado.
  useEffect(() => {
    if (!aberto || !foco.current) return;
    const ids = habilitados();
    const alvo = foco.current === 'primeiro' ? ids[0] : ids[ids.length - 1];
    foco.current = null;
    if (alvo) itens.current.get(alvo)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberto]);

  // Clique fora fecha o menu (sem mover o foco).
  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => {
      if (raiz.current && !raiz.current.contains(e.target as Node)) setAberto(false);
    };
    document.addEventListener('mousedown', fora);
    return () => document.removeEventListener('mousedown', fora);
  }, [aberto]);

  const fechar = (devolverFoco: boolean) => {
    setAberto(false);
    if (devolverFoco) gatilho.current?.focus();
  };

  const moverFoco = (delta: 1 | -1 | 'inicio' | 'fim') => {
    const ids = habilitados();
    if (!ids.length) return;
    const atual = document.activeElement as HTMLElement | null;
    const pos = ids.findIndex((id) => itens.current.get(id) === atual);
    let alvo: string;
    if (delta === 'inicio') alvo = ids[0];
    else if (delta === 'fim') alvo = ids[ids.length - 1];
    else alvo = ids[(pos + delta + ids.length) % ids.length];
    itens.current.get(alvo)?.focus();
  };

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      foco.current = e.key === 'ArrowDown' ? 'primeiro' : 'ultimo';
      if (aberto) moverFoco(e.key === 'ArrowDown' ? 1 : -1);
      else setAberto(true);
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      fechar(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      moverFoco(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moverFoco(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      moverFoco('inicio');
    } else if (e.key === 'End') {
      e.preventDefault();
      moverFoco('fim');
    } else if (e.key === 'Tab') {
      setAberto(false);
    }
  };

  return (
    <div ref={raiz} className={cx('relative inline-block', className)}>
      <button
        ref={gatilho}
        type="button"
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? menuId : undefined}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          // WAI-ARIA menu button: abrir (mouse ou teclado) leva o foco ao primeiro item.
          if (!aberto) foco.current = 'primeiro';
          setAberto((v) => !v);
        }}
        onKeyDown={onTriggerKey}
        className="btn-secondary"
      >
        {trigger}
      </button>
      {aberto && (
        <div
          id={menuId}
          role="menu"
          aria-orientation="vertical"
          onKeyDown={onMenuKey}
          className={cx(
            'absolute z-40 mt-1 min-w-[12rem] overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-navy-800 dark:bg-navy-900',
            align === 'end' ? 'right-0' : 'left-0'
          )}
        >
          {items.map((item) => (
            <button
              key={item.id}
              ref={(el) => {
                if (el) itens.current.set(item.id, el);
                else itens.current.delete(item.id);
              }}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                fechar(true);
                item.onSelect();
              }}
              className={cx(
                'flex w-full items-center gap-2 px-3 py-2 text-left text-sm focus:bg-slate-100 focus:outline-none dark:focus:bg-navy-800',
                item.danger ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-200',
                item.disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-slate-100 dark:hover:bg-navy-800'
              )}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Paginação acessível (nav + aria-current na página atual, botões
 * desabilitados nos extremos). Controlada: o chamador detém `page` e fatia
 * as linhas (ou consulta a página no servidor).
 *
 * Dois modos, um só componente (unificação dos kits em 2026-12-18):
 *   • **simples** — `page` + `totalPages` + `onChange`: janela de páginas
 *     numeradas; some quando há uma página só;
 *   • **rico** — `total` + `pageSize` (+ `onPageChange`, `pageSizeOptions`,
 *     `onPageSizeChange`, `contagem`): sempre visível, com contador de
 *     registros e seletor "Por página" (contrato das listas server-side).
 */
export function Pagination({
  page,
  totalPages,
  onChange,
  label = 'Paginação',
  total,
  pageSize,
  onPageChange,
  pageSizeOptions,
  onPageSizeChange,
  contagem,
}: {
  page: number;
  totalPages?: number;
  onChange?: (p: number) => void;
  label?: string;
  /** Modo rico — total de registros (vindo do servidor). */
  total?: number;
  /** Modo rico — tamanho da página atual (usado junto com `total`). */
  pageSize?: number;
  onPageChange?: (p: number) => void;
  pageSizeOptions?: number[];
  onPageSizeChange?: (size: number) => void;
  /** Substantivo do total exibido (padrão: "registro"/"registros"). */
  contagem?: { singular: string; plural: string };
}) {
  const sizeId = useId(); // antes de qualquer early return (rules-of-hooks)
  const mudar = onChange ?? onPageChange;
  const rico = total !== undefined && pageSize !== undefined;
  const totalPaginas = rico ? Math.max(1, Math.ceil(total / pageSize)) : Math.max(1, totalPages ?? 1);
  // Simples: some quando não há para onde paginar. Rico: aparece sempre — o
  // contador de registros importa mesmo com uma página só.
  if (!rico && totalPaginas <= 1) return null;
  const atual = Math.min(Math.max(1, page), totalPaginas);

  // Janela de páginas: mostra todas até 7; acima disso 1 … janela … N.
  const janela: (number | '…')[] = [];
  if (totalPaginas <= 7) {
    for (let p = 1; p <= totalPaginas; p++) janela.push(p);
  } else {
    const inicio = Math.max(2, Math.min(totalPaginas - 3, atual - 1));
    janela.push(1);
    if (inicio > 2) janela.push('…');
    for (let p = inicio; p <= Math.min(totalPaginas - 1, inicio + 2); p++) janela.push(p);
    if (inicio + 2 < totalPaginas - 1) janela.push('…');
    janela.push(totalPaginas);
  }

  const btn = 'btn-icon !h-8 !w-8 shrink-0';
  return (
    <nav
      aria-label={label}
      className={
        rico
          ? 'flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5'
          : 'flex flex-wrap items-center justify-center gap-1 border-t border-line px-4 py-2.5'
      }
    >
      {rico && total !== undefined && (
        <p className="text-sm text-slate-600 dark:text-navy-200">
          Página <span className="font-semibold tabular-nums">{atual}</span> de{' '}
          <span className="font-semibold tabular-nums">{totalPaginas}</span>
          <span className="text-slate-400"> · </span>
          <span className="tabular-nums">{total}</span>{' '}
          {contagem ? (total === 1 ? contagem.singular : contagem.plural) : `registro${total === 1 ? '' : 's'}`}
        </p>
      )}
      <div className={`flex items-center gap-1${rico ? ' mx-auto' : ''}`}>
        <button type="button" className={btn} disabled={atual === 1} onClick={() => mudar?.(1)} aria-label="Primeira página">
          <ChevronsLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" className={btn} disabled={atual === 1} onClick={() => mudar?.(atual - 1)} aria-label="Página anterior">
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        {janela.map((p, i) =>
          p === '…' ? (
            <span key={`e${i}`} aria-hidden="true" className="px-1 text-xs text-muted">
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              onClick={() => mudar?.(p)}
              aria-label={`Página ${p}`}
              aria-current={p === atual ? 'page' : undefined}
              className={`h-8 min-w-8 rounded-lg px-2 text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                p === atual ? 'bg-primary font-semibold text-white dark:bg-accent dark:text-ink' : 'text-ink-soft hover:bg-canvas'
              }`}
            >
              {p}
            </button>
          )
        )}
        <button type="button" className={btn} disabled={atual === totalPaginas} onClick={() => mudar?.(atual + 1)} aria-label="Próxima página">
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" className={btn} disabled={atual === totalPaginas} onClick={() => mudar?.(totalPaginas)} aria-label="Última página">
          <ChevronsRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {rico && pageSizeOptions && onPageSizeChange && pageSize !== undefined && (
        <div className="flex items-center gap-2">
          <label htmlFor={sizeId} className="text-xs">
            Por página
          </label>
          <select id={sizeId} className="input !w-auto !py-1.5" value={pageSize} onChange={(e) => onPageSizeChange(Number(e.target.value))}>
            {pageSizeOptions.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
      )}
    </nav>
  );
}

// ----------------------------------------------------------------------------
// Casca de página e estados assíncronos (padrão LISTA → DETALHE → NOVO/EDIÇÃO)
// ----------------------------------------------------------------------------

/**
 * Casca padrão de página operacional: aplica o recuo externo (`p-4 sm:p-6`) e o
 * empilhamento vertical que os módulos vinham repetindo à mão. Alguns módulos
 * esqueceram o recuo e a tela colava na borda; a casca elimina a diferença.
 */
export function PageShell({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`min-w-0 space-y-4 p-4 sm:p-6 ${className}`.trimEnd()}>{children}</div>;
}

/** Estado de carregamento de página inteira, com o mesmo recuo da casca. */
export function PageLoading({ label = 'Carregando…' }: { label?: string }) {
  return (
    <PageShell>
      <LoadingState label={label} rows={6} />
    </PageShell>
  );
}

/** Estado de erro de página inteira, com ação de nova tentativa. */
export function PageError({ message, onRetry, title }: { message?: string; onRetry?: () => void; title?: string }) {
  return (
    <PageShell>
      <ErrorState message={message} onRetry={onRetry} title={title} />
    </PageShell>
  );
}

// ----------------------------------------------------------------------------
// Breadcrumb — trilha de navegação (migrado do kit legado em 2026-12-18)
// ----------------------------------------------------------------------------

export type BreadcrumbItem = {
  label: string;
  href?: string;
  onNavigate?: () => void;
  /**
   * Nível que não é destino (ex.: a área do menu, que não tem página própria):
   * aparece como texto, sem virar link ou botão clicável.
   */
  semLink?: boolean;
};

export function Breadcrumb({ items, className }: { items: BreadcrumbItem[]; className?: string }) {
  if (items.length === 0) return null;
  const ultimo = items.length - 1;
  return (
    <nav aria-label="Trilha de navegação" className={className}>
      <ol className="flex flex-wrap items-center gap-1.5 text-sm">
        {items.map((item, i) => {
          const atual = i === ultimo;
          // Em telas pequenas, só o pai imediato e o atual aparecem.
          const ocultoNoMobile = i < ultimo - 1;
          return (
            <li key={`${item.label}-${i}`} className={cx('flex min-w-0 items-center gap-1.5', ocultoNoMobile && 'hidden sm:flex')}>
              {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />}
              {atual ? (
                <span aria-current="page" className="truncate font-semibold text-navy-900 dark:text-white">
                  {item.label}
                </span>
              ) : item.semLink ? (
                <span className="truncate text-slate-500 dark:text-navy-300">{item.label}</span>
              ) : item.href ? (
                <a
                  href={item.href}
                  onClick={
                    item.onNavigate
                      ? (e) => {
                          // Só o clique simples é interceptado: Ctrl/Cmd/Shift/Alt+clique
                          // (abrir em nova aba/janela) seguem o comportamento do navegador.
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                          e.preventDefault();
                          item.onNavigate?.();
                        }
                      : undefined
                  }
                  className="truncate text-slate-500 hover:text-navy-900 hover:underline dark:text-navy-300 dark:hover:text-white"
                >
                  {item.label}
                </a>
              ) : (
                <button type="button" onClick={item.onNavigate} className="truncate text-slate-500 hover:text-navy-900 hover:underline dark:text-navy-300 dark:hover:text-white">
                  {item.label}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
