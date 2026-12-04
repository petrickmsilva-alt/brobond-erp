// ============================================================
// FINANCEIRO — livro-caixa ligado a vendas, compras, custos e aportes.
//
// O sistema usa um "lançamento financeiro" como razão única:
//   • venda faturada  → lançamento RECEITA (status conforme fin_status)
//   • compra recebida → lançamento DESPESA (status conforme fin_status)
//   • aporte confirmado → lançamento INVESTIMENTO (entrada de capital)
//   • cancelamento/estorno → marca o lançamento como CANCELADO
// A tela "Financeiro" usa este livro para fluxo de caixa, DRE simplificada,
// saldo por conta e contas a receber/pagar.
// ============================================================
import type { Request, Response } from 'express';
import { HttpError } from './errors';
import { getResource } from './resources';
import { checkAccess, getStore, toHttpError } from './services';
import { currentUser, type AuthUser } from './auth';
import type { Row, Tx } from './store';
import { labelOf } from './store';
import { round2, somaMoeda, diaISO } from './utils';
import { aplicarFiltroEmpresa, assertRegistroDaEmpresa, assertRegistroDaEmpresaParaEscrita, escopoDoAtor, EMPRESA_PADRAO, type EscopoEmpresa, empresaDoRegistroAudit, validarReferenciasDaEmpresa } from './empresa';
import { listarTodos } from './paginacaoCompleta';
import { domainLock } from './domainLock';
import { estornarComissoesDaVenda, registrarComissaoPorRecebimento } from './comissoes';

/**
 * Empresa de um registro, com fallback para a empresa padrão (linhas antigas
 * ou modo demonstração). Todo lançamento automático carimba a empresa da
 * ORIGEM (venda, compra, aporte, transferência, recorrência): sem isso o
 * livro-caixa vaza entre empresas.
 */
function empresaDe(row: Row | null | undefined): number {
  const e = Number(row?.empresa_id || 0);
  return e > 0 ? e : EMPRESA_PADRAO;
}

const r2 = round2;

const hoje = () => new Date().toISOString().slice(0, 10);

/**
 * Data em 'YYYY-MM-DD' a partir do que o banco devolver.
 *
 * O Postgres entrega TIMESTAMPTZ como `Date`, e `String(date).slice(0,10)`
 * produziria "Mon Oct 06" — que depois explode em `new Date(...)`. O memdb
 * entrega string ISO. Esta função aceita os dois e, no que não for data,
 * devolve null para quem chamou decidir o fallback.
 */
/** Wrapper de `utils.diaISO` com o contrato deste módulo (vazio -> null). */
function dataISO(valor: unknown): string | null {
  return diaISO(valor) || null;
}
const addDias = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);
const fmtData = (d: Date) => d.toISOString().slice(0, 10);
const primeiroDiaMes = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 12));

/** Segunda-feira da semana da data (projeção semanal). */
function inicioSemana(d: Date): Date {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12));
  const dia = t.getUTCDay(); // 0=domingo
  const off = dia === 0 ? -6 : 1 - dia;
  return addDias(t, off);
}

type EventoProjetado = { data: string; tipo: 'receita' | 'despesa'; descricao: string; valor: number };

/** Próximas ocorrências de uma recorrência dentro do horizonte (projeção). */
function ocorrenciasRecorrencia(r: Row, de: string, ate: string, max = 60): EventoProjetado[] {
  const eventos: EventoProjetado[] = [];
  let data = dataISO(r.proxima_geracao) || calcularProximaGeracao(r);
  if (data < de) data = calcularProximaGeracao(r, new Date(`${de}T12:00:00Z`));
  const tipo = String(r.tipo || 'despesa') === 'receita' ? 'receita' : 'despesa';
  let guard = 0;
  while (data <= ate && eventos.length < max && guard++ < max * 2) {
    eventos.push({ data, tipo, descricao: String(r.descricao || 'Recorrência'), valor: Number(r.valor || 0) });
    data = calcularProximaGeracao(r, new Date(`${data}T12:00:00Z`));
  }
  return eventos;
}

/** Monta o fluxo projetado (semana/mês) a partir de pendentes + recorrências futuras. */
function montarFluxoProjetado(pendentes: Row[], recorrencias: Row[], saldoBase: number) {
  const de = hoje();
  const ate = addDias(new Date(), 365).toISOString().slice(0, 10);
  const eventos: EventoProjetado[] = pendentes
    .filter((l) => ['receita', 'despesa'].includes(String(l.tipo)) && String(l.status) === 'pendente')
    .filter((l) => (String(l.vencimento || l.data || '') >= de))
    .map((l) => ({
      data: dataISO(l.vencimento) || dataISO(l.data) || hoje(),
      tipo: String(l.tipo) === 'receita' ? 'receita' : 'despesa',
      descricao: String(l.descricao || 'Conta em aberto'),
      valor: Number(l.valor || 0),
    }));
  for (const r of recorrencias) {
    if (String(r.status || 'ativo') !== 'ativo') continue;
    eventos.push(...ocorrenciasRecorrencia(r, de, ate));
  }
  eventos.sort((a, b) => a.data.localeCompare(b.data));

  const agrupar = (inicio: Date, periodo: 'semana' | 'mes', meses = 12) => {
    const linhas: { periodo: string; label: string; entradas: number; saidas: number; liquido: number; acumulado: number }[] = [];
    let acumulado = saldoBase;
    let cursor = inicio;
    const passos = periodo === 'semana' ? 12 : meses;
    for (let i = 0; i < passos; i++) {
      let fim: Date;
      if (periodo === 'semana') {
        fim = addDias(cursor, 7);
      } else {
        fim = primeiroDiaMes(addDias(cursor, 31));
      }
      const iniS = fmtData(cursor);
      const fimS = fmtData(fim);
      const noPeriodo = eventos.filter((e) => e.data >= iniS && e.data < fimS);
      const entradas = somaMoeda(noPeriodo.filter((e) => e.tipo === 'receita').map((e) => e.valor));
      const saidas = somaMoeda(noPeriodo.filter((e) => e.tipo === 'despesa').map((e) => e.valor));
      const liquido = r2(entradas - saidas);
      acumulado = r2(acumulado + liquido);
      const label = periodo === 'semana' ? `Semana ${fmtData(cursor).slice(8, 10)}/${fmtData(cursor).slice(5, 7)}` : `${fmtData(cursor).slice(0, 7)}`;
      linhas.push({ periodo: periodo === 'semana' ? iniS : fmtData(cursor).slice(0, 7), label, entradas, saidas, liquido, acumulado });
      cursor = fim;
    }
    return linhas;
  };

  return {
    saldoBase,
    semanal: agrupar(inicioSemana(new Date()), 'semana'),
    mensal: agrupar(primeiroDiaMes(new Date()), 'mes'),
  };
}

function faturados(v: Row): boolean {
  return ['faturada', 'entregue'].includes(String(v.status));
}

/** Busca a primeira categoria de um tipo (mocks/decorres no Postgres) — ou null. */
async function categoriaPadrao(tipo: 'receita' | 'despesa' | 'investimento', empresaId: number, tx?: Tx): Promise<Row | null> {
  const s = getStore();
  const r = getResource('categorias_financeiras')!;
  const lista = await s.list(r, { page: 1, pageSize: 1, filter: { empresa_id: empresaId, tipo } }, tx);
  return lista.rows[0] ?? null;
}

/** Busca a primeira categoria de uma classe do DRE (ex.: receitas_financeiras). */
async function categoriaPorClasse(classe: string, empresaId: number, tx?: Tx): Promise<Row | null> {
  const s = getStore();
  const r = getResource('categorias_financeiras')!;
  const lista = await s.list(r, { page: 1, pageSize: 1, filter: { empresa_id: empresaId, classificacao_dre: classe } }, tx);
  return lista.rows[0] ?? null;
}

async function lancamentoExistente(tipo: string, refId: number, empresaId: number, tx?: Tx): Promise<Row | null> {
  const s = getStore();
  const r = getResource('lancamentos_financeiros')!;
  const lista = await s.list(r, { page: 1, pageSize: 10, filter: { empresa_id: empresaId, referencia_tipo: tipo, referencia_id: refId } }, tx);
  return lista.rows[0] ?? null;
}

/** Todas as parcelas (lançamentos) de uma origem — base da reconciliação. */
async function parcelasDaOrigem(tipo: string, refId: number, empresaId: number, tx?: Tx): Promise<Row[]> {
  return listarTodos(getResource('lancamentos_financeiros')!, { empresa_id: empresaId, referencia_tipo: tipo, referencia_id: refId }, tx);
}

/** Soma meses à data preservando o dia (31 jan + 1m = 28/29 fev, não 3 mar). */
function addMeses(dataBaseISO: string, meses: number): string {
  const d = new Date(`${dataBaseISO}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) {
    throw new HttpError(422, `A data de vencimento "${dataBaseISO}" não é válida (esperado AAAA-MM-DD).`);
  }
  const dia = d.getUTCDate();
  const alvo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + meses, 1, 12));
  const ultimoDia = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0, 12)).getUTCDate();
  alvo.setUTCDate(Math.min(dia, ultimoDia));
  return alvo.toISOString().slice(0, 10);
}

/**
 * Divide um valor monetário em N parcelas válidas e exatas.
 *
 * Regra canônica do parcelamento (FIN-01):
 *   • N precisa ser inteiro >= 1;
 *   • o total, em centavos, precisa ser > 0;
 *   • o total precisa ser >= N centavos — abaixo disso não existem N parcelas
 *     positivas em centavos (ex.: R$ 0,01 em 3x) e a operação é rejeitada ANTES
 *     de qualquer persistência, em vez de gerar parcela 0/negativa;
 *   • Σ parcelas === total, sem perder centavo: o resíduo vai para a ÚLTIMA
 *     parcela (35,56 ÷ 3 → 1185, 1185, 1186).
 *
 * Toda a aritmética é feita em CENTAVOS INTEIROS; não há float no meio.
 * MemStore e PostgreSQL recebem exatamente os mesmos valores.
 */
export function dividirParcelas(total: number, numeroParcelas: number): number[] {
  return dividirParcelasCentavos(Math.round(Number(total) * 100), numeroParcelas).map((c) => c / 100);
}

/**
 * Núcleo inteiro de `dividirParcelas`: recebe o total JÁ em centavos e devolve
 * o plano em centavos. É a única implementação da regra; `dividirParcelas`
 * apenas converte a entrada e a saída. Todas as validações e a distribuição do
 * resíduo acontecem aqui, sem float.
 */
function dividirParcelasCentavos(totalCentavos: number, numeroParcelas: number): number[] {
  const n = Number(numeroParcelas);
  if (!Number.isInteger(n) || n < 1) {
    throw new HttpError(400, 'O número de parcelas deve ser um inteiro maior ou igual a 1.', { fin_parcelas: 'Informe ao menos 1 parcela' });
  }
  if (!Number.isFinite(totalCentavos) || totalCentavos <= 0) {
    throw new HttpError(400, 'O valor total precisa ser maior que zero para gerar parcelas.', { total: 'Valor inválido' });
  }
  if (totalCentavos < n) {
    throw new HttpError(422, `Não é possível dividir R$ ${(totalCentavos / 100).toFixed(2)} em ${n} parcelas: nenhuma parcela pode ficar zerada. Reduza o número de parcelas ou reajuste o valor.`, { fin_parcelas: 'Parcelas acima do valor da operação' });
  }
  const base = Math.floor(totalCentavos / n);
  const resto = totalCentavos - base * n;
  const parcelas: number[] = [];
  for (let i = 0; i < n; i++) {
    // Últimas `resto` parcelas absorvem o centavo residual — soma sempre exata.
    parcelas.push(base + (i >= n - resto ? 1 : 0));
  }
  return parcelas;
}

/**
 * Converte um valor monetário para CENTAVOS inteiros, rejeitando o que não for
 * um número finito. `null`/`undefined` viram "ausente" (null) para que quem
 * chama decida entre erro e fallback — nunca `0` silencioso.
 */
function centavosDe(valor: unknown): number | null {
  if (valor === undefined || valor === null || valor === '') return null;
  const n = typeof valor === 'number' ? valor : Number(String(valor).trim());
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

/**
 * Número de parcela de um detalhe do documento, na MESMA regra usada pelo
 * materializador: usa `detalhe.parcela` quando é um inteiro dentro de 1..N;
 * caso contrário cai na posição (1-based) do detalhe na lista. Reutilizado na
 * hora de escolher o vencimento do detalhe, para que valor e vencimento venham
 * sempre do mesmo item.
 */
function numeroDeParcelaDoDetalhe(detalhe: Row | undefined, indice: number, n: number): number {
  const bruto = Number(detalhe?.parcela || 0);
  return Number.isInteger(bruto) && bruto >= 1 && bruto <= n ? bruto : indice + 1;
}

/**
 * Materializa o plano de N parcelas em CENTAVOS INTEIROS, respeitando os
 * detalhes do documento (duplicatas da NF-e) quando presentes.
 *
 * Contrato (FIN-01):
 *   • `total` e cada detalhe são convertidos para centavos inteiros UMA vez;
 *   • a soma, o resíduo e a checagem de positividade acontecem só em centavos;
 *   • a conversão para o formato monetário persistido (reais) é a ÚLTIMA etapa;
 *   • Σ parcelas === total, sem perder centavo, e nenhuma parcela <= 0.
 *
 * Detalhes (regra explícita):
 *   • um detalhe por parcela (1..N); fora de ordem é aceito, o `parcela` manda;
 *   • `parcela` ausente/ inválido/fora de 1..N → usa a posição do item na lista;
 *   • detalhe ausente (ou sem `valor`) → usa a divisão canônica daquela parcela;
 *   • valor presente mas não numérico/não finito → rejeitado (422): um número
 *     de documento ilegível não vira centavo por adivinhação;
 *   • valor zero ou negativo → rejeitado (422);
 *   • `parcela` repetida → rejeitado (422): valores conflitantes do documento
 *     não têm como ser escolhidos com segurança;
 *   • a ÚLTIMA parcela é residual: se o documento também a informa, ela precisa
 *     bater com o resíduo — detalhes cuja soma excede OU fica abaixo do total,
 *     inclusive por 1 centavo, são rejeitados (a soma não é reinterpretada);
 *   • nenhuma parcela pode ficar <= 0.
 *
 * Nada é gravado antes desta função retornar: as rejeições são de negócio e
 * valem igualmente para MemStore e PostgreSQL.
 */
function materializarParcelasCentavos(total: number, n: number, detalhes: Row[]): number[] {
  const canonico = dividirParcelasCentavos(total, n);
  if (!detalhes.length) return canonico;

  const informados = new Map<number, number>();
  detalhes.forEach((detalhe, indice) => {
    const numero = numeroDeParcelaDoDetalhe(detalhe, indice, n);
    const temValor = detalhe && detalhe.valor !== undefined && detalhe.valor !== null && detalhe.valor !== '';
    const centavos = centavosDe(detalhe?.valor);
    if (!temValor) return; // detalhe sem valor: usa o canônico daquela parcela
    if (centavos === null) {
      throw new HttpError(422, `A parcela ${numero} do documento tem valor não numérico (${JSON.stringify(detalhe.valor)}).`, { fin_parcelas_detalhes: 'Valor não numérico' });
    }
    if (centavos <= 0) {
      throw new HttpError(422, `A parcela ${numero} do documento tem valor inválido (${Number(detalhe.valor)}): todo valor de parcela precisa ser maior que zero.`, { fin_parcelas_detalhes: 'Parcela inválida' });
    }
    if (informados.has(numero)) {
      throw new HttpError(422, `O documento informa a parcela ${numero} mais de uma vez; valores conflitantes não têm como ser escolhidos com segurança.`, { fin_parcelas_detalhes: 'Parcela duplicada' });
    }
    informados.set(numero, centavos);
  });

  const valores: number[] = [];
  for (let i = 1; i < n; i++) valores.push(informados.get(i) ?? canonico[i - 1]);
  const somaParcial = valores.reduce((a, b) => a + b, 0);
  const residuo = total - somaParcial;
  const ultimaInformada = informados.get(n);
  if (ultimaInformada !== undefined && ultimaInformada !== residuo) {
    throw new HttpError(422, `A soma dos detalhes do documento (R$ ${(ultimaInformada / 100).toFixed(2)} na última parcela) não fecha o total: o resíduo esperado é R$ ${(residuo / 100).toFixed(2)}.`, { fin_parcelas_detalhes: 'Soma não fecha o total' });
  }
  const ultima = ultimaInformada ?? residuo;
  if (ultima <= 0) {
    throw new HttpError(422, `Não é possível dividir R$ ${(total / 100).toFixed(2)} em ${n} parcelas: a última parcela ficaria zerada ou negativa. Revise os valores do documento.`, { fin_parcelas_detalhes: 'Última parcela inválida' });
  }
  valores.push(ultima);
  return valores;
}

/** Converte o plano em centavos para o formato monetário persistido (reais). */
function materializarParcelas(total: number, n: number, detalhes: Row[]): number[] {
  return materializarParcelasCentavos(Math.round(total * 100), n, detalhes).map((c) => c / 100);
}

/**
 * Reconcilia o contas a receber/pagar de uma venda/compra como PARCELA REAL:
 * fin_parcelas = N gera N lançamentos (1/N..N/N) com vencimentos mensais, a
 * última absorvendo os centavos da divisão. Edição do pedido atualiza as
 * parcelas; redução do plano cancela as parcelas excedentes (histórico).
 * Baixas já confirmadas (conciliação/baixa manual) não são revertidas —
 * só o cancelamento/faturamento global do pedido redefine o status.
 */
async function reconciliarParcelasPedido(
  referencia: 'venda' | 'compra',
  after: Row,
  descricaoBase: string,
  dataBase: string,
  tipo: 'receita' | 'despesa',
  categoriaId: number | null,
  actor: { id: number | null; name: string },
  tx: Tx,
  extraObs?: string | null
): Promise<void> {
  const id = Number(after.id);
  const finCancelado = ['cancelado', 'cancelada'].includes(String(after.fin_status)) || ['cancelado', 'cancelada'].includes(String(after.status));
  const finLiquidado = ['recebido', 'pago'].includes(String(after.fin_status));
  const total = Math.max(0, Number(after.total || 0));
  // Regra de negócio do plano de parcelas (explícita e testada):
  //   • ausente / vazio / 0 / negativo / não-finito → 1 parcela (padrão histórico
  //     do produto; a ausência de plano é "à vista", não um erro);
  //   • fracionário → trunca (o campo é inteiro; 3,9 parcelas não existe);
  //   • acima do limite → 60 (teto do produto, aplicado com clamp).
  // A normalização é feita AQUI, de propósito: `dividirParcelas` recebe sempre um
  // inteiro 1..60 já validado e não tem como "consertar" entrada inválida.
  const bruto = Number(after.fin_parcelas || 1);
  const n = Math.max(1, Math.min(60, Number.isFinite(bruto) ? Math.trunc(bruto) : 1));
  // `fin_vencimento` é coluna DATE: o Postgres devolve um objeto `Date`, e
  // `String(date).slice(0,10)` produz "Mon Nov 09" — data inválida que estourava
  // `addMeses` com RangeError e devolvia 500 em qualquer compra/venda com
  // vencimento. `dataISO` já trata os dois formatos.
  const baseVenc = dataISO(after.fin_vencimento) || dataBase;
  const detalhes = Array.isArray(after.fin_parcelas_detalhes) ? after.fin_parcelas_detalhes as Row[] : [];
  const existentes = await parcelasDaOrigem(referencia, id, empresaDe(after), tx);
  const parcelasFinais: { lancamento_id: number; valor: number }[] = [];

  if (total <= 0) {
    // Compra/venda de valor zero NÃO gera conta a pagar/receber: o banco exige
    // valor > 0 (ck_lanc_fin_valor_positivo) e uma parcela de R$ 0 não é uma
    // obrigação financeira — é brinde, amostra ou pedido ainda sem itens.
    // Antes isto estourava o CHECK e o recebimento da compra devolvia 500.
    for (const l of existentes) {
      if (String(l.status) !== 'cancelado') {
        await atualizarLancamento(
          Number(l.id),
          { ...l, status: 'cancelado', observacoes: [String(l.observacoes || ''), `Parcela cancelada em ${hoje()}: ${referencia} #${id} sem valor financeiro`].filter(Boolean).join('\n') },
          actor,
          tx
        );
      }
    }
  } else {
    // FIN-01: plano de parcelas validado (cada parcela > 0, Σ === total) ANTES
    // de gravar qualquer lançamento. Combinações como R$ 0,01 em 3x são
    // rejeitadas aqui — nunca viram parcela 0/negativa no MemStore nem chegam
    // à constraint do PostgreSQL.
    const valores = materializarParcelas(total, n, detalhes);
    for (let i = 1; i <= n; i++) {
      const valor = valores[i - 1];
      // Mesmo item de detalhe (valor + vencimento) usado pelo materializador:
      // `parcela` quando válida, senão a posição do item na lista do documento.
      const idxDetalhe = detalhes.findIndex((item, indice) => numeroDeParcelaDoDetalhe(item, indice, n) === i);
      const detalhe = idxDetalhe >= 0 ? detalhes[idxDetalhe] : undefined;
      const alvo = existentes.find((l) => Number(l.parcela || 1) === i);
      const dados: Row = {
        data: i === 1 || !alvo ? dataBase : dataISO(alvo.data) || dataBase,
        tipo,
        categoria_id: categoriaId,
        conta_id: after.fin_conta_id ?? alvo?.conta_id ?? null,
        descricao: n > 1 ? `${descricaoBase} (${i}/${n})` : descricaoBase,
        valor,
        forma_pagamento: after.fin_forma_pagamento ?? alvo?.forma_pagamento ?? null,
        vencimento: dataISO(detalhe?.vencimento) || addMeses(baseVenc, i - 1),
        parcela: i,
        total_parcelas: n,
        referencia_tipo: referencia,
        referencia_id: id,
        observacoes: alvo?.observacoes ?? extraObs ?? null,
      };
      if (alvo) {
        // Status: cancelamento global zera tudo; liquidação global confirma tudo;
        // fora isso a parcela confirmada por baixa/conciliação é intocável.
        let status = String(alvo.status || 'pendente');
        if (finCancelado) status = 'cancelado';
        else if (finLiquidado) status = 'confirmado';
        else if (status === 'cancelado') status = 'pendente';
        await atualizarLancamento(Number(alvo.id), { ...alvo, ...dados, status }, actor, tx);
        parcelasFinais.push({ lancamento_id: Number(alvo.id), valor });
      } else {
        const status = finCancelado ? 'cancelado' : finLiquidado ? 'confirmado' : 'pendente';
        const criado = await criarLancamento({ ...dados, status, taxa_pct: 0, valor_liquido: valor, empresa_id: empresaDe(after) }, actor, tx);
        parcelasFinais.push({ lancamento_id: Number(criado.id), valor });
      }
    }
  }
  // Parcelas excedentes (plano encolheu): cancelamento preserva a trilha.
  for (const l of existentes) {
    if (Number(l.parcela || 1) > n && String(l.status) !== 'cancelado') {
      await atualizarLancamento(Number(l.id), { ...l, status: 'cancelado', observacoes: [String(l.observacoes || ''), `Parcela cancelada: plano reduzido para ${n}x em ${hoje()}`].filter(Boolean).join('\n') }, actor, tx);
    }
  }

  // COMISSÕES (P2 §5) — efetivadas conforme RECEBIMENTO, nunca pelo pedido:
  //   • liquidação global (venda recebida no balcão/PDV ou marcada recebida)
  //     efetiva a comissão proporcional a cada parcela confirmada;
  //   • cancelamento estorna o que já foi efetivado.
  // Idempotente: uma efetivação por (venda, lançamento) + saldo limitado pela
  // apuração congelada no faturamento (ver comissoes.ts).
  if (referencia === 'venda') {
    if (finCancelado) {
      await estornarComissoesDaVenda(after, actor, `Venda #${id} cancelada`, tx);
    } else if (finLiquidado && after.representante_id && Number(after.comissao_valor || 0) > 0) {
      for (const p of parcelasFinais) {
        await registrarComissaoPorRecebimento(after, p.lancamento_id, p.valor, 'liquidacao', actor, tx);
      }
    }
  }
}


/**
 * Líquido que realmente movimenta a conta: bruto − taxa da operadora
 * (Mercado Pago, cartão...). Sem taxa, líquido = bruto.
 */
export function calcularLiquido(valor: number, taxaPct: number): number {
  const v = Number(valor || 0);
  const t = Number(taxaPct || 0);
  if (!(t > 0)) return r2(v);
  return r2(v - (v * t) / 100);
}

/** Líquido de um lançamento já salvo (histórico sem taxa usa o bruto). */
function liquidoDe(l: Row): number {
  const liq = Number(l.valor_liquido);
  return Number.isFinite(liq) && liq > 0 ? liq : Number(l.valor || 0);
}

/** Transferências são neutras no DRE: o dinheiro só mudou de conta. */
function ehTransferencia(l: Row): boolean {
  return String(l.referencia_tipo || '') === 'transferencia';
}

/**
 * Garante taxa_pct e valor_liquido coerentes no payload de um lançamento.
 * Chamado pelos ganchos de criação/edição (services.ts) e pelo POST manual.
 * Se o usuário informou valor_liquido explicitamente (ajuste de centavos),
 * respeita; senão calcula bruto − taxa. Líquido nunca passa do bruto.
 */
export function hookTaxaLancamento(data: Row, before?: Row | null): void {
  const valor = Number(data.valor ?? before?.valor ?? 0);
  const taxa = Math.min(99.99, Math.max(0, Number(data.taxa_pct ?? before?.taxa_pct ?? 0)));
  data.taxa_pct = r2(taxa);
  if (data.valor_liquido === undefined || data.valor_liquido === null || data.valor_liquido === '') {
    data.valor_liquido = calcularLiquido(valor, taxa);
  } else {
    const liq = Number(data.valor_liquido);
    if (!Number.isFinite(liq) || liq < 0) data.valor_liquido = calcularLiquido(valor, taxa);
    else if (liq > valor) data.valor_liquido = r2(valor);
  }
}

async function criarLancamento(data: Row, actor: { id: number | null; name: string }, tx: Tx): Promise<Row> {
  const s = getStore();
  const r = getResource('lancamentos_financeiros')!;
  // P2-04: o banco exige valor > 0 (ck_lanc_fin_valor_positivo). Os ganchos
  // automáticos (aporte, recorrência, transferência, baixa) inserem direto no
  // store, sem passar pelo validatePayload — sem esta guarda o MemStore aceitaria
  // uma parcela de R$ 0 que o PostgreSQL recusa (23514), quebrando a paridade.
  const valor = Number(data.valor ?? 0);
  if (!Number.isFinite(valor) || valor <= 0) {
    throw new HttpError(400, 'Informe um valor maior que zero.', { valor: 'Valor inválido' });
  }
  if (data.empresa_id === undefined || data.empresa_id === null) data.empresa_id = EMPRESA_PADRAO;
  const row = await s.insert(r, data, tx);
  await s.audit(
    {
      usuario_id: actor.id || null,
      usuario: actor.name,
      acao: 'criar',
      recurso: r.key,
      registro_id: Number(row.id),
      descricao: `Lançamento financeiro criado — ${data.descricao} (${data.tipo})`,
      empresa_id: empresaDoRegistroAudit(r, row, actor),
      dados: { tipo: data.tipo, valor: data.valor, referencia_tipo: data.referencia_tipo, referencia_id: data.referencia_id },
    },
    tx
  );
  return row;
}

async function atualizarLancamento(id: number, data: Row, actor: { id: number | null; name: string }, tx: Tx): Promise<Row> {
  const s = getStore();
  const r = getResource('lancamentos_financeiros')!;
  const updated = await s.update(r, id, data, tx);
  if (updated) {
    await s.audit(
      {
        usuario_id: actor.id || null,
        usuario: actor.name,
        acao: 'editar',
        recurso: r.key,
        registro_id: id,
        descricao: `Lançamento financeiro atualizado — ${data.descricao || ''}`,
        empresa_id: empresaDoRegistroAudit(r, updated, actor),
        dados: data,
      },
      tx
    );
  }
  return updated ?? data;
}

/**
 * Sincroniza o contas a receber de uma VENDA como parcelas reais.
 * Chamado dentro da transação do pedido (services.ts).
 */
export async function syncLancamentoVenda(
  before: Row | null,
  after: Row,
  data: Record<string, unknown>,
  actor: { id: number | null; name: string },
  tx: Tx
): Promise<void> {
  const id = Number(after.id);
  const s = getStore();
  const cliente = after.cliente_id ? await s.findOneWhere(getResource('clientes')!, { id: Number(after.cliente_id), empresa_id: empresaDe(after) }, tx) : null;
  const descricao = `Venda #${id} — ${cliente ? labelOf(getResource('clientes')!, cliente) : ''}`;
  const tinha = await lancamentoExistente('venda', id, empresaDe(after), tx);
  if (!tinha && !faturados(after)) return;

  const cat = await categoriaPadrao('receita', empresaDe(after), tx);
  await reconciliarParcelasPedido(
    'venda',
    after,
    descricao,
    dataISO(after.faturada_em) || dataISO(after.data) || hoje(),
    'receita',
    cat?.id ?? null,
    actor,
    tx,
    `Canal: ${String(after.canal_venda || 'balcao')}`
  );
}

/**
 * Sincroniza o contas a pagar de uma COMPRA como parcelas reais.
 */
export async function syncLancamentoCompra(
  before: Row | null,
  after: Row,
  data: Record<string, unknown>,
  actor: { id: number | null; name: string },
  tx: Tx
): Promise<void> {
  const id = Number(after.id);
  const s = getStore();
  const fornecedor = after.fornecedor_id ? await s.findOneWhere(getResource('fornecedores')!, { id: Number(after.fornecedor_id), empresa_id: empresaDe(after) }, tx) : null;
  const descricao = `Compra #${id} — ${fornecedor ? labelOf(getResource('fornecedores')!, fornecedor) : ''}`;
  const tinha = await lancamentoExistente('compra', id, empresaDe(after), tx);
  if (!tinha && String(after.status) !== 'recebido') return;

  const cat = await categoriaPadrao('despesa', empresaDe(after), tx);
  await reconciliarParcelasPedido('compra', after, descricao, dataISO(after.recebida_em) || dataISO(after.data) || hoje(), 'despesa', cat?.id ?? null, actor, tx, null);
}

/**
 * Sincroniza o lançamento de um APORTE (investidor/sócio).
 * Chamado na criação/edição de aportes em services.ts.
 */
export async function syncAporte(
  before: Row | null,
  after: Row,
  actor: { id: number | null; name: string },
  tx: Tx
): Promise<void> {
  const id = Number(after.id);
  const s = getStore();
  const investidor = after.investidor_id ? await s.findOneWhere(getResource('investidores')!, { id: Number(after.investidor_id), empresa_id: empresaDe(after) }, tx) : null;
  const descricao = `Aporte #${id} — ${investidor ? labelOf(getResource('investidores')!, investidor) : ''}`;
  const referencia = 'aporte';
  const existente = await lancamentoExistente(referencia, id, empresaDe(after), tx);

  if (existente) {
    const status = after.status === 'confirmado' ? 'confirmado' : after.status === 'estornado' ? 'cancelado' : 'pendente';
    const mudou =
      Number(existente.valor) !== Number(after.valor || 0) ||
      String(existente.status) !== status ||
      Number(existente.conta_id || 0) !== Number(after.conta_id || 0) ||
      String(existente.descricao || '') !== descricao;
    if (mudou) {
      await atualizarLancamento(
        Number(existente.id),
        { ...existente, valor: Number(after.valor || 0), status, conta_id: after.conta_id ?? existente.conta_id ?? null, forma_pagamento: after.forma_pagamento ?? existente.forma_pagamento ?? null, descricao, referencia_id: id },
        actor,
        tx
      );
    }
    return;
  }

  if (String(after.status) !== 'confirmado') return;
  const cat = await categoriaPadrao('investimento', empresaDe(after), tx);
  const lanc = await criarLancamento(
    {
      empresa_id: empresaDe(after),
      data: dataISO(after.data) || hoje(),
      tipo: 'investimento',
      categoria_id: cat?.id ?? null,
      conta_id: after.conta_id ?? null,
      descricao,
      valor: Number(after.valor || 0),
      forma_pagamento: after.forma_pagamento ?? null,
      status: 'confirmado',
      referencia_tipo: referencia,
      referencia_id: id,
    },
    actor,
    tx
  );
  await s.update(getResource('aportes')!, id, { fin_lancamento_id: Number(lanc.id) }, tx);
}

/**
 * Sincroniza o PAR ESPELHO de uma TRANSFERÊNCIA entre contas:
 *   • conta de origem  → lançamento DESPESA (referencia_tipo 'transferencia')
 *   • conta de destino → lançamento RECEITA (mesmo vínculo)
 * O resumo financeiro exclui esses pares do DRE e de receitas/despesas —
 * eles só mudam o dinheiro de lugar. Cancelar a transferência cancela o par;
 * o histórico nunca é apagado. Chamado pelos ganchos de services.ts.
 */
export async function syncTransferencia(before: Row | null, after: Row, actor: { id: number | null; name: string }, tx: Tx): Promise<void> {
  const s = getStore();
  const id = Number(after.id);
  const rLanc = getResource('lancamentos_financeiros')!;
  const rContas = getResource('contas_financeiras')!;
  const origemId = Number(after.conta_origem_id || 0);
  const destinoId = Number(after.conta_destino_id || 0);
  if (!origemId || !destinoId) throw new HttpError(400, 'Informe as contas de origem e de destino.');
  if (origemId === destinoId) throw new HttpError(400, 'Origem e destino precisam ser contas diferentes.', { conta_destino_id: 'Escolha outra conta' });
  const valor = Number(after.valor || 0);
  if (!Number.isFinite(valor) || valor <= 0) throw new HttpError(400, 'Informe um valor maior que zero.', { valor: 'Valor inválido' });

  const data = dataISO(after.data) || hoje();
  const status = String(after.status) === 'cancelado' ? 'cancelado' : 'confirmado';
  const nomeConta = async (cid: number) => {
    const c = await s.findOneWhere(rContas, { id: cid, empresa_id: empresaDe(after) }, tx);
    if (!c) throw new HttpError(409, 'Conta da transferência não pertence à empresa ou não existe.');
    return String(c.nome || `Conta #${cid}`);
  };
  const [nomeOrigem, nomeDestino] = [await nomeConta(origemId), await nomeConta(destinoId)];
  const descBase = String(after.descricao || '').trim() || `Transferência #${id} — ${nomeOrigem} → ${nomeDestino}`;

  let saidaId = after.lancamento_saida_id ? Number(after.lancamento_saida_id) : null;
  let entradaId = after.lancamento_entrada_id ? Number(after.lancamento_entrada_id) : null;

  const dadosSaida: Row = {
    empresa_id: empresaDe(after),
    data,
    tipo: 'despesa',
    categoria_id: null,
    centro_custo_id: null,
    conta_id: origemId,
    descricao: `${descBase} · saída → ${nomeDestino}`,
    valor: r2(valor),
    taxa_pct: 0,
    valor_liquido: r2(valor),
    forma_pagamento: 'transferencia',
    status,
    vencimento: data,
    parcela: 1,
    total_parcelas: 1,
    referencia_tipo: 'transferencia',
    referencia_id: id,
    observacoes: `Espelho automático da transferência #${id}. Neutra no DRE.`,
  };
  const dadosEntrada: Row = { ...dadosSaida, tipo: 'receita', conta_id: destinoId, descricao: `${descBase} · entrada ⇐ ${nomeOrigem}` };

  if (saidaId) {
    const atual = await s.findOneWhere(rLanc, { id: saidaId, empresa_id: empresaDe(after) }, tx);
    if (!atual) throw new HttpError(409, 'Lançamento de saída da transferência inválido para esta empresa.');
    if (atual) await atualizarLancamento(saidaId, { ...atual, ...dadosSaida }, actor, tx);
    else saidaId = null;
  }
  if (!saidaId) {
    const saida = await criarLancamento(dadosSaida, actor, tx);
    saidaId = Number(saida.id);
  }
  if (entradaId) {
    const atual = await s.findOneWhere(rLanc, { id: entradaId, empresa_id: empresaDe(after) }, tx);
    if (!atual) throw new HttpError(409, 'Lançamento de entrada da transferência inválido para esta empresa.');
    if (atual) await atualizarLancamento(entradaId, { ...atual, ...dadosEntrada }, actor, tx);
    else entradaId = null;
  }
  if (!entradaId) {
    const entrada = await criarLancamento(dadosEntrada, actor, tx);
    entradaId = Number(entrada.id);
  }

  if (Number(after.lancamento_saida_id || 0) !== saidaId || Number(after.lancamento_entrada_id || 0) !== entradaId) {
    await s.update(getResource('transferencias_financeiras')!, id, { lancamento_saida_id: saidaId, lancamento_entrada_id: entradaId }, tx);
  }
}

// ----------------------------------------------------------------------------
// Painel financeiro (fluxo de caixa + DRE simplificada + contas a pagar/receber)
// ----------------------------------------------------------------------------

export async function resumoFinanceiro(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('lancamentos_financeiros')!, actor, 'read');
  checkAccess(getResource('vendas')!, actor, 'read');
  checkAccess(getResource('compras')!, actor, 'read');
  checkAccess(getResource('aportes')!, actor, 'read');
  checkAccess(getResource('contas_financeiras')!, actor, 'read');
  // MULTIEMPRESA (P2 §16): o resumo é do ESCOPO do ator. O id da empresa não
  // vem do cliente; o filtro é imposto pelo servidor em cada listagem.
  const escopo = escopoDoAtor(actor as unknown as AuthUser);
  const filtroDe = (key: string, extra?: Record<string, unknown>) =>
    aplicarFiltroEmpresa(getResource(key)!, extra, escopo);

  const s = getStore();
  // Um snapshot consistente e leitura integral: limites da API não podem
  // truncar silenciosamente somas e saldos financeiros.
  const [lancR, vendasR, comprasR, aportesR, contasR, categoriasR, clientesR, fornecedoresR, recorrenciasR, centrosR] =
    await s.transaction(async (tx) => {
      const ler = async (key: string, extra?: Record<string, unknown>, sort?: string, dir?: 'asc' | 'desc') =>
        ({ rows: await listarTodos(getResource(key)!, filtroDe(key, extra) || {}, tx, { sort, dir }) });
      // O PoolClient do snapshot não suporta consultas simultâneas.
      return [
        await ler('lancamentos_financeiros', undefined, 'data', 'desc'), await ler('vendas'), await ler('compras'), await ler('aportes'),
        await ler('contas_financeiras'), await ler('categorias_financeiras'), await ler('clientes'), await ler('fornecedores'),
        await ler('recorrencias_financeiras', { status: 'ativo' }), await ler('centros_custo'),
      ];
    }, { isolation: 'repeatable read' });

  const mes = new Date().toISOString().slice(0, 7);
  const catPorId = new Map<number, Row>(categoriasR.rows.map((c) => [Number(c.id), c]));
  const nomeCat = (id: unknown) => {
    const c = catPorId.get(Number(id || 0));
    return c ? String(c.nome || 'Sem categoria') : 'Sem categoria';
  };
  const classeCat = (l: Row): string => {
    const c = catPorId.get(Number(l.categoria_id || 0));
    if (c?.classificacao_dre) return String(c.classificacao_dre);
    const tipo = String(l.tipo || '');
    return tipo === 'receita' ? 'receita' : tipo === 'investimento' ? 'investimento' : 'despesas_operacionais';
  };
  const contaPorId = new Map<number, Row>(contasR.rows.map((c) => [Number(c.id), c]));
  const nomeConta = (id: unknown) => {
    const c = contaPorId.get(Number(id || 0));
    return c ? String(c.nome || '—') : '—';
  };

  // IMPORTAÇÃO CONTÁBIL (0059): as partidas dobradas do contador vivem no MESMO
  // livro, mas NÃO são movimento de caixa — a receita/despesa já entrou pelo
  // documento de origem (venda/compra). Somá-las aqui contaria duas vezes.
  // Elas continuam visíveis no balancete, que é onde elas pertencem.
  const ehImportacaoContabil = (l: Row) => String(l.documento_origem_recurso || '') === 'fin_importacoes_contabeis';
  const contabilIgnorado = lancR.rows.filter(ehImportacaoContabil);
  const doCaixa = lancR.rows.filter((l) => !ehImportacaoContabil(l));
  const confirmados = doCaixa.filter((l) => String(l.status) === 'confirmado');
  // Resultado ignora transferências: elas só mudam o dinheiro de conta.
  const operacionais = confirmados.filter((l) => !ehTransferencia(l));
  const pendentesOper = doCaixa.filter((l) => String(l.status) === 'pendente' && !ehTransferencia(l));
  // Caixa usa a data registrada da baixa; legados sem evidência preservam
  // o comportamento histórico com a data original, sem backfill presumido.
  const dataCaixa = (l: Row) => dataISO(l.data_baixa) || dataISO(l.data) || '';
  const doMes = (l: Row) => dataCaixa(l).slice(0, 7) === mes;

  // Saldo por conta = saldo inicial + entradas (líquidas, já sem taxa) − saídas.
  // "Previsto" soma o que está pendente (bruto) — a visão do caixa futuro.
  const saldoContas = contasR.rows.map((conta) => {
    const cid = Number(conta.id);
    let valor = Number(conta.saldo_inicial || 0);
    for (const l of confirmados) {
      if (Number(l.conta_id || 0) !== cid) continue;
      const entrada = ['receita', 'investimento'].includes(String(l.tipo));
      valor += entrada ? liquidoDe(l) : -Number(l.valor || 0);
    }
    let previsto = valor;
    for (const l of pendentesOper) {
      if (Number(l.conta_id || 0) !== cid) continue;
      const entrada = ['receita', 'investimento'].includes(String(l.tipo));
      previsto += entrada ? liquidoDe(l) : -Number(l.valor || 0);
    }
    return { conta_id: cid, nome: nomeConta(cid), tipo: String(conta.tipo || 'caixa'), saldo: r2(valor), previsto: r2(previsto) };
  });
  const saldoContasTotal = somaMoeda(saldoContas.map((c) => c.saldo));

  const receitasMes = somaMoeda(operacionais.filter((l) => doMes(l) && l.tipo === 'receita').map((l) => liquidoDe(l)));
  const despesasMes = somaMoeda(operacionais.filter((l) => doMes(l) && l.tipo === 'despesa').map((l) => Number(l.valor || 0)));
  const investimentosMes = somaMoeda(operacionais.filter((l) => doMes(l) && l.tipo === 'investimento').map((l) => liquidoDe(l)));
  const taxasMes = somaMoeda(operacionais.filter((l) => doMes(l) && ['receita', 'investimento'].includes(String(l.tipo))).map((l) => r2(Number(l.valor || 0) - liquidoDe(l))));
  const resultadoOperacionalMes = r2(receitasMes - despesasMes);
  const resultadoCaixaMes = r2(resultadoOperacionalMes + investimentosMes);

  // DRE gerencial do mês — classificado pela categoria do lançamento.
  // Receita aqui é BRUTA; a taxa da operadora aparece em linha própria.
  const dre = { receita: 0, cmv: 0, mao_obra: 0, despesas_operacionais: 0, despesas_financeiras: 0, receitas_financeiras: 0, impostos: 0, investimentos: 0, taxas_operadoras: 0 };
  for (const l of operacionais) {
    if (!doMes(l)) continue;
    const classe = classeCat(l);
    const valor = Number(l.valor || 0);
    if (classe === 'receita') dre.receita += valor;
    else if (classe === 'cmv') dre.cmv += valor;
    else if (classe === 'mao_obra') dre.mao_obra += valor;
    else if (classe === 'despesas_financeiras') dre.despesas_financeiras += valor;
    else if (classe === 'receitas_financeiras') dre.receitas_financeiras += valor;
    else if (classe === 'impostos') dre.impostos += valor;
    else if (classe === 'investimento') dre.investimentos += valor;
    else dre.despesas_operacionais += valor;
  }
  dre.taxas_operadoras = taxasMes;
  dre.receita = r2(dre.receita);
  dre.cmv = r2(dre.cmv);
  dre.mao_obra = r2(dre.mao_obra);
  dre.despesas_operacionais = r2(dre.despesas_operacionais);
  dre.despesas_financeiras = r2(dre.despesas_financeiras);
  dre.receitas_financeiras = r2(dre.receitas_financeiras);
  dre.impostos = r2(dre.impostos);
  dre.investimentos = r2(dre.investimentos);
  const lucroBruto = r2(dre.receita - dre.cmv);
  const resultadoOperacional = r2(lucroBruto - dre.mao_obra - dre.despesas_operacionais - dre.impostos);
  const resultadoFinanceiro = r2(resultadoOperacional - dre.despesas_financeiras - dre.taxas_operadoras + dre.receitas_financeiras);
  const resultadoGeral = r2(resultadoFinanceiro + dre.investimentos);

  // Contas a receber/pagar em aberto = lançamentos PENDENTES do livro financeiro
  // (vendas faturadas, compras recebidas, recorrências, lançamentos manuais).
  const clienteNome = new Map(clientesR.rows.map((c) => [Number(c.id), labelOf(getResource('clientes')!, c)]));
  const fornecedorNome = new Map(fornecedoresR.rows.map((c) => [Number(c.id), labelOf(getResource('fornecedores')!, c)]));
  const nomeRef = (l: Row): string => {
    const tipo = String(l.referencia_tipo || '');
    const id = Number(l.referencia_id || 0);
    if (tipo === 'venda') return clienteNome.get(id) || `#${id}`;
    if (tipo === 'compra') return fornecedorNome.get(id) || `#${id}`;
    return String(l.descricao || 'Conta em aberto');
  };
  const vencidas = (d: unknown) => {
    const s = dataISO(d);
    if (!s) return false;
    return s < hoje();
  };
  const somaVencidas = (lista: { vencimento: unknown; valor: number }[]) => somaMoeda(lista.filter((l) => vencidas(l.vencimento)).map((l) => l.valor));

  const pendentesReceber = pendentesOper.filter((l) => String(l.tipo) === 'receita');
  const pendentesPagar = pendentesOper.filter((l) => String(l.tipo) === 'despesa');

  const aReceberLista = pendentesReceber
    .map((l) => ({
      id: Number(l.id),
      tipo: String(l.referencia_tipo || 'outro'),
      nome: nomeRef(l),
      valor: Number(l.valor || 0),
      vencimento: dataISO(l.vencimento || l.data) || null,
      parcelas: Number(l.parcela || 1),
      total_parcelas: Number(l.total_parcelas || 1),
      status: String(l.status || 'pendente'),
      referencia_tipo: String(l.referencia_tipo || 'outro'),
      referencia_id: Number(l.referencia_id || l.id),
    }))
    .sort((a, b) => (a.vencimento || '9999').localeCompare(b.vencimento || '9999'));

  const aPagarLista = pendentesPagar
    .map((l) => ({
      id: Number(l.id),
      tipo: String(l.referencia_tipo || 'outro'),
      nome: nomeRef(l),
      valor: Number(l.valor || 0),
      vencimento: dataISO(l.vencimento || l.data) || null,
      parcelas: Number(l.parcela || 1),
      total_parcelas: Number(l.total_parcelas || 1),
      status: String(l.status || 'pendente'),
      referencia_tipo: String(l.referencia_tipo || 'outro'),
      referencia_id: Number(l.referencia_id || l.id),
    }))
    .sort((a, b) => (a.vencimento || '9999').localeCompare(b.vencimento || '9999'));

  const aReceber = somaMoeda(aReceberLista.map((l) => l.valor));
  const aPagar = somaMoeda(aPagarLista.map((l) => l.valor));

  // Aging do contas a receber: quanto está vencido e há quanto tempo, por faixa.
  // Sem vencimento registrado entra como "a vencer" (conservador).
  const hojeMs = Date.parse(hoje());
  const agingFaixas = { a_vencer: 0, vencido_1_30: 0, vencido_31_60: 0, vencido_61_90: 0, vencido_90_mais: 0 };
  const agingCliente = new Map<string, { nome: string; total: number; vencido: number }>();
  for (const l of aReceberLista) {
    const atraso = l.vencimento ? Math.floor((hojeMs - Date.parse(String(l.vencimento))) / 86400000) : 0;
    if (atraso <= 0) agingFaixas.a_vencer = r2(agingFaixas.a_vencer + l.valor);
    else if (atraso <= 30) agingFaixas.vencido_1_30 = r2(agingFaixas.vencido_1_30 + l.valor);
    else if (atraso <= 60) agingFaixas.vencido_31_60 = r2(agingFaixas.vencido_31_60 + l.valor);
    else if (atraso <= 90) agingFaixas.vencido_61_90 = r2(agingFaixas.vencido_61_90 + l.valor);
    else agingFaixas.vencido_90_mais = r2(agingFaixas.vencido_90_mais + l.valor);
    const cli = agingCliente.get(l.nome) || { nome: l.nome, total: 0, vencido: 0 };
    cli.total = r2(cli.total + l.valor);
    if (atraso > 0) cli.vencido = r2(cli.vencido + l.valor);
    agingCliente.set(l.nome, cli);
  }
  const agingReceber = {
    faixas: agingFaixas,
    clientes: [...agingCliente.values()].sort((a, b) => b.total - a.total).slice(0, 8),
  };

  const emJanela = (d: unknown, dias: number) => {
    const s = dataISO(d);
    if (!s) return true; // sem vencimento — conta como próximo
    const hojeS = hoje();
    const limite = new Date();
    limite.setDate(limite.getDate() + dias);
    return s >= hojeS && s <= limite.toISOString().slice(0, 10);
  };

  const aReceber30 = somaMoeda(aReceberLista.filter((l) => emJanela(l.vencimento, 30)).map((l) => l.valor));
  const aPagar30 = somaMoeda(aPagarLista.filter((l) => emJanela(l.vencimento, 30)).map((l) => l.valor));
  const aReceberVencidas = somaVencidas(aReceberLista);
  const aPagarVencidas = somaVencidas(aPagarLista);

  const recorrencias = recorrenciasR.rows.map((r) => ({
    id: Number(r.id),
    descricao: String(r.descricao || ''),
    tipo: String(r.tipo || 'despesa'),
    categoria: nomeCat(r.categoria_id),
    conta: nomeConta(r.conta_id),
    valor: Number(r.valor || 0),
    forma_pagamento: r.forma_pagamento || null,
    frequencia: String(r.frequencia || 'mensal'),
    dia: Number(r.dia || 1),
    proxima_geracao: dataISO(r.proxima_geracao) || null,
    status: String(r.status || 'ativo'),
  }));

  const saldoBase = saldoContasTotal;
  const fluxoProjetado = montarFluxoProjetado(doCaixa, recorrenciasR.rows, saldoBase);

  // Semáforo de caixa: pior acumulado das próximas 12 semanas de projeção.
  // vermelho = caixa negativa; amarelo = queda de mais de 30% do saldo atual.
  const acumulados = fluxoProjetado.semanal.map((s2) => s2.acumulado);
  const minAcumulado = acumulados.length ? Math.min(...acumulados) : saldoBase;
  const semanaMin = fluxoProjetado.semanal.find((s2) => s2.acumulado === minAcumulado);
  const semaforo = {
    status: minAcumulado < 0 ? 'vermelho' : minAcumulado < saldoBase * 0.7 ? 'amarelo' : 'verde',
    minAcumulado: r2(minAcumulado),
    periodo: semanaMin ? semanaMin.label : null,
  };

  // Comparativo mensal: últimos 6 meses de operação confirmada (líquido).
  const serieMensal: { mes: string; label: string; receita: number; despesa: number; investimento: number; resultado: number }[] = [];
  for (let k = 5; k >= 0; k--) {
    const alvo = primeiroDiaMes(new Date());
    alvo.setUTCMonth(alvo.getUTCMonth() - k);
    const chave = alvo.toISOString().slice(0, 7);
    const doMesK = operacionais.filter((l) => dataCaixa(l).slice(0, 7) === chave);
    const rec = somaMoeda(doMesK.filter((l) => l.tipo === 'receita').map((l) => liquidoDe(l)));
    const desp = somaMoeda(doMesK.filter((l) => l.tipo === 'despesa').map((l) => Number(l.valor || 0)));
    const inv = somaMoeda(doMesK.filter((l) => l.tipo === 'investimento').map((l) => liquidoDe(l)));
    serieMensal.push({ mes: chave, label: `${chave.slice(5, 7)}/${chave.slice(2, 4)}`, receita: rec, despesa: desp, investimento: inv, resultado: r2(rec - desp) });
  }

  const porCategoria = new Map<string, { categoria: string; receita: number; despesa: number; investimento: number }>();
  for (const l of operacionais) {
    const nome = nomeCat(l.categoria_id);
    const item = porCategoria.get(nome) || { categoria: nome, receita: 0, despesa: 0, investimento: 0 };
    if (l.tipo === 'receita') item.receita = r2(item.receita + Number(l.valor || 0));
    if (l.tipo === 'despesa') item.despesa = r2(item.despesa + Number(l.valor || 0));
    if (l.tipo === 'investimento') item.investimento = r2(item.investimento + Number(l.valor || 0));
    porCategoria.set(nome, item);
  }
  const categorias = [...porCategoria.values()].sort((a, b) => b.despesa + b.receita + b.investimento - (a.despesa + a.receita + a.investimento));

  // Resultado por centro de custo (mês): o raio-x Loja × Produção × Adm.
  const ccPorId = new Map<number, Row>(centrosR.rows.map((c) => [Number(c.id), c]));
  const porCentro = new Map<string, { centro: string; receita: number; despesa: number; investimento: number }>();
  for (const l of operacionais) {
    if (!doMes(l)) continue;
    const cc = ccPorId.get(Number(l.centro_custo_id || 0));
    const nome = cc ? String(cc.nome || 'Sem centro de custo') : 'Sem centro de custo';
    const item = porCentro.get(nome) || { centro: nome, receita: 0, despesa: 0, investimento: 0 };
    if (l.tipo === 'receita') item.receita = r2(item.receita + liquidoDe(l));
    if (l.tipo === 'despesa') item.despesa = r2(item.despesa + Number(l.valor || 0));
    if (l.tipo === 'investimento') item.investimento = r2(item.investimento + liquidoDe(l));
    porCentro.set(nome, item);
  }
  const porCentroCusto = [...porCentro.values()].sort((a, b) => b.despesa + b.receita - (a.despesa + a.receita));

  const porCanal = [
    { canal: 'balcao', valor: 0 },
    { canal: 'representante', valor: 0 },
    { canal: 'whatsapp', valor: 0 },
    { canal: 'site_varejo', valor: 0 },
    { canal: 'site_atacado', valor: 0 },
    { canal: 'marketplace', valor: 0 },
  ];
  for (const v of vendasR.rows) {
    if (!faturados(v) || !doMes(v)) continue;
    const item = porCanal.find((p) => p.canal === String(v.canal_venda || 'balcao'));
    if (item) item.valor = r2(item.valor + Number(v.total || 0));
  }

  const recentes = [...doCaixa].sort((a, b) => dataCaixa(b).localeCompare(dataCaixa(a)) || Number(b.id) - Number(a.id)).slice(0, 24).map((l) => ({
    id: Number(l.id),
    data: dataCaixa(l),
    tipo: String(l.tipo || ''),
    descricao: String(l.descricao || ''),
    status: String(l.status || ''),
    valor: Number(l.valor || 0),
    categoria: nomeCat(l.categoria_id),
    conta: nomeConta(l.conta_id),
    vencimento: dataISO(l.vencimento) || null,
    parcela: Number(l.parcela || 1),
    total_parcelas: Number(l.total_parcelas || 1),
    referencia_tipo: l.referencia_tipo || null,
    referencia_id: l.referencia_id || null,
    atrasado: l.status !== 'confirmado' && l.status !== 'cancelado' && vencidas(l.vencimento),
  }));

  res.json({
    mes,
    saldoContas,
    saldoContasTotal,
    receitasMes,
    despesasMes,
    investimentosMes,
    taxasMes,
    semaforo,
    serieMensal,
    resultadoOperacionalMes,
    resultadoCaixaMes,
    aReceber,
    aPagar,
    aReceber30,
    aPagar30,
    aReceberVencidas,
    aPagarVencidas,
    aReceberLista,
    aPagarLista,
    agingReceber,
    categorias,
    porCentroCusto,
    vendasPorCanal: porCanal.filter((p) => p.valor > 0),
    dre,
    lucroBruto,
    resultadoOperacional,
    resultadoFinanceiro,
    resultadoGeral,
    recorrencias,
    fluxoProjetado,
    recentes,
    // Transparência: quantas partidas de importação contábil foram deixadas de
    // fora do caixa (elas contam no balancete, não no fluxo).
    contabil_ignorado: {
      partidas: contabilIgnorado.length,
      valor: r2(contabilIgnorado.reduce((a, l) => a + Number(l.valor || 0), 0)),
      motivo: 'Partidas de importação contábil (0059) são competência, não caixa — contam no balancete.',
    },
    contasTotal: contasR.rows.filter((c) => c.ativo !== false).length,
    aportesTotal: aportesR.rows.filter((a) => String(a.status) === 'confirmado').reduce((s, a) => s + Number(a.valor || 0), 0),
  });
}

// ----------------------------------------------------------------------------
// RECORRÊNCIAS — despesas/receitas fixas (aluguel, energia, folha, facção...)
// ----------------------------------------------------------------------------

function calcularProximaGeracao(r: Row, base?: Date): string {
  const frequencia = String(r.frequencia || 'mensal');
  const dia = Math.min(31, Math.max(1, Number(r.dia || 1)));
  const data = base || new Date();
  if (frequencia === 'semanal') {
    const inicio = new Date(Date.UTC(data.getUTCFullYear(), data.getUTCMonth(), data.getUTCDate(), 12));
    if (base) inicio.setUTCDate(inicio.getUTCDate() + 7);
    else {
      const alvo = dia > 7 ? 1 : dia;
      const atual = (inicio.getUTCDay() + 6) % 7 + 1;
      inicio.setUTCDate(inicio.getUTCDate() + ((alvo - atual + 7) % 7));
    }
    return inicio.toISOString().slice(0, 10);
  }
  const ano = data.getUTCFullYear() + (frequencia === 'anual' ? 1 : 0);
  const mes = data.getUTCMonth() + (frequencia === 'anual' ? 0 : 1);
  const ultimoDia = new Date(Date.UTC(ano, mes + 1, 0, 12)).getUTCDate();
  return new Date(Date.UTC(ano, mes, Math.min(ultimoDia, dia), 12)).toISOString().slice(0, 10);
}

/**
 * Gera lançamentos das recorrências vencidas (chamado manual ou pelo cron).
 * Com escopo, processa só a empresa do ator (botão na tela); sem escopo
 * (cron), percorre todas as empresas — cada lançamento nasce na empresa da
 * própria recorrência.
 */
export async function processarRecorrencias(actor: { id: number | null; name: string }, escopo?: EscopoEmpresa): Promise<{ gerados: number; descricoes: string[] }> {
  const s = getStore();
  const r = getResource('recorrencias_financeiras')!;
  const lista = await listarTodos(r, aplicarFiltroEmpresa(r, { status: 'ativo' }, escopo) || {}, undefined, { sort: 'id', dir: 'asc' });
  const hojeS = hoje();
  const gerados: string[] = [];
  let total = 0;

  for (const anterior of lista) {
    const empresaId = empresaDe(anterior); const recId = Number(anterior.id);
    const resultado = await domainLock(empresaId, `recorrencia:${recId}`, async (tx) => {
      const rec = await s.findOneWhere(r, { id: recId, empresa_id: empresaId }, tx);
      if (!rec || rec.status !== 'ativo') return null;
      const proxima = dataISO(rec.proxima_geracao || calcularProximaGeracao(rec));
      if (!proxima || proxima > hojeS || !Number.isFinite(Number(rec.valor)) || !(Number(rec.valor) > 0)) return null;
      const lancR = getResource('lancamentos_financeiros')!;
      const existente = await s.findOneWhere(lancR, { empresa_id: empresaId, referencia_recorrencia_id: recId, vencimento: proxima }, tx);
      if (existente && (existente.referencia_tipo !== 'recorrencia' || Number(existente.referencia_id) !== recId))
        throw new HttpError(409, 'Lançamento histórico da recorrência tem origem incompatível; revisão necessária.');
      let criado = false;
      if (!existente) {
        const dados: Row = { empresa_id: empresaId, data: proxima, tipo: String(rec.tipo || 'despesa'),
          categoria_id: rec.categoria_id ?? null, conta_id: rec.conta_id ?? null, centro_custo_id: rec.centro_custo_id ?? null,
          descricao: String(rec.descricao || 'Lançamento recorrente'), valor: Number(rec.valor || 0), taxa_pct: 0,
          valor_liquido: Number(rec.valor || 0), forma_pagamento: rec.forma_pagamento ?? null,
          status: 'pendente', vencimento: proxima, parcela: 1, total_parcelas: 1,
          referencia_tipo: 'recorrencia', referencia_id: recId, referencia_recorrencia_id: recId,
          observacoes: `Gerado automaticamente (${rec.frequencia})` };
        const empresaEscopo: EscopoEmpresa = { empresaId, consolidado: false, permitidas: [empresaId] };
        await validarReferenciasDaEmpresa(lancR, dados, empresaEscopo,
          (alvo, alvoId, idEmpresa, t) => s.findOneWhere(alvo, { id: alvoId, empresa_id: idEmpresa }, t), tx);
        const row = await s.insert(lancR, dados, tx);
        await s.audit({ usuario_id: actor.id || null, usuario: actor.name || 'Sistema', acao: 'criar', recurso: 'lancamentos_financeiros',
          registro_id: Number(row.id), descricao: `Lançamento recorrente — ${rec.descricao}`,
          dados: { recorrencia_id: recId, valor: Number(rec.valor || 0) }, empresa_id: empresaId }, tx);
        criado = true;
      }
      const seguinte = calcularProximaGeracao(rec, new Date(`${proxima}T12:00:00Z`));
      if (seguinte <= proxima) throw new HttpError(409, 'Próxima recorrência não avança; revisão necessária.');
      const atualizada = await s.tryUpdateIf(r, recId, { empresa_id: empresaId, status: 'ativo', proxima_geracao: rec.proxima_geracao ?? null,
        valor: rec.valor, tipo: rec.tipo ?? null, frequencia: rec.frequencia ?? null, dia: rec.dia ?? null, descricao: rec.descricao,
        conta_id: rec.conta_id ?? null, categoria_id: rec.categoria_id ?? null, centro_custo_id: rec.centro_custo_id ?? null,
        forma_pagamento: rec.forma_pagamento ?? null },
        { proxima_geracao: seguinte, ultimo_gerado_em: new Date().toISOString() }, tx);
      if (!atualizada) throw new HttpError(409, 'A recorrência mudou durante a geração; tente novamente.');
      if (!criado) await s.audit({ usuario_id: actor.id || null, usuario: actor.name || 'Sistema', acao: 'ajuste', recurso: r.key,
        registro_id: recId, descricao: 'Agenda de recorrência recuperada de lançamento existente', dados: { vencimento: proxima }, empresa_id: empresaId }, tx);
      return criado ? String(rec.descricao || 'Recorrência') : null;
    }, { isolation: 'read committed' });
    if (resultado) { gerados.push(resultado); total++; }
  }

  return { gerados: total, descricoes: gerados };
}

/** POST /api/financeiro/recorrencias/gerar — gera as recorrências vencidas. */
export async function gerarRecorrencias(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('lancamentos_financeiros')!, actor, 'create');
  checkAccess(getResource('recorrencias_financeiras')!, actor, 'read');
  const out = await processarRecorrencias({ id: actor.id || null, name: actor.name }, escopoDoAtor(actor as unknown as AuthUser));
  res.json({ ok: true, ...out });
}

/** Confirmação explícita exigida para executar recorrências pela rota administrativa (R-4). */
export const CONFIRMACAO_RECORRENCIAS = 'PROCESSAR_RECORRENCIAS';

/**
 * POST /api/admin/financeiro/recorrencias — execução ADMINISTRATIVA de recorrências (R-4, Fase 4.2).
 * Não é agendador nem aceita CRON_SECRET: exige sessão de administrador (guarda em index.ts),
 * confirmação explícita no corpo e atua somente no escopo de empresa do administrador.
 * O relatório agendado NÃO executa recorrências.
 */
export async function cronRecorrencias(req: Request, res: Response) {
  const actor = currentUser(req);
  if (req.body?.confirmar !== CONFIRMACAO_RECORRENCIAS) {
    throw new HttpError(400, `Confirmação explícita ausente: envie {"confirmar":"${CONFIRMACAO_RECORRENCIAS}"}.`);
  }
  checkAccess(getResource('lancamentos_financeiros')!, actor, 'create');
  checkAccess(getResource('recorrencias_financeiras')!, actor, 'read');
  const out = await processarRecorrencias({ id: actor.id || null, name: actor.name }, escopoDoAtor(actor as unknown as AuthUser));
  res.json({ ok: true, ...out });
}

// ----------------------------------------------------------------------------
// RENTABILIDADE — margem por produto e por canal
// ----------------------------------------------------------------------------

export async function rentabilidade(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('vendas')!, actor, 'read');
  checkAccess(getResource('produtos')!, actor, 'read');
  checkAccess(getResource('fichas')!, actor, 'read');
  const escopo = escopoDoAtor(actor as unknown as AuthUser);
  const s = getStore();
  const [vendasR, produtosR, fichasR, itensR] = await s.transaction(async (tx) => {
    const ler = async (key: string) => ({ rows: await listarTodos(getResource(key)!, aplicarFiltroEmpresa(getResource(key)!, undefined, escopo) || {}, tx) });
    return [await ler('vendas'), await ler('produtos'), await ler('fichas'), await ler('itens_venda')];
  }, { isolation: 'repeatable read' });

  const custoPorProduto = new Map<number, number>();
  for (const p of produtosR.rows) custoPorProduto.set(Number(p.id), Number(p.custo || 0));
  for (const f of fichasR.rows) {
    const id = Number(f.produto_id || 0);
    const custoFicha = Number(f.custo_calculado || 0);
    if (id && custoFicha > 0) custoPorProduto.set(id, custoFicha);
  }
  const nomeProduto = new Map(produtosR.rows.map((p) => [Number(p.id), labelOf(getResource('produtos')!, p)]));

  const vendas = vendasR.rows.filter((v) => ['faturada', 'entregue'].includes(String(v.status)));
  const porProduto = new Map<number, { produto: string; receita: number; cmv: number; margem: number; quantidade: number }>();
  const porCanal = new Map<string, { canal: string; receita: number; cmv: number; margem: number; quantidade: number }>();
  let receitaTotal = 0;
  let cmvTotal = 0;
  let qtdTotal = 0;

  for (const v of vendas) {
    const canal = String(v.canal_venda || 'balcao');
    for (const item of itensR.rows.filter((i) => Number(i.venda_id) === Number(v.id))) {
      const pid = Number(item.produto_id || 0);
      const qtd = Number(item.quantidade || 0);
      const preco = Number(item.subtotal || (item.preco_unitario || 0) * qtd);
      const custoU = custoPorProduto.get(pid) || 0;
      const custo = r2(custoU * qtd);
      const margem = r2(preco - custo);
      receitaTotal += preco;
      cmvTotal += custo;
      qtdTotal += qtd;

      const p = porProduto.get(pid) || { produto: nomeProduto.get(pid) || `#${pid}`, receita: 0, cmv: 0, margem: 0, quantidade: 0 };
      p.receita += preco;
      p.cmv += custo;
      p.margem += margem;
      p.quantidade += qtd;
      porProduto.set(pid, p);

      const c = porCanal.get(canal) || { canal, receita: 0, cmv: 0, margem: 0, quantidade: 0 };
      c.receita += preco;
      c.cmv += custo;
      c.margem += margem;
      c.quantidade += qtd;
      porCanal.set(canal, c);
    }
  }

  const arredonda = <T extends { receita: number; cmv: number; margem: number; quantidade: number }>(x: T): T => ({ ...x, receita: r2(x.receita), cmv: r2(x.cmv), margem: r2(x.margem), margem_pct: x.receita > 0 ? r2((x.margem / x.receita) * 100) : 0 } as T & { margem_pct: number });

  res.json({
    receitaTotal: r2(receitaTotal),
    cmvTotal: r2(cmvTotal),
    margemTotal: r2(receitaTotal - cmvTotal),
    margemPctTotal: receitaTotal > 0 ? r2(((receitaTotal - cmvTotal) / receitaTotal) * 100) : 0,
    quantidadeTotal: qtdTotal,
    porProduto: [...porProduto.values()].map(arredonda).sort((a, b) => b.receita - a.receita),
    porCanal: [...porCanal.values()].map(arredonda).sort((a, b) => b.receita - a.receita),
  });
}

// ----------------------------------------------------------------------------
// INVESTIDORES — resumo de aportes, participação e distribuição
// ----------------------------------------------------------------------------

export async function resumoInvestidores(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('investidores')!, actor, 'read');
  checkAccess(getResource('aportes')!, actor, 'read');
  const escopo = escopoDoAtor(actor as unknown as AuthUser);
  const s = getStore();
  const [investR, aportesR] = await s.transaction(async (tx) => {
    const ler = async (key: string) => ({ rows: await listarTodos(getResource(key)!, aplicarFiltroEmpresa(getResource(key)!, undefined, escopo) || {}, tx) });
    return [await ler('investidores'), await ler('aportes')];
  }, { isolation: 'repeatable read' });

  const confirmados = aportesR.rows.filter((a) => String(a.status) === 'confirmado');
  const porInvestidor = investR.rows.map((inv) => {
    const id = Number(inv.id);
    const doInv = confirmados.filter((a) => Number(a.investidor_id) === id);
    const aportes = doInv.filter((a) => String(a.tipo) !== 'distribuicao_lucro');
    const distribuicao = doInv.filter((a) => String(a.tipo) === 'distribuicao_lucro');
    const totalAportado = somaMoeda(aportes.map((a) => Number(a.valor || 0)));
    const totalDistribuido = somaMoeda(distribuicao.map((a) => Number(a.valor || 0)));
    return {
      id,
      nome: labelOf(getResource('investidores')!, inv),
      tipo: String(inv.tipo || 'investidor'),
      participacao_pct: Number(inv.participacao_pct || 0),
      totalAportado,
      totalDistribuido,
      posicao: r2(totalAportado - totalDistribuido),
      quantidadeAportes: aportes.length,
      ultimoAporte: doInv.length ? String(doInv[doInv.length - 1].data || '') : null,
    };
  });

  res.json({
    totalInvestido: somaMoeda(confirmados.filter((a) => String(a.tipo) !== 'distribuicao_lucro').map((a) => Number(a.valor || 0))),
    totalDistribuido: somaMoeda(confirmados.filter((a) => String(a.tipo) === 'distribuicao_lucro').map((a) => Number(a.valor || 0))),
    aportesNoMes: somaMoeda(confirmados.filter((a) => String(a.data || '').slice(0, 7) === hoje().slice(0, 7)).map((a) => Number(a.valor || 0))),
    porInvestidor: porInvestidor.sort((a, b) => b.totalAportado - a.totalAportado),
  });
}

// ----------------------------------------------------------------------------
// CONCILIAÇÃO BANCÁRIA — importar extrato e casar com lançamentos pendentes
// ----------------------------------------------------------------------------

export type LinhaExtrato = { data: string; valor: number; descricao: string; fitid?: string | null; direcao?: 'entrada' | 'saida' };

/**
 * Extrai os lançamentos de um extrato OFX (Internet Banking) colado.
 * O FITID (identificador da transação no banco) é preservado — é ele que
 * impede a mesma transação de ser importada/conciliada duas vezes.
 */
/** Datas e quantias bancárias não podem ser adivinhadas ou parcialmente lidas. */
function dataBancaria(value: unknown): string {
  const data = typeof value === 'string' ? value.trim() : '';
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(data) ? new Date(`${data}T12:00:00.000Z`) : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== data)
    throw new HttpError(400, 'Data bancária inválida ou ausente; informe AAAA-MM-DD.');
  return data;
}
function valorBancario(value: unknown, ofx = false): number {
  const texto = typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';
  const formato = ofx ? /^[+-]?\d+(?:\.\d{1,2})?$/ : /^[+-]?\d+(?:[.,]\d{1,2})?$/;
  if (!formato.test(texto)) throw new HttpError(400, 'Valor bancário inválido; use um número com até duas casas decimais.');
  const valor = Number(texto.replace(',', '.'));
  if (!Number.isFinite(valor) || valor === 0 || Math.abs(valor) * 100 > Number.MAX_SAFE_INTEGER)
    throw new HttpError(400, 'Valor bancário inválido ou fora do limite.');
  return valor;
}

export function parseOFX(conteudo: string): LinhaExtrato[] {
  const moeda = conteudo.match(/<CURDEF>([^<\r\n]+)/i)?.[1]?.trim().toUpperCase();
  if (moeda && moeda !== 'BRL') throw new HttpError(400, 'Extrato em moeda diferente de BRL não é suportado.');
  const linhas: LinhaExtrato[] = [];
  const blocos = conteudo.match(/<STMTTRN>[\s\S]*?(?=<STMTTRN>|<\/STMTTRN>|$)/gi) || [];
  for (const bloco of blocos) {
    const posted = bloco.match(/<DTPOSTED>([^<\r\n]+)/i)?.[1]?.trim() || '';
    const dataM = /^(\d{8})(?:\d{0,6}(?:\.\d+)?(?:\[[^\]\r\n]+\])?)?$/.exec(posted);
    if (!dataM) throw new HttpError(400, 'Transação OFX sem data válida.');
    const data = dataBancaria(`${dataM[1].slice(0, 4)}-${dataM[1].slice(4, 6)}-${dataM[1].slice(6, 8)}`);
    const bruto = valorBancario(bloco.match(/<TRNAMT>([^<\r\n]+)/i)?.[1], true);
    const descM = bloco.match(/<NAME>([^<\r\n]+)/i) || bloco.match(/<MEMO>([^<\r\n]+)/i);
    const fitidM = bloco.match(/<FITID>([^<\r\n]+)/i);
    linhas.push({ data, valor: Math.abs(bruto), descricao: descM ? descM[1].trim() : '', fitid: fitidM ? fitidM[1].trim() : null, direcao: bruto >= 0 ? 'entrada' : 'saida' });
  }
  return linhas;
}

/** Verdadeiro quando o conteúdo parece um arquivo OFX/SGML de extrato. */
export function pareceOFX(conteudo: string): boolean {
  return /OFXHEADER|<OFX>/i.test(conteudo);
}

export function parseLinhasExtrato(body: Record<string, unknown>): LinhaExtrato[] {
  const textoCompleto = String(body.texto || body.csv || body.extrato || body.ofx || '');
  if (pareceOFX(textoCompleto)) return parseOFX(textoCompleto);
  const linhas: LinhaExtrato[] = [];
  const add = (d: unknown, v: unknown, desc: unknown, explicitDirection?: unknown) => {
    const data = dataBancaria(d);
    const signed = valorBancario(v);
    if (explicitDirection != null && explicitDirection !== 'entrada' && explicitDirection !== 'saida')
      throw new HttpError(400, 'Direção bancária inválida.');
    if (signed < 0 && explicitDirection === 'entrada') throw new HttpError(400, 'Valor negativo conflita com a direção de entrada.');
    const direcao = explicitDirection === 'saida' || signed < 0 ? 'saida' : 'entrada';
    linhas.push({ data, valor: Math.abs(signed), direcao, descricao: String(desc || '').trim() });
  };

  const raw = body.linhas;
  if (Array.isArray(raw)) {
    for (const linha of raw) {
      if (!linha || typeof linha !== 'object' || Array.isArray(linha)) throw new HttpError(400, 'Linha de extrato inválida.');
      const l = linha as Record<string, unknown>; add(l.data, l.valor, l.descricao || l.desc || l.texto, l.direcao);
    }
    return linhas;
  }
  const texto = String(body.texto || body.csv || body.extrato || '');
  for (const line of texto.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    // Formato simples: data;valor;descrição (aceita vírgula decimal), ou
    // data,valor,descrição (vírgula só separadora e ponto decimal). Não é um
    // parser de CSV entre aspas; rejeitar formatos ambíguos é melhor que perder
    // ou transformar silenciosamente centavos.
    if (t.includes('"')) throw new HttpError(400, 'CSV entre aspas não é suportado; use data;valor;descrição.');
    const separador = t.includes(';') ? ';' : t.includes('\t') ? '\t' : ',';
    const parts = t.split(separador).map((x) => x.trim());
    if (parts.length < 2 || (separador === ',' && parts.length > 3))
      throw new HttpError(400, 'Linha de extrato inválida; use data;valor;descrição.');
    add(parts[0], parts[1], parts.slice(2).join(separador));
  }
  return linhas;
}

/**
 * Compatibilidade da rota antiga: ela agora usa a importação persistente e
 * nunca baixa por aproximação. Conta e confirmação explícita são obrigatórias.
 */
export async function conciliarExtrato(req: Request, res: Response) {
  const { importarExtrato } = await import('./extrato');
  let out: any;
  const captura = { json(value: unknown) { out = value; return this; } } as unknown as Response;
  await importarExtrato(req, captura);
  res.json({ ok: true, totalLinhas: out.totalLinhas, confirmados: [], duplicadas: out.duplicadas,
    naoConfirmados: out.pendentes.map((linha: any) => ({ data: linha.data || '', valor: linha.valor,
      descricao: linha.descricao || '', extrato_id: linha.extrato_id,
      motivo: 'Importada; confirme a identidade do título ou do repasse antes de conciliar.' })) });
}

// ----------------------------------------------------------------------------
// RECEBÍVEIS DE CARTÃO (P2 §10) — agenda do que a operadora vai repassar:
// bruto, taxa e líquido por vencimento, usando o que já está no livro
// (lançamentos pendentes com forma cartão). Sem motor paralelo.
// ----------------------------------------------------------------------------
export async function recebiveisCartao(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('lancamentos_financeiros')!, actor, 'read');
  const escopo = escopoDoAtor(actor as unknown as AuthUser);
  const s = getStore();
  const lancamentos = await s.transaction((tx) => listarTodos(getResource('lancamentos_financeiros')!, aplicarFiltroEmpresa(getResource('lancamentos_financeiros')!, undefined, escopo) || {}, tx), { isolation: 'repeatable read' });
  const cartao = lancamentos.filter(
    (l) => String(l.status) === 'pendente' && ['cartao_credito', 'cartao_debito'].includes(String(l.forma_pagamento || '')) && ['receita', 'despesa'].includes(String(l.tipo)) && !ehTransferencia(l)
  );
  const porDia = new Map<string, { vencimento: string; bruto: number; taxas: number; liquido: number; titulos: number }>();
  for (const l of cartao) {
    const chave = dataISO(l.vencimento || l.data) || 'sem_vencimento';
    const item = porDia.get(chave) || { vencimento: chave, bruto: 0, taxas: 0, liquido: 0, titulos: 0 };
    item.bruto = r2(item.bruto + Number(l.valor || 0));
    item.liquido = r2(item.liquido + liquidoDe(l));
    item.titulos += 1;
    porDia.set(chave, item);
  }
  const linhas = [...porDia.values()].map((i) => ({ ...i, taxas: r2(i.bruto - i.liquido) })).sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  res.json({
    titulos: cartao.length,
    bruto: somaMoeda(linhas.map((l) => l.bruto)),
    taxas: somaMoeda(linhas.map((l) => l.taxas)),
    liquido: somaMoeda(linhas.map((l) => l.liquido)),
    por_vencimento: linhas,
  });
}

// ----------------------------------------------------------------------------
// BAIXA DEDICADA (LIQUIDAÇÃO) — receber/pagar um lançamento pendente com
// juros, multa e desconto, sem editar a origem (venda/compra). O valor da
// origem permanece: o acerto acontece por LANÇAMENTOS FILHOS ('baixa'), que
// mantêm o extrato e o DRE exatos (caixa bate centavo a centavo com o que
// entrou/saiu da conta).
//
// P2: o núcleo virou `efetuarBaixa`, reutilizado pela API, pelo webhook do
// gateway, pelo CNAB e pelo extrato. Garantias:
//   • transacional e atômica — o status só muda por `tryUpdateIf` na condição
//     `pendente`: dois pagamentos simultâneos nunca baixam duas vezes;
//   • data, valor, conta, método, operador, taxas, referência e auditoria;
//   • comissão efetivada junto com o recebimento (proporcional, P2 §5).
// ----------------------------------------------------------------------------

export type OpcoesBaixa = {
  /** Aceita número ou string do corpo HTTP; normalizado dentro da baixa. */
  valor?: unknown;
  juros?: number;
  multa?: number;
  desconto?: number;
  data?: string;
  conta_id?: unknown;
  forma_pagamento?: unknown;
  /** manual (tela) | gateway | webhook | cnab | extrato | conciliacao */
  origem?: string;
  /** Observação extra no histórico (ex.: referência do gateway/CNAB). */
  nota?: string;
};

/**
 * Núcleo transacional da baixa. Com `tx` roda dentro da transação do chamador
 * (webhook/CNAB); sem ela abre a própria.
 */
export async function efetuarBaixa(
  actor: { id: number | null; name: string },
  lancamentoId: number,
  opcoes: OpcoesBaixa,
  tx?: Tx
): Promise<{ lancamento: Row; filhos: number[]; parcial: boolean; restante: number }> {
  const s = getStore();
  const executar = async (txi: Tx) => {
    const lancR = getResource('lancamentos_financeiros')!;
    const lanc = await s.get(lancR, lancamentoId, txi);
    if (!lanc) throw new HttpError(404, 'Lançamento não encontrado.');
    if (String(lanc.status) !== 'pendente') {
      throw new HttpError(409, `Apenas lançamentos pendentes podem ser baixados (este está "${String(lanc.status)}").`);
    }
    const juros = Math.max(0, Number(opcoes.juros || 0));
    const multa = Math.max(0, Number(opcoes.multa || 0));
    const desconto = Math.max(0, Number(opcoes.desconto || 0));
    const tipo = String(lanc.tipo);
    if (!['receita', 'despesa'].includes(tipo)) throw new HttpError(400, 'Baixa aplicável apenas a receitas e despesas.');
    if (ehTransferencia(lanc)) throw new HttpError(400, 'Transferências são gerenciadas pelo módulo Transferências.');

    const contaBaixa = opcoes.conta_id ?? lanc.conta_id ?? null;
    if (contaBaixa != null && contaBaixa !== '') {
      const contaId = Number(contaBaixa);
      if (!Number.isSafeInteger(contaId) || contaId <= 0 || !await s.findOneWhere(getResource('contas_financeiras')!, { id: contaId, empresa_id: empresaDe(lanc) }, txi))
        throw new HttpError(404, 'Conta financeira não encontrada.');
    }
    const formaBaixa = opcoes.forma_pagamento ?? lanc.forma_pagamento ?? null;
    const dataBaixa = opcoes.data === undefined || opcoes.data === '' ? hoje() : dataBancaria(opcoes.data);
    const origem = opcoes.origem || 'manual';
    const jurosMulta = r2(juros + multa);
    const filhos: number[] = [];
    const valorTitulo = Number(lanc.valor || 0);
    const valorInformado = opcoes.valor === undefined || opcoes.valor === null || opcoes.valor === '' ? null : Number(String(opcoes.valor).replace(',', '.'));
    if (valorInformado !== null && (!Number.isFinite(valorInformado) || valorInformado <= 0)) {
      throw new HttpError(400, 'Informe o valor da baixa parcial maior que zero.', { valor: 'Valor inválido' });
    }
    const ehParcial = valorInformado !== null && valorInformado < valorTitulo;
    if (valorInformado !== null && valorInformado > valorTitulo + 0.009) {
      throw new HttpError(400, `O valor da baixa (${valorInformado.toFixed(2)}) não pode exceder o saldo do título (${valorTitulo.toFixed(2)}).`, { valor: 'Maior que o título' });
    }

    // 1) Principal: baixa total confirma; baixa parcial reduz o título e ele
    //    segue pendente pelo saldo restante. A troca de estado é CONDICIONAL
    //    (`tryUpdateIf` exige `pendente`) — duas baixas simultâneas não
    //    passam daqui; só a primeira confirma.
    const restante = ehParcial ? r2(valorTitulo - Number(valorInformado)) : 0;
    const notaExtra = opcoes.nota ? `\n${opcoes.nota}` : '';
    const notas = [
      String(lanc.observacoes || ''),
      ehParcial
        ? `Baixa parcial em ${dataBaixa}: ${formatoMoeda(Number(valorInformado))} · restante ${formatoMoeda(restante)} · por ${actor.name || '—'} (${origem})`
        : `Baixa em ${dataBaixa}${jurosMulta > 0 ? ` · juros/multa ${formatoMoeda(jurosMulta)}` : ''}${desconto > 0 ? ` · desconto ${formatoMoeda(desconto)}` : ''} · por ${actor.name || '—'} (${origem})`,
    ].filter(Boolean);
    const patch: Row = ehParcial
      ? { ...lanc, valor: restante, valor_liquido: calcularLiquido(restante, Number(lanc.taxa_pct || 0)), conta_id: contaBaixa, forma_pagamento: formaBaixa, observacoes: notas.join('\n') + notaExtra }
      : { ...lanc, status: 'confirmado', data_baixa: dataBaixa, conta_id: contaBaixa, forma_pagamento: formaBaixa, observacoes: notas.join('\n') + notaExtra };
    // Uma baixa parcial mantém o status pendente. O saldo observado também
    // deve participar do CAS, senão duas parciais concorrentes criam filhos
    // confirmados e a última sobrescreve o saldo calculado pela primeira.
    const atualizado = await s.tryUpdateIf(lancR, lancamentoId, { empresa_id: lanc.empresa_id, status: 'pendente', valor: lanc.valor }, patch, txi);
    if (!atualizado) throw new HttpError(409, 'Este título foi baixado por outra operação. Recarregue e confira.');
    await s.audit(
      { usuario_id: actor.id || null, usuario: actor.name, acao: 'editar', recurso: lancR.key, registro_id: lancamentoId, descricao: ehParcial ? `Baixa parcial em andamento — ${String(lanc.descricao)}` : `Lançamento confirmado pela baixa — ${String(lanc.descricao)}`, dados: { origem, parcial: ehParcial }, empresa_id: empresaDoRegistroAudit(lancR, lanc, actor) },
      txi
    );

    // Baixa parcial: o valor efetivamente movimentado sai em lançamento filho
    // confirmado na mesma categoria (DRE coerente), com o saldo no histórico.
    if (ehParcial) {
      const parcial = await criarLancamento(
        {
          data: dataBaixa,
          data_baixa: dataBaixa,
          tipo,
          categoria_id: lanc.categoria_id ?? null,
          centro_custo_id: lanc.centro_custo_id ?? null,
          conta_id: contaBaixa,
          descricao: `${tipo === 'receita' ? 'Recebimento' : 'Pagamento'} parcial — ${String(lanc.descricao)} · restante ${formatoMoeda(restante)}`,
          valor: r2(Number(valorInformado)),
          taxa_pct: 0,
          valor_liquido: r2(Number(valorInformado)),
          forma_pagamento: formaBaixa,
          status: 'confirmado',
          referencia_tipo: 'baixa',
          referencia_id: lancamentoId,
          observacoes: `Baixa parcial do lançamento #${lancamentoId} (título de ${formatoMoeda(valorTitulo)}) · origem ${origem}`,
          empresa_id: empresaDe(lanc),
        },
        actor,
        txi
      );
      filhos.push(Number(parcial.id));
    }

    // 2) Filhotes do acerto: caixa e DRE batem com o extrato.
    const catRecFin = (await categoriaPorClasse('receitas_financeiras', empresaDe(lanc), txi)) ?? (await categoriaPadrao('receita', empresaDe(lanc), txi));
    const catDespFin = (await categoriaPorClasse('despesas_financeiras', empresaDe(lanc), txi)) ?? (await categoriaPadrao('despesa', empresaDe(lanc), txi));
    if (jurosMulta > 0) {
      const filho = await criarLancamento(
        {
          data: dataBaixa,
          tipo,
          categoria_id: tipo === 'receita' ? catRecFin?.id ?? null : catDespFin?.id ?? null,
          conta_id: contaBaixa,
          descricao: `${tipo === 'receita' ? 'Juros/multa recebidos' : 'Juros/multa pagos'} — ${String(lanc.descricao)}`,
          valor: jurosMulta,
          taxa_pct: 0,
          valor_liquido: jurosMulta,
          forma_pagamento: formaBaixa,
          status: 'confirmado',
          referencia_tipo: 'baixa',
          referencia_id: lancamentoId,
          observacoes: `Gerado na baixa do lançamento #${lancamentoId}`,
          empresa_id: empresaDe(lanc),
        },
        actor,
        txi
      );
      filhos.push(Number(filho.id));
    }
    // Desconto abate dívida: só faz sentido na quitação total (na parcial
    // ele inflaria o saldo restante além do valor do título).
    if (desconto > 0 && ehParcial) {
      throw new HttpError(400, 'Na baixa parcial não cabe desconto — aplique-o quando quitar o saldo restante do título.', { desconto: 'Use na quitação total' });
    }
    if (desconto > 0) {
      // Desconto em receita = saída financeira; em despesa = ganho financeiro.
      const tipoFilho = tipo === 'receita' ? 'despesa' : 'receita';
      const filho = await criarLancamento(
        {
          data: dataBaixa,
          tipo: tipoFilho,
          categoria_id: tipoFilho === 'receita' ? catRecFin?.id ?? null : catDespFin?.id ?? null,
          conta_id: contaBaixa,
          descricao: `${tipo === 'receita' ? 'Desconto concedido' : 'Desconto obtido'} — ${String(lanc.descricao)}`,
          valor: r2(desconto),
          taxa_pct: 0,
          valor_liquido: r2(desconto),
          forma_pagamento: formaBaixa,
          status: 'confirmado',
          referencia_tipo: 'baixa',
          referencia_id: lancamentoId,
          observacoes: `Gerado na baixa do lançamento #${lancamentoId}`,
          empresa_id: empresaDe(lanc),
        },
        actor,
        txi
      );
      filhos.push(Number(filho.id));
    }

    // 3) Mantém a origem consistente (mesma regra do conciliador) — só na
    //    quitação total: com saldo parcial o pedido segue "a receber/a pagar".
    const valorPago = ehParcial ? Number(valorInformado) : valorTitulo;
    if (!ehParcial) {
      const refTipo = String(lanc.referencia_tipo || '');
      const refId = Number(lanc.referencia_id || 0);
      if (refTipo === 'venda' && refId) {
        if (!await s.findOneWhere(getResource('vendas')!, { id: refId, empresa_id: empresaDe(lanc) }, txi)) throw new HttpError(409, 'Origem da venda inválida para esta empresa.');
        await s.update(getResource('vendas')!, refId, { fin_status: 'recebido', fin_recebido_em: dataBaixa, fin_conta_id: contaBaixa, fin_forma_pagamento: formaBaixa }, txi);
      } else if (refTipo === 'compra' && refId) {
        if (!await s.findOneWhere(getResource('compras')!, { id: refId, empresa_id: empresaDe(lanc) }, txi)) throw new HttpError(409, 'Origem da compra inválida para esta empresa.');
        await s.update(getResource('compras')!, refId, { fin_status: 'pago', fin_pago_em: dataBaixa, fin_conta_id: contaBaixa, fin_forma_pagamento: formaBaixa }, txi);
      }
    }

    // 4) COMISSÃO (P2 §5): efetivada junto com o recebimento — proporcional
    //    ao principal pago (juros/multa são receita financeira, não venda).
    if (String(lanc.referencia_tipo || '') === 'venda' && Number(lanc.referencia_id || 0) > 0) {
      const venda = await s.get(getResource('vendas')!, Number(lanc.referencia_id), txi);
      if (venda && empresaDe(venda) === empresaDe(lanc)) {
        await registrarComissaoPorRecebimento(venda, lancamentoId, valorPago, origem === 'manual' ? 'baixa' : origem, actor, txi);
      }
    }

    await s.audit(
      {
        usuario_id: actor.id || null,
        usuario: actor.name,
        acao: 'editar',
        recurso: lancR.key,
        registro_id: lancamentoId,
        descricao: ehParcial
          ? `Baixa parcial — ${String(lanc.descricao)} · recebido ${formatoMoeda(Number(valorInformado))} de ${formatoMoeda(valorTitulo)} · restante ${formatoMoeda(restante)} (${origem})`
          : `Baixa — ${String(lanc.descricao)} · valor ${formatoMoeda(Number(lanc.valor || 0))}${jurosMulta > 0 ? ` + juros/multa ${formatoMoeda(jurosMulta)}` : ''}${desconto > 0 ? ` − desconto ${formatoMoeda(desconto)}` : ''} (${origem})`,
          empresa_id: empresaDoRegistroAudit(lancR, lanc, actor),
        dados: { baixa: true, parcial: ehParcial, origem, data: dataBaixa, valor_pago: valorPago, restante, juros, multa, desconto, conta_id: contaBaixa, forma_pagamento: formaBaixa, filhos },
      },
      txi
    );
    return { lancamento: atualizado, filhos, parcial: ehParcial, restante };
  };
  // null é a transação explícita do store em memória; só undefined significa
  // que o chamador não forneceu transação.
  if (tx !== undefined) return executar(tx);
  try {
    return await s.transaction(executar);
  } catch (e) {
    // Conflito de concorrência (duas baixas simultâneas) chega aqui como erro
    // cru do Postgres (40001/40P01) — traduz para 409 limpo, nunca 500.
    throw toHttpError(e, getResource('lancamentos_financeiros'));
  }
}

export async function baixarLancamento(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('lancamentos_financeiros')!, actor, 'update');
  const escopo = escopoDoAtor(actor as unknown as AuthUser);
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) throw new HttpError(400, 'Lançamento inválido.');

  const body = req.body || {};
  const juros = Number(body.juros || 0);
  const multa = Number(body.multa || 0);
  const desconto = Number(body.desconto || 0);
  for (const [nome, v] of [['juros', juros], ['multa', multa], ['desconto', desconto]] as const) {
    if (!Number.isFinite(v) || v < 0) throw new HttpError(400, `Informe ${nome} maior ou igual a zero.`, { [nome]: 'Valor inválido' });
  }

  const s = getStore();
  // Multiempresa: título de outra empresa responde 404 antes de qualquer efeito.
  assertRegistroDaEmpresaParaEscrita(getResource('lancamentos_financeiros')!, await s.get(getResource('lancamentos_financeiros')!, id), escopo);
  const resultado = await efetuarBaixa(
    { id: actor.id || null, name: actor.name },
    id,
    {
      valor: body.valor,
      juros,
      multa,
      desconto,
      data: body.data ? String(body.data) : undefined,
      conta_id: body.conta_id,
      forma_pagamento: body.forma_pagamento,
      origem: 'manual',
    }
  );

  res.json({ ok: true, ...resultado });
}

function formatoMoeda(v: number): string {
  return `R$ ${r2(v).toFixed(2).replace('.', ',')}`;
}

/** Lançamento manual simples (usado pela tela Financeiro). */
export async function criarLancamentoManual(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('lancamentos_financeiros')!, actor, 'create');
  const escopo = escopoDoAtor(actor as unknown as AuthUser);
  const body = req.body || {};
  const valor = Number(body.valor);
  if (!Number.isFinite(valor) || valor <= 0) throw new HttpError(400, 'Informe um valor maior que zero.', { valor: 'Valor inválido' });
  if (!body.descricao || !String(body.descricao).trim()) throw new HttpError(400, 'Informe a descrição.', { descricao: 'Campo obrigatório' });

  const s = getStore();
  try {
    const row = await s.transaction(async (tx) => {
      const data: Row = {
        // A empresa é carimbada pelo servidor — nunca vem do corpo.
        empresa_id: escopo.empresaId,
        data: String(body.data || hoje()).slice(0, 10),
        tipo: ['receita', 'despesa', 'investimento', 'estorno'].includes(String(body.tipo)) ? String(body.tipo) : 'despesa',
        categoria_id: body.categoria_id ?? null,
        conta_id: body.conta_id ?? null,
        centro_custo_id: body.centro_custo_id ?? null,
        descricao: String(body.descricao).trim(),
        valor: r2(valor),
        taxa_pct: Number(body.taxa_pct || 0),
        forma_pagamento: body.forma_pagamento ?? null,
        status: String(body.status || 'confirmado'),
        vencimento: body.vencimento ? String(body.vencimento).slice(0, 10) : null,
        parcela: Number(body.parcela || 1),
        total_parcelas: Number(body.total_parcelas || 1),
        referencia_tipo: body.referencia_tipo || 'outro',
        referencia_id: body.referencia_id ?? null,
        observacoes: body.observacoes ?? null,
      };
      if (['venda', 'compra', 'baixa', 'aporte', 'transferencia', 'fin_importacoes_contabeis'].includes(String(data.referencia_tipo)))
        throw new HttpError(400, 'Referência operacional deve ser gerada pelo fluxo de origem, não por lançamento manual.');
      for (const campo of ['conta_id', 'categoria_id', 'centro_custo_id']) {
        if (data[campo] != null && data[campo] !== '' && (!Number.isSafeInteger(Number(data[campo])) || Number(data[campo]) <= 0))
          throw new HttpError(400, `Identificador inválido em ${campo}.`);
      }
      await validarReferenciasDaEmpresa(getResource('lancamentos_financeiros')!, data, escopo,
        (alvo, alvoId, empresaId, t) => s.findOneWhere(alvo, { id: alvoId, empresa_id: empresaId }, t), tx);
      if (body.valor_liquido !== undefined && body.valor_liquido !== null && body.valor_liquido !== '') data.valor_liquido = Number(body.valor_liquido);
      hookTaxaLancamento(data);
      const inserted = await s.insert(getResource('lancamentos_financeiros')!, data, tx);
      await s.audit(
        { usuario_id: actor.id || null, usuario: actor.name, acao: 'criar', recurso: 'lancamentos_financeiros', registro_id: Number(inserted.id), descricao: `Lançamento manual — ${data.descricao} (${data.tipo})`, dados: { valor: data.valor }, empresa_id: empresaDoRegistroAudit(getResource('lancamentos_financeiros')!, inserted, actor) },
        tx
      );
      return inserted;
    });
    res.status(201).json(row);
  } catch (e) {
    throw toHttpError(e, getResource('lancamentos_financeiros'));
  }
}
