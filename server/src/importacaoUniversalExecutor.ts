import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { query as queryDb } from './db';
import { currentUser, type AuthUser } from './auth';
import { HttpError } from './errors';
import { getResource, type Resource } from './resources';
import { getStore, createRecord, lancarMovimentacaoDentro, escopoDe, type Actor } from './services';
import { validatePayload, parseNumber } from './validate';
import { validarReferenciasDaEmpresa } from './empresa';
import type { Row, Tx } from './store';
import { UNIVERSAL_CONDITION_PRICE_FIELDS, preserveNonzeroBasePrices, requiredConditionCodesFromMappedRows, missingConditionCodes, persistUniversalConditionPrice } from './importacaoUniversalPrecos';
import { hashAprovacaoImportacaoUniversal } from './importacaoUniversalHash';
import { normalizarDestinoImportacao } from './importacaoUniversalDestinos';
import { TIPOS_CATALOGO_HIERARQUIA } from './importacaoUniversalHierarquia';

const BLOQUEADORES = new Set(['duplicado_origem','conflito_sku','conflito_codigo_barras','ambiguidade','campo_desconhecido','politica_status_invalido','politica_preco_conflitante','limite_carga_excedido','orfao_relacionamento','conflito_dimensional','produto_sem_sku','sku_sem_produto','variacao_sem_produto','estoque_sem_produto','estoque_sem_local','preco_sem_produto','movimentacao_sem_produto','entidade_sem_executor','condicao_pagamento_ausente']);
const normal=(v:unknown)=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
export function normalizarDocumentoImportacao(value:unknown):string{return String(value??'').replace(/\D/g,'');}
export function resolveMappedVariationSize(sizes:Row[],sizeText:unknown,sizeId:unknown,_empresaId:number):Row|null{
 // The ERP size catalog is global and has no empresa_id; validate both keys against it.
 const byText=sizeText===undefined||sizeText===null||String(sizeText).trim()===''?null:sizes.find(t=>normal(t.codigo)===normal(sizeText)||normal(t.nome)===normal(sizeText))??null;
 const byId=sizeId===undefined||sizeId===null||String(sizeId).trim()===''?null:sizes.find(t=>Number(t.id)===Number(parseNum(sizeId)))??null;
 if(sizeText!==undefined&&sizeText!==null&&String(sizeText).trim()!==''&&!byText)throw new HttpError(422,'Mapped size text does not exist in the global catalog.');
 if(sizeId!==undefined&&sizeId!==null&&String(sizeId).trim()!==''&&!byId)throw new HttpError(422,'Mapped size ID does not exist in the global catalog.');
 if(byText&&byId&&Number(byText.id)!==Number(byId.id))throw new HttpError(422,'Mapped size text and ID conflict.');
 return byId??byText;
}
export function findByNormalizedDocument(rows:Row[],fieldName:string,documentKey:string,empresaId:number):Row|null{const key=normalizarDocumentoImportacao(documentKey);if(!key)return null;return rows.find(r=>Number(r.empresa_id)===empresaId&&normalizarDocumentoImportacao(r[fieldName])===key)??null;}
const parseNum=(v:unknown)=>{const n=parseNumber(v);if(n===null)throw new HttpError(422,'Valor numérico inválido na importação.');return n;};
export function normalizarMargemPercentual(valor:unknown):number{const numero=parseNumber(valor);if(numero===null)throw new HttpError(422,'Margem percentual inválida: use percentual de 0 a menor que 100, ou fração Excel.');const percentualExplicito=typeof valor==='string'&&valor.includes('%');const pontosPercentuais=percentualExplicito?numero:(Math.abs(numero)>1?numero:numero*100);if(!Number.isFinite(pontosPercentuais)||pontosPercentuais<0||pontosPercentuais>=100)throw new HttpError(422,'Margem percentual inválida: use percentual de 0 a menor que 100, ou fração Excel.');return Math.round((pontosPercentuais+Number.EPSILON)*1_000_000)/1_000_000;}
const field=(r:Resource,n:string)=>r.fields.find(f=>f.name===n);
type SheetRow={linhaOrigem:number;valores:Record<string,unknown>};
type Mapping={aba:string;colunaOriginal:string;campoCanonico:string|null;ignorado?:boolean};
type Relation={origemAba:string;destinoAba:string;campoOrigem:string;campoDestino:string;tipo:string;confirmado?:boolean};
type Session={id:string;empresa_id:number;usuario_id:number;status:string;versao:number;sha256:string;interpretacao:any;reconciliacao:any;preview:any;inventario_abas:any[];resultado:any;arquivo_original:Buffer|Uint8Array|null;nome_arquivo:string};
type ExecucaoLote={referencias:Set<string>};
type OpcoesExecucao={lote?:ExecucaoLote};
function mapRow(values:Record<string,unknown>,aba:string,mappings:Mapping[]){const out:Record<string,unknown>={};for(const m of mappings)if(m.aba===aba&&m.campoCanonico&&!m.ignorado&&values[m.colunaOriginal]!==undefined)out[m.campoCanonico]=values[m.colunaOriginal];return out;}
export function buildExtraAttributes(values:Record<string,unknown>,aba:string,mappings:Mapping[]){const used=new Set(mappings.filter(m=>m.aba===aba&&m.campoCanonico&&!m.ignorado).map(m=>m.colunaOriginal));const ignored=new Set(mappings.filter(m=>m.aba===aba&&m.ignorado===true).map(m=>m.colunaOriginal));const extras:Record<string,unknown>={};for(const [k,v] of Object.entries(values))if(!used.has(k)&&!ignored.has(k)&&v!==null&&v!==undefined&&String(v).trim()!=='')extras[k]=v;return extras;}
export function mergeExtraAttributes(existing:unknown,incoming:Record<string,unknown>):Record<string,unknown>{const preserved=existing&&typeof existing==='object'&&!Array.isArray(existing)?existing as Record<string,unknown>:{};return{...preserved,...incoming};}
function findByName(rows:Row[],value:unknown){const key=normal(value);if(!key)return null;return rows.find(r=>normal(r.nome)===key||normal(r.codigo)===key||normal(r.razao_social)===key)??null;}
async function fetchAll(s:any,r:Resource,empresaId:number,tx:Tx):Promise<Row[]>{
 const all:Row[]=[];let page=1;
 while(true){const result=await s.list(r,{page,pageSize:2000,sort:'id',dir:'asc',filter:r.empresa?{empresa_id:empresaId}:undefined},tx);all.push(...result.rows);if(all.length>=result.total||!result.rows.length)break;page++;}
 return all;
}
function payloadProduto(m:Record<string,unknown>,extras:Record<string,unknown>,refs:{categorias:Row[];colecoes:Row[];cores:Row[];fornecedores:Row[]},r:Resource){
 const payload:Record<string,unknown>={sku:String(m.sku??'').trim(),nome:String(m.nome??'').trim(),origem_dados:'importacao'};
 const simpleFields=['codigo_barras','custo','preco_venda','preco_atacado','descricao','composicao','material','modelagem','genero','marca','ncm','cest','tipo','condicao','producao','unidade','tags','codigo_item','codigo_categoria','codigo_industria'];
 for(const k of simpleFields)if(m[k]!==undefined&&m[k]!==null&&String(m[k]).trim()!==''&&field(r,k))payload[k]=m[k];
 const minWholesale=m.qtd_min_atacado??m.atacado_min_qtd;if(minWholesale!==undefined&&minWholesale!==null&&String(minWholesale).trim()!==''&&field(r,'atacado_min_qtd'))payload.atacado_min_qtd=minWholesale;
 if(m.categoria!==undefined&&field(r,'categoria_id')){const c=findByName(refs.categorias,m.categoria);if(c)payload.categoria_id=Number(c.id);}
 if(m.colecao!==undefined&&field(r,'colecao_id')){const c=findByName(refs.colecoes,m.colecao);if(c)payload.colecao_id=Number(c.id);}
 if(m.cor!==undefined&&field(r,'cor_id')){const c=findByName(refs.cores,m.cor);if(c)payload.cor_id=Number(c.id);if(field(r,'cor'))payload.cor=String(m.cor).trim();}
 if(m.fornecedor!==undefined&&field(r,'fornecedor_id')){const c=findByName(refs.fornecedores,m.fornecedor);if(c)payload.fornecedor_id=Number(c.id);}
 if(field(r,'atributos_adicionais'))payload.atributos_adicionais=extras;
 return payload;
}


function rowValue(row:SheetRow,fieldName:string){return row.valores?.[fieldName];}
function mapSheetRow(row:SheetRow,aba:string,mappings:Mapping[]){
 const mapped=mapRow(row.valores,aba,mappings);
 if(mapped.tipo_movimento!==undefined&&mapped.tipo===undefined)mapped.tipo=mapped.tipo_movimento;
 return mapped;
}
function findBySku(products:Row[],value:unknown){const k=normal(value);return k?products.find(p=>normal(p.sku)===k)??null:null;}
export function resolveExistingVariationParent(products:Row[],childSku:unknown):Row|null{const child=findBySku(products,childSku);if(!child)return null;const parentId=Number(child.produto_pai_id);if(!Number.isInteger(parentId)||parentId<=0)return null;return products.find(p=>Number(p.id)===parentId)??null;}
export function normalizarTipoMovimentacao(value:unknown):'entrada'|'saida'|'transferencia'|'ajuste'|null{const v=normal(value);if(v==='ENTRADA')return 'entrada';if(v==='SAIDA')return 'saida';if(v==='TRANSFERENCIA')return 'transferencia';if(v==='AJUSTE')return 'ajuste';return null;}
export function validarQuantidadeMovimentacao(tipoRaw:unknown,quantidadeRaw:unknown){const tipo=normalizarTipoMovimentacao(tipoRaw),quantidade=parseNumber(quantidadeRaw);if(!tipo)throw new HttpError(422,'Tipo de movimentação inválido.');if(quantidade===null||!Number.isFinite(quantidade))throw new HttpError(422,'Quantidade de movimentação inválida.');if(tipo!=='ajuste'&&quantidade<=0)throw new HttpError(422,'Entrada, saída e transferência exigem quantidade positiva.');if(tipo==='ajuste'&&quantidade===0)throw new HttpError(422,'Ajuste com quantidade zero é inválido.');return{tipo,quantidade};}
export function calcularDeltaSaldo(quantidadeAtual:number,quantidadeAlvo:number){if(!Number.isFinite(quantidadeAtual)||quantidadeAtual<0)throw new HttpError(422,'Saldo atual inválido.');if(!Number.isFinite(quantidadeAlvo)||quantidadeAlvo<0)throw new HttpError(422,'Saldo alvo inválido.');return quantidadeAlvo-quantidadeAtual;}
function findProductByKey(products:Row[],value:unknown){const k=normal(value);return k?products.find(p=>normal(p.sku)===k||normal(p.codigo_barras)===k)??null:null;}
function findRef(rows:Row[],value:unknown,keys:string[]=['nome','codigo','descricao']){
 const k=normal(value);return k?rows.find(r=>keys.some(key=>normal(r[key])===k))??null:null;
}
function cleanEmpty(obj:Record<string,unknown>){for(const [k,v] of Object.entries(obj))if(v===''||v===undefined||v===null)delete obj[k];return obj;}
export function productImportPayload(m:Record<string,unknown>,extras:Record<string,unknown>,r:Resource,refs:{categorias:Row[];colecoes:Row[];cores:Row[];fornecedores:Row[]}){
 const payload=payloadProduto(m,extras,refs,r);
 if(m.formato!==undefined&&m.formato!==null&&String(m.formato).trim()!==''&&field(r,'formato'))payload.formato=m.formato;
 if(m.ativo!==undefined&&m.ativo!==null&&String(m.ativo).trim()!==''&&field(r,'ativo'))payload.ativo=m.ativo;
 if(m.peso_g!==undefined&&m.peso_g!==null&&String(m.peso_g).trim()!==''&&field(r,'peso_g'))payload.peso_g=parseNum(m.peso_g);
 if(m.custo_aquisicao!==undefined&&m.custo_aquisicao!==null&&String(m.custo_aquisicao).trim()!==''&&field(r,'custo'))payload.custo=parseNum(m.custo_aquisicao);
 if(m.preco_promocional!==undefined&&m.preco_promocional!==null&&String(m.preco_promocional).trim()!==''&&field(r,'preco_promocional'))payload.preco_promocional=parseNum(m.preco_promocional);
 if(m.margem!==undefined&&m.margem!==null&&String(m.margem).trim()!==''&&field(r,'margem'))payload.margem=parseNum(m.margem);
 if(m.tipo!==undefined&&m.tipo!==null&&String(m.tipo).trim()!==''&&field(r,'tipo'))payload.tipo=m.tipo;
 if(m.variacao_tamanho_id!==undefined&&field(r,'variacao_tamanho_id'))payload.variacao_tamanho_id=m.variacao_tamanho_id;
 const preservados={...extras};for(const [key,rows] of [['categoria',refs.categorias],['colecao',refs.colecoes],['cor',refs.cores],['fornecedor',refs.fornecedores]] as const)if(m[key]!==undefined&&!findByName(rows,m[key]))preservados[key+'_origem']=m[key];for(const k of ['custo_fabricacao','custo_adicional','imposto','margem'])if(m[k]!==undefined&&!field(r,k))preservados[k+'_origem']=m[k];
 // Preserva TODO campo canônico mapeado que não tem coluna própria no ERP
 // (referência comercial, código-base, família, EAN auxiliar, política
 // comercial, condições de preço, quantidade de origem, descrição livre…).
 // Nada é descartado em silêncio na materialização de pais e variantes.
 const controles=new Set(['sku','sku_pai','nome','razao_social','pessoa','tipo_cliente','contato','insumo','custo_medio','tipo','categoria','colecao','cor','fornecedor','email','telefone','cnpj_cpf','variacao_tamanho_id','ativo','formato']);
 for(const [key,value] of Object.entries(m)){
  if(field(r,key)||controles.has(key)||key.endsWith('_origem'))continue;
  if(value===undefined||value===null||String(value).trim()==='')continue;
  preservados[key+'_origem']=value;
 }
 if(field(r,'atributos_adicionais'))payload.atributos_adicionais=preservados;
 return cleanEmpty(payload);
}
async function auditImport(s:any,tx:Tx,actor:Actor,empresaId:number,r:Resource,rowId:number,source:{sessionId:string;sheet:string;line:number;sha:string;operation:string;key?:string}){
 await s.audit({usuario_id:actor.id??null,usuario:actor.name,acao:'importar',recurso:r.key,registro_id:rowId,descricao:'Importação universal: '+source.operation,empresa_id:empresaId,dados:{sessao:source.sessionId,arquivo_sha256:source.sha,aba:source.sheet,linha:source.line,chave:source.key??null,operacao:source.operation}},tx);
}

async function executarImportacaoUniversal(req:Request,res:Response,options:OpcoesExecucao={}):Promise<any>{
 const user=currentUser(req);if(!user)throw new HttpError(403,'Usuário sem empresa ativa para executar importação.');
 const empresaId=Number(user.empresa_id);if(!Number.isInteger(empresaId)||empresaId<=0)throw new HttpError(403,'Usuário sem empresa ativa para executar importação.');
 const id=String(req.params?.id||'');
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw new HttpError(400,'ID de sessão inválido.');
 const s=getStore();if(s.kind!=='postgres')throw new HttpError(503,'Executor universal exige sessão persistida no PostgreSQL.');
 let completed:any=null;
 try{
  completed=await s.transaction(async(tx)=>{
   if(!tx)throw new HttpError(503,'Transação PostgreSQL indisponível.');
   const lock=await tx.query(`SELECT id,empresa_id,usuario_id,status,versao,sha256,interpretacao,reconciliacao,preview,inventario_abas,resultado,arquivo_original,nome_arquivo
    FROM importacao_universal_sessoes WHERE id=$1 AND empresa_id=$2 AND usuario_id=$3 FOR UPDATE`,[id,empresaId,user.id]);
   if(!lock.rows.length)throw new HttpError(404,'Sessão não encontrada.');
   const session=lock.rows[0] as Session;
   if(session.status==='concluido'||session.status==='importado')return{alreadyCompleted:true,result:session.resultado,versao:Number(session.versao)};
   if(session.status!=='aprovado'&&!(options.lote&&session.status==='importando'))throw new HttpError(409,'Somente sessões aprovadas podem executar. Status atual: '+session.status);
   const interpret=session.interpretacao||{},confirmed=interpret.mapeamentoConfirmado,recon=session.reconciliacao,approval=session.preview?.aprovacao;
   if(!confirmed||!recon||!approval?.hash||!Array.isArray(recon.divergencias))throw new HttpError(409,'Checkpoint de aprovação incompleto. Reconcile e aprove novamente.');
   const hash=hashAprovacaoImportacaoUniversal(session.id,empresaId,String(session.sha256),Number(approval.versao),confirmed,recon);
   if(hash!==approval.hash)throw new HttpError(409,'Hash da aprovação não corresponde aos dados persistidos. Reconcile e aprove novamente.');
   const blocking=recon.divergencias.filter((d:any)=>BLOQUEADORES.has(String(d.tipo)));
   const pendingDependencies=(recon.dependencias||[]).filter((d:any)=>['sku','variacao','estoque','preco','movimentacao'].includes(String(d.tipo))&&d.estado==='pendente'&&Array.isArray(d.bloqueios)&&d.bloqueios.length>0);
   if(blocking.length||pendingDependencies.length)throw new HttpError(409,'Importação bloqueada por divergências ou dependências pendentes.',{bloqueadores:blocking,dependencias:pendingDependencies});
   const started=await tx.query(`UPDATE importacao_universal_sessoes SET status='importando',importacao_iniciada_em=COALESCE(importacao_iniciada_em,now()),atualizado_em=now() WHERE id=$1 AND empresa_id=$2 AND usuario_id=$3 AND ${options.lote?'status IN (\'aprovado\',\'importando\')':'status=\'aprovado\''} AND versao=$4 RETURNING id`,[id,empresaId,user.id,Number(session.versao)]);if(!started.rows.length)throw new HttpError(409,'A sessão perdeu o gate de execução; nenhuma gravação foi iniciada.');
   if(normalizarDestinoImportacao(interpret.destino)==='politica_comercial'){
    const {enfileirarExecucaoPoliticaComercial}=await import('./importacaoUniversalPolitica');
    const bytes=session.arquivo_original instanceof Buffer?session.arquivo_original:Buffer.from((session as any).arquivo_original||[]);
    const hash=createHash('sha256').update(bytes).digest('hex');
    if(hash!==String(session.sha256).trim())throw new HttpError(409,'Arquivo original alterado; execução bloqueada.');
    const enfileirado=await enfileirarExecucaoPoliticaComercial(user,id,String((session as any).nome_arquivo),bytes.toString('base64'),tx);
    await tx.query(`UPDATE importacao_universal_sessoes SET versao=versao+1,atualizado_em=now() WHERE id=$1 AND empresa_id=$2`,[id,empresaId]);
    return {alreadyCompleted:false,aguardandoJob:true,jobId:enfileirado.jobId,
     result:{version:1,sessionId:id,jobId:enfileirado.jobId,status:'processando',summary:{total:0,created:0,updated:0,skipped:0},atomic:true,idempotent:true},
     versao:Number(session.versao)+1};
   }
   const mappings:Mapping[]=confirmed.mapeamentos||[],entities:any[]=confirmed.entidades||[],relations:Relation[]=confirmed.relacionamentos||[];
   const incluirLinha=(aba:string,linha:number)=>!options.lote||options.lote.referencias.has(`${aba}::${linha}`);
   const rowsBySheet=new Map<string,SheetRow[]>((session.inventario_abas||[]).map((a:any)=>[String(a.nome),(Array.isArray(a.linhas)?a.linhas:[]).filter((row:any)=>incluirLinha(String(a.nome),Number(row.linhaOrigem)))]));
   const types=['produto','sku','variacao','preco','estoque','movimentacao','cliente','fornecedor','insumo','tabela_generica'];
   const report:{total:number;criados:number;atualizados:number;ignorados:number;porEntidade:Record<string,{criados:number;atualizados:number;ignorados:number}>;linhas:any[];iniciadoEm:string;finalizadoEm?:string}={total:0,criados:0,atualizados:0,ignorados:0,porEntidade:{},linhas:[],iniciadoEm:new Date().toISOString()};
   for(const t of types)report.porEntidade[t]={criados:0,atualizados:0,ignorados:0};
   const sessionMeta={id,sha:String(session.sha256)};
   const entityRows=entities.flatMap(e=>types.includes(String(e.tipo))?(rowsBySheet.get(String(e.aba))||[]).map(row=>({aba:String(e.aba),tipo:String(e.tipo),row})):[]);
   report.total=entityRows.length;
   // Plano de hierarquia aprovado: pais + variantes resolvidos a partir dos
   // próprios registros. As linhas cobertas por ele NÃO passam pelos laços
   // genéricos (evita criar produto duas vezes) e são materializadas abaixo.
   const planoHierarquia=((recon as any)?.hierarquia??(confirmed as any)?.hierarquia??null) as any;
   const chaveLinha=(aba:string,linha:number)=>`${aba}::${linha}`;
   const tipoEntidadePorAba=new Map<string,string>(entities.map((e:any)=>[String(e.aba),String(e.tipo)]));
   const chavesHierarquia=new Set<string>();
   const familiasHierarquia:any[]=Array.isArray(planoHierarquia?.familias)?planoHierarquia.familias:[];
   const independentesHierarquia:any[]=Array.isArray(planoHierarquia?.independentes)?planoHierarquia.independentes:[];
   if(options.lote&&familiasHierarquia.length)throw new HttpError(409,'Importação em lotes não pode dividir uma família hierárquica; use o executor atômico do adaptador.');
   const abasHierarquia=new Set<string>(Object.entries(planoHierarquia?.porAba??{})
    .filter(([aba,r]:any)=>r?.aplicavel&&r?.resolvida&&TIPOS_CATALOGO_HIERARQUIA.has(tipoEntidadePorAba.get(aba)??''))
    .map(([aba])=>aba));
   for(const familia of familiasHierarquia){
    if(!abasHierarquia.has(familia.aba))continue;
    for(const variante of familia.variantes??[])if(abasHierarquia.has(variante.aba))chavesHierarquia.add(chaveLinha(variante.aba,variante.linha));
    for(const linhaPai of familia.linhasPai??[])if(abasHierarquia.has(linhaPai.aba))chavesHierarquia.add(chaveLinha(linhaPai.aba,linhaPai.linha));
   }
   for(const ind of independentesHierarquia)if(abasHierarquia.has(ind.aba))chavesHierarquia.add(chaveLinha(ind.aba,ind.linha));
   const linhaCobertaPelaHierarquia=(x:any)=>TIPOS_CATALOGO_HIERARQUIA.has(x.tipo)
    &&abasHierarquia.has(x.aba)&&chavesHierarquia.has(chaveLinha(x.aba,x.row.linhaOrigem));
   const linhasHierarquia=entityRows.filter(linhaCobertaPelaHierarquia);
   const linhasNormais=entityRows.filter(x=>!linhaCobertaPelaHierarquia(x));
   const itemPorChave=new Map<string,any>(linhasHierarquia.map(x=>[chaveLinha(x.aba,x.row.linhaOrigem),x]));
   const itemDaHierarquia=(aba:string,linha:number):any=>itemPorChave.get(chaveLinha(aba,linha))??{aba,tipo:'produto',row:(rowsBySheet.get(aba)??[]).find(r=>r.linhaOrigem===linha)};
   const productosResource=getResource('produtos')!,stockResource=getResource('estoques')!,movementResource=getResource('movimentacoes')!;
   const productRows=linhasNormais.filter(x=>x.tipo==='produto');
   // SKU-only tabs are dependent identifiers; they materialize as child SKUs, not duplicate parent products.
   const variationRows=linhasNormais.filter(x=>['sku','variacao'].includes(x.tipo));
   const priceRows=linhasNormais.filter(x=>x.tipo==='preco');
   const requiredConditionCodes=requiredConditionCodesFromMappedRows([...productRows,...priceRows,...linhasHierarquia].map(item=>mapSheetRow(item.row,item.aba,mappings)));
   if(requiredConditionCodes.length){
    const catalog=await tx.query('SELECT codigo FROM condicoes_pagamento WHERE empresa_id=$1 AND ativo=true AND codigo=ANY($2::text[])',[empresaId,requiredConditionCodes]);
    const availableCodes=new Set(catalog.rows.map((r:any)=>String(r.codigo)));
    const missing=missingConditionCodes(requiredConditionCodes,availableCodes);
    if(missing.length)throw new HttpError(409,'Condicoes comerciais ausentes/inativas no cadastro da empresa: '+missing.join(', ')+'. Cadastre ou ative os codigos antes de aprovar a previa.',{condicoesAusentes:missing});
   }
   const stockRows=linhasNormais.filter(x=>x.tipo==='estoque');
   const movementRows=linhasNormais.filter(x=>x.tipo==='movimentacao');
   const customerRows=linhasNormais.filter(x=>x.tipo==='cliente'),supplierRows=linhasNormais.filter(x=>x.tipo==='fornecedor'),inputRows=linhasNormais.filter(x=>x.tipo==='insumo');
   const products=await fetchAll(s,productosResource,empresaId,tx);
   const refs={categorias:await fetchAll(s,getResource('categorias')!,empresaId,tx),colecoes:await fetchAll(s,getResource('colecoes')!,empresaId,tx),cores:await fetchAll(s,getResource('cores')!,empresaId,tx),fornecedores:await fetchAll(s,getResource('fornecedores')!,empresaId,tx)};
   const tamanhos=await fetchAll(s,getResource('tamanhos')!,empresaId,tx),locais=await fetchAll(s,getResource('locais')!,empresaId,tx);
   const tamanhosMap=new Map(tamanhos.map(t=>[normal(t.codigo),t])),locaisMap=new Map(locais.filter(l=>l.empresa_id===empresaId&&l.ativo!==false).map(l=>[normal(l.nome),l]));
   const processResult=(tipo:string,aba:string,linha:number,acao:'criados'|'atualizados'|'ignorados',idRegistro?:number,detalhe?:string)=>{
    report[acao]++;report.porEntidade[tipo][acao]++;
    report.linhas.push({entidade:tipo,aba,linha,acao,id:idRegistro??null,detalhe:detalhe??null});
   };
   const persistConditionPrices=async(item:any,mapped:Record<string,unknown>,product:Row)=>{
    let count=0;
    for(const cp of UNIVERSAL_CONDITION_PRICE_FIELDS){
     const raw=mapped[cp.field];if(raw===undefined||raw===null||String(raw).trim()==='')continue;
     const preco=parseNum(raw);if(preco<0)throw new HttpError(422,`Negative condition price (${cp.field}) at ${item.aba} row ${item.row.linhaOrigem}.`);
     const marginRaw=cp.marginField?mapped[cp.marginField]:undefined,margem=marginRaw===undefined||marginRaw===null||String(marginRaw).trim()===''?null:normalizarMargemPercentual(marginRaw);
     await persistUniversalConditionPrice(tx,{empresaId,produtoId:Number(product.id),canal:cp.canal,condicao:cp.condicao,preco,quantidadeMinima:cp.min,margemPct:margem,criadoPor:Number(user.id),regraCalculo:{origemPlanilha:item.aba,linha:item.row.linhaOrigem,campoPreco:cp.field,condicao:cp.condicao,quantidadeMinima:cp.min,marginSource:cp.marginField??null}});
     count++;
    }
    return count;
   };

   /**
    * Gravação canônica de produto (simples, pai ou linha independente).
    * Compartilhada pelo catálogo comum e pela materialização da hierarquia:
    * mesmas validações, mesma auditoria, mesma idempotência por SKU.
    */
   const gravarProduto=async(item:any,mapped:Record<string,unknown>,opcoes:{sku?:string;nome?:string;formato?:string;semCodigoBarras?:boolean;condicoes?:boolean}={})=>{
    const sku=opcoes.sku??String(mapped.sku??'').trim();
    if(!sku||!String(mapped.nome??opcoes.nome??'').trim())throw new HttpError(422,`Produto/SKU incompleto em ${item.aba} linha ${item.row.linhaOrigem}: SKU e nome são obrigatórios.`);
    const fontesCusto=['custo','custo_aquisicao','custo_fabricacao'].filter(k=>mapped[k]!==undefined&&mapped[k]!==null&&String(mapped[k]).trim()!=='');if(fontesCusto.length>1)throw new HttpError(422,`Mais de uma coluna de custo foi mapeada para o mesmo produto (${item.aba} linha ${item.row.linhaOrigem}); resolva a ambiguidade antes de importar.`);
    const payload=productImportPayload(mapped,buildExtraAttributes(item.row.valores,item.aba,mappings),productosResource,refs);
    if(opcoes.sku)payload.sku=sku;
    if(opcoes.nome)payload.nome=opcoes.nome;
    if(opcoes.formato)payload.formato=opcoes.formato;
    if(opcoes.semCodigoBarras)delete payload.codigo_barras;
    const existing=findBySku(products,sku);
    if(existing){
     if(payload.atributos_adicionais&&existing.atributos_adicionais&&typeof existing.atributos_adicionais==='object')payload.atributos_adicionais={...existing.atributos_adicionais,...payload.atributos_adicionais};
     const data=validatePayload(productosResource,preserveNonzeroBasePrices(existing,payload),'update');
     await validarReferenciasDaEmpresa(productosResource,data,{empresaId,consolidado:false,permitidas:[empresaId]},(target,targetId,empresa,t)=>s.findOneWhere(target,{id:targetId,empresa_id:empresa},t),tx);
     const updated=await s.update(productosResource,Number(existing.id),data,tx);
     if(!updated)throw new HttpError(409,`Produto ${sku} deixou de existir durante a importação.`);
     await auditImport(s,tx,user as Actor,empresaId,productosResource,Number(existing.id),{sessionId:id,sheet:item.aba,line:item.row.linhaOrigem,sha:sessionMeta.sha,operation:'produto atualizado',key:sku});
     Object.assign(existing,updated);
     const conditions=opcoes.condicoes===false?0:await persistConditionPrices(item,mapped,existing);
     processResult(item.tipo,item.aba,item.row.linhaOrigem,'atualizados',Number(existing.id),`${sku}; ${conditions} commercial conditions persisted`);
     return existing;
    }
    const created=await createRecord(productosResource,payload,user as Actor,{escopo:escopoDe(user as any),tx});
    products.push(created);
    await auditImport(s,tx,user as Actor,empresaId,productosResource,Number(created.id),{sessionId:id,sheet:item.aba,line:item.row.linhaOrigem,sha:sessionMeta.sha,operation:'produto criado',key:sku});
    const conditions=opcoes.condicoes===false?0:await persistConditionPrices(item,mapped,created);
    processResult(item.tipo,item.aba,item.row.linhaOrigem,'criados',Number(created.id),`${sku}; ${conditions} commercial conditions persisted`);
    return created;
   };

   for(const item of productRows)await gravarProduto(item,mapSheetRow(item.row,item.aba,mappings));
   const findParentForSheet=(aba:string,row:SheetRow,preferRelation=false):Row|null=>{
    const direct=mapSheetRow(row,aba,mappings),directProduct=direct.sku?findBySku(products,direct.sku):null;
    if(preferRelation&&direct.sku&&directProduct?.produto_pai_id){const existingParent=resolveExistingVariationParent(products,direct.sku);if(existingParent)return existingParent;}
    if(!preferRelation&&direct.sku&&directProduct)return directProduct;
    for(const rel of relations.filter(r=>r.confirmado)){
     const forward=rel.origemAba===aba,reverse=rel.destinoAba===aba,productSheetCandidate=forward?rel.destinoAba:rel.origemAba;
     const productIsEntity=entities.some((e:any)=>e.aba===productSheetCandidate&&['produto','sku'].includes(String(e.tipo)));if(!(forward||reverse)||!productIsEntity)continue;
     const sourceVal=rowValue(row,forward?rel.campoOrigem:rel.campoDestino);if(sourceVal===undefined||sourceVal===null||String(sourceVal).trim()==='')continue;
     const productSheet=forward?rel.destinoAba:rel.origemAba,productField=forward?rel.campoDestino:rel.campoOrigem;
     const productSheetRows=rowsBySheet.get(productSheet)||[];
     const match=productSheetRows.find(d=>normal(rowValue(d,productField))===normal(sourceVal));if(!match)continue;
     const destMapped=mapSheetRow(match,productSheet,mappings);
     const found=findProductByKey(products,destMapped.sku??destMapped.codigo_barras??rowValue(match,productField));if(found)return found;
    }
    if(direct.sku){if(preferRelation&&directProduct?.produto_pai_id)return null;return directProduct;}
    return null;
   };
   // ==================================================================
   // MATERIALIZAÇÃO DA HIERARQUIA (núcleo universal)
   // Família resolvida ⇒ 1 produto-pai + 1 produto filho por combinação
   // válida de cor × tamanho, com SKU, EAN, códigos, custo, preços e
   // condições comerciais preservados. Idempotente por SKU e por vínculo.
   // Conflitos reais aparecem na prévia e só as linhas afetadas são
   // ignoradas — a importação das demais famílias não é bloqueada.
   // ==================================================================
   for(const familia of familiasHierarquia){
    const linhasFamilia=[...(familia.variantes??[]),...(familia.linhasPai??[])];
    if(!linhasFamilia.length||!linhasFamilia.every((l:any)=>abasHierarquia.has(l.aba)))continue;
    const primeira=familia.variantes?.[0];
    const primeiroItem=primeira?itemDaHierarquia(primeira.aba,primeira.linha):null;
    const linhaPai=familia.linhasPai?.[0];
    const itemPai=linhaPai?itemDaHierarquia(linhaPai.aba,linhaPai.linha):primeiroItem;
    const ignorarFamilia=(motivo:string)=>{
     for(const v of familia.variantes??[])processResult(itemDaHierarquia(v.aba,v.linha)?.tipo??'produto',v.aba,v.linha,'ignorados',undefined,`Família ${familia.chave}: ${motivo}`);
     for(const l of familia.linhasPai??[])processResult(itemDaHierarquia(l.aba,l.linha)?.tipo??'produto',l.aba,l.linha,'ignorados',undefined,`Família ${familia.chave}: ${motivo}`);
    };
    if(!familia.resolvida){ignorarFamilia('conflito de família na prévia; corrija a evidência e reimporte. '+(familia.conflitos??[]).map((c:any)=>c.descricao).join(' '));continue;}
    if(!itemPai?.row||!primeiroItem?.row){ignorarFamilia('linha de origem não localizada no inventário aprovado.');continue;}
    let pai:Row|null=findBySku(products,familia.pai.sku);
    if(pai&&pai.produto_pai_id!=null&&Number(pai.produto_pai_id)>0){ignorarFamilia(`SKU ${familia.pai.sku} já é variação de outro produto no ERP.`);continue;}
    if(!pai){
     const mappedPai=mapSheetRow(itemPai.row,itemPai.aba,mappings);
     pai=await gravarProduto(itemPai,mappedPai,{
      sku:familia.pai.sku,nome:familia.pai.nome,formato:'variacao',
      semCodigoBarras:familia.pai.origem==='inferido',
      condicoes:familia.pai.origem==='linha',
     });
    }else{
     if(String(pai.formato)!=='variacao')await s.update(productosResource,Number(pai.id),{formato:'variacao'},tx);
     if(linhaPai){
      const mappedPai=mapSheetRow(itemPai.row,itemPai.aba,mappings);
      const payloadPai=productImportPayload(mappedPai,buildExtraAttributes(itemPai.row.valores,itemPai.aba,mappings),productosResource,refs);
      payloadPai.sku=familia.pai.sku;payloadPai.nome=familia.pai.nome;payloadPai.formato='variacao';
      if(familia.pai.origem==='inferido')delete payloadPai.codigo_barras;
      if(payloadPai.atributos_adicionais&&pai.atributos_adicionais&&typeof pai.atributos_adicionais==='object')payloadPai.atributos_adicionais={...pai.atributos_adicionais,...payloadPai.atributos_adicionais};
      const atualizado=await s.update(productosResource,Number(pai.id),validatePayload(productosResource,preserveNonzeroBasePrices(pai,payloadPai),'update'),tx);
      Object.assign(pai,atualizado??{});
      if(familia.pai.origem==='linha')await persistConditionPrices(itemPai,mappedPai,pai);
     }
     processResult('produto',itemPai.aba,itemPai.row.linhaOrigem,'atualizados',Number(pai.id),`Produto-pai ${familia.pai.sku} identificado/reutilizado; ${familia.totalVariantes} variante(s).`);
    }
    for(const v of familia.variantes??[]){
     const item=itemDaHierarquia(v.aba,v.linha);
     if(!item?.row){processResult('produto',v.aba,v.linha,'ignorados',undefined,'Linha de variante não localizada no inventário aprovado.');continue;}
     if(v.requerCorrecao){processResult(item.tipo,v.aba,v.linha,'ignorados',undefined,`Conflito de vínculo: ${(v.conflitos??[]).join(' ')||'família ambígua'}`);continue;}
     const mapped=mapSheetRow(item.row,item.aba,mappings);
     if(normal(v.sku)===normal(pai.sku)){processResult(item.tipo,v.aba,v.linha,'ignorados',Number(pai.id),'SKU corresponde ao próprio produto-pai; nenhum filho duplicado.');continue;}
     const size=resolveMappedVariationSize(tamanhos,mapped.tamanho,mapped.variacao_tamanho_id,empresaId);
     const colorRaw=mapped.cor;
     const color=(colorRaw===undefined||String(colorRaw).trim()==='')?null:findRef(refs.cores,colorRaw,['nome','codigo']);
     const payload=productImportPayload(mapped,buildExtraAttributes(item.row.valores,item.aba,mappings),productosResource,refs);
     payload.sku=v.sku;
     payload.nome=String(mapped.nome??'').trim()||v.nome||String(pai.nome??v.sku);
     payload.formato='variacao';
     payload.cor=colorRaw===undefined||String(colorRaw).trim()===''?(pai.cor??null):String(colorRaw).trim();
     payload.cor_id=color?.id??pai.cor_id??null;
     delete payload.variacao_tamanho_id; // campo readonly: aplicado no vínculo abaixo
     const chave=v.chaveVariacao||[normal(payload.cor),normal(size?.codigo??size?.nome??mapped.tamanho)].filter(Boolean).join('|')||v.sku;
     const existing=findBySku(products,v.sku);
     if(existing&&existing.produto_pai_id!=null&&Number(existing.produto_pai_id)>0&&Number(existing.produto_pai_id)!==Number(pai.id)){
      processResult(item.tipo,v.aba,v.linha,'ignorados',Number(existing.id),`SKU ${v.sku} já é filho de outro produto no ERP; conflito exibido na prévia.`);continue;
     }
     let child:Row;
     if(existing){
      if(payload.atributos_adicionais&&existing.atributos_adicionais&&typeof existing.atributos_adicionais==='object')payload.atributos_adicionais=mergeExtraAttributes(existing.atributos_adicionais,payload.atributos_adicionais as Record<string,unknown>);
      const data=validatePayload(productosResource,preserveNonzeroBasePrices(existing,payload),'update');
      const updated=await s.update(productosResource,Number(existing.id),data,tx);
      if(!updated)throw new HttpError(409,`Variação ${v.sku} não pôde ser atualizada.`);
      const linked=await s.update(productosResource,Number(existing.id),{produto_pai_id:Number(pai.id),variacao_chave:chave,variacao_tamanho_id:size?.id??null},tx);
      Object.assign(existing,updated,linked??{});child=existing;
     }else{
      child=await createRecord(productosResource,payload,user as Actor,{escopo:escopoDe(user as any),tx});
      child=(await s.update(productosResource,Number(child.id),{produto_pai_id:Number(pai.id),variacao_chave:chave,variacao_tamanho_id:size?.id??null},tx))??child;
      products.push(child);
     }
     const conditions=await persistConditionPrices(item,mapped,child);
     await auditImport(s,tx,user as Actor,empresaId,productosResource,Number(child.id),{sessionId:id,sheet:v.aba,line:v.linha,sha:sessionMeta.sha,operation:'variação criada/atualizada',key:v.sku});
     processResult(item.tipo,v.aba,v.linha,existing?'atualizados':'criados',Number(child.id),`${v.sku} → pai ${familia.pai.sku}; ${chave}; EAN ${String(mapped.codigo_barras??'—')}; ${conditions} condição(ões) comercial(is)`);
    }
   }
   // Produtos sem evidência de família continuam independentes (cenário D).
   for(const ind of independentesHierarquia){
    if(!abasHierarquia.has(ind.aba))continue;
    const item=itemDaHierarquia(ind.aba,ind.linha);
    if(!item?.row)continue;
    if(!ind.sku){processResult(item.tipo,ind.aba,ind.linha,'ignorados',undefined,'Produto independente sem SKU na origem.');continue;}
    await gravarProduto(item,mapSheetRow(item.row,item.aba,mappings),{sku:ind.sku,nome:ind.nome||ind.sku});
   }
   for(const item of variationRows){
    const mapped=mapSheetRow(item.row,item.aba,mappings),parent=findParentForSheet(item.aba,item.row,true),sku=String(mapped.sku??'').trim();
    if(!parent||!sku)throw new HttpError(422,`SKU/variação sem SKU ou produto-pai resolvido em ${item.aba} linha ${item.row.linhaOrigem}.`);
    if(normal(sku)===normal(parent.sku)){processResult(item.tipo,item.aba,item.row.linhaOrigem,'ignorados',Number(parent.id),'SKU corresponde ao próprio produto-pai; vínculo de referência, nenhum filho duplicado criado.');continue;}
    const sizeRaw=mapped.tamanho,size=resolveMappedVariationSize(tamanhos,sizeRaw,mapped.variacao_tamanho_id,empresaId);
    const colorRaw=mapped.cor,color= colorRaw===undefined||String(colorRaw).trim()===''?null:findRef(refs.cores,colorRaw,['nome','codigo']),cor=colorRaw===undefined||String(colorRaw).trim()===''?parent.cor:colorRaw;
    const chave=[normal(cor),normal(size?.codigo??size?.nome??sizeRaw)].filter(Boolean).join('|')||sku;
    const existing=findBySku(products,sku);
    const childPayload:Record<string,unknown>={sku,nome:String(mapped.nome??'').trim()||String(parent.nome??sku),formato:'simples',origem_dados:'importacao',cor:cor??null,cor_id:color?.id??parent.cor_id??null,variacao_tamanho_id:size?.id??null};
    for(const inherited of ['categoria_id','colecao_id','custo','preco_venda','preco_atacado','atacado_min_qtd','marca','descricao','composicao','material','modelagem','genero','tipo','grade_id'])if(parent[inherited]!==undefined&&parent[inherited]!==null)childPayload[inherited]=parent[inherited];
    if(field(productosResource,'codigo_barras')&&mapped.codigo_barras)childPayload.codigo_barras=mapped.codigo_barras;
    if(field(productosResource,'atributos_adicionais'))childPayload.atributos_adicionais=buildExtraAttributes(item.row.valores,item.aba,mappings);
    let child:Row;
    if(existing){
     if(Number(existing.produto_pai_id)!==Number(parent.id))throw new HttpError(409,`SKU ${sku} já existe, mas não é filho do produto ${parent.sku}.`);
     if(childPayload.atributos_adicionais&&typeof childPayload.atributos_adicionais==='object'&&!Array.isArray(childPayload.atributos_adicionais))childPayload.atributos_adicionais=mergeExtraAttributes(existing.atributos_adicionais,childPayload.atributos_adicionais as Record<string,unknown>);const guardedChildPayload=preserveNonzeroBasePrices(existing,childPayload),data=validatePayload(productosResource,guardedChildPayload,'update'),updated=await s.update(productosResource,Number(existing.id),data,tx);if(!updated)throw new HttpError(409,`Variação ${sku} não pôde ser atualizada.`);const linked=await s.update(productosResource,Number(existing.id),{produto_pai_id:Number(parent.id),variacao_chave:chave,variacao_tamanho_id:size?.id??null},tx);Object.assign(existing,updated,linked||{});child=existing;
     processResult(item.tipo,item.aba,item.row.linhaOrigem,'atualizados',Number(child.id),sku);
    }else{
     child=await createRecord(productosResource,childPayload,user as Actor,{escopo:escopoDe(user as any),tx});
     child=(await s.update(productosResource,Number(child.id),{produto_pai_id:Number(parent.id),variacao_chave:chave,variacao_tamanho_id:size?.id??null},tx))??child;
     products.push(child);processResult(item.tipo,item.aba,item.row.linhaOrigem,'criados',Number(child.id),sku);
    }
    if(String(parent.formato)!=='variacao')await s.update(productosResource,Number(parent.id),{formato:'variacao'},tx);
    await auditImport(s,tx,user as Actor,empresaId,productosResource,Number(child.id),{sessionId:id,sheet:item.aba,line:item.row.linhaOrigem,sha:sessionMeta.sha,operation:'variação criada/atualizada',key:sku});
   }

   for(const item of priceRows){
    const mapped=mapSheetRow(item.row,item.aba,mappings),product=findParentForSheet(item.aba,item.row);
    if(!product)throw new HttpError(422,`Preço sem produto resolvido em ${item.aba} linha ${item.row.linhaOrigem}.`);
    const fontesCusto=['custo','custo_aquisicao','custo_fabricacao'].filter(k=>mapped[k]!==undefined&&mapped[k]!==null&&String(mapped[k]).trim()!=='');if(fontesCusto.length>1)throw new HttpError(422,`Mais de uma coluna de custo foi mapeada para o mesmo produto (${item.aba} linha ${item.row.linhaOrigem}); resolva a ambiguidade.`);
    const priceFields=['custo','custo_aquisicao','preco_venda','preco_atacado','preco_promocional','qtd_min_atacado'];
    const data:Record<string,unknown>={},extras:Record<string,unknown>={};
    for(const f of priceFields)if(mapped[f]!==undefined&&mapped[f]!==null&&String(mapped[f]).trim()!==''){const target=f==='custo_aquisicao'?'custo':f==='qtd_min_atacado'?'atacado_min_qtd':f;if(field(productosResource,target))data[target]=mapped[f];}
    for(const k of ['custo_fabricacao','custo_adicional','imposto','margem'])if(mapped[k]!==undefined&&!field(productosResource,k))extras[k+'_origem']=mapped[k];
    if(Object.keys(extras).length&&field(productosResource,'atributos_adicionais'))data.atributos_adicionais={...(product.atributos_adicionais&&typeof product.atributos_adicionais==='object'?product.atributos_adicionais:{}),...extras};
    const conditionRowsUpserted=await persistConditionPrices(item,mapped,product);
    const basePriceSafeData=preserveNonzeroBasePrices(product,data);
    if(!Object.keys(basePriceSafeData).length&&!conditionRowsUpserted){processResult(item.tipo,item.aba,item.row.linhaOrigem,'ignorados',Number(product.id),'Nenhum campo de preço reconhecido.');continue;}
    if(Object.keys(basePriceSafeData).length){
     const validated=validatePayload(productosResource,basePriceSafeData,'update');
     await validarReferenciasDaEmpresa(productosResource,validated,{empresaId,consolidado:false,permitidas:[empresaId]},(target,targetId,empresa,t)=>s.findOneWhere(target,{id:targetId,empresa_id:empresa},t),tx);
     const updated=await s.update(productosResource,Number(product.id),validated,tx);if(!updated)throw new HttpError(409,'Produto desapareceu durante a atualização de preços.');
     Object.assign(product,updated);
    }
    await auditImport(s,tx,user as Actor,empresaId,productosResource,Number(product.id),{sessionId:id,sheet:item.aba,line:item.row.linhaOrigem,sha:sessionMeta.sha,operation:'preço/condições atualizados',key:String(product.sku)});
    processResult(item.tipo,item.aba,item.row.linhaOrigem,'atualizados',Number(product.id),`${String(product.sku)}; ${conditionRowsUpserted} condições comerciais`);
   }
   for(const item of movementRows){
    const mapped=mapSheetRow(item.row,item.aba,mappings),product=findParentForSheet(item.aba,item.row);
    if(mapped.data!==undefined&&mapped.data!==null&&String(mapped.data).trim()!==''&&field(movementResource,'data')?.readonly)throw new HttpError(409,`A data de origem da movimentação não pode ser importada: o campo data do ledger ERP é somente leitura e seria substituído pela data de execução (${item.aba} linha ${item.row.linhaOrigem}). Desmarque movimentações históricas ou use migração específica de ledger.`);
    if(!product)throw new HttpError(422,`Movimentação sem produto resolvido em ${item.aba} linha ${item.row.linhaOrigem}.`);
    const local=findRef(locais,String(mapped.local??''),['nome']);
    if(!local||Number(local.empresa_id)!==empresaId||local.ativo===false)throw new HttpError(422,`Local inexistente/inativo na movimentação (${item.aba} linha ${item.row.linhaOrigem}).`);
    const sizeRaw=mapped.tamanho,size=sizeRaw===undefined||String(sizeRaw).trim()===''?null:tamanhosMap.get(normal(sizeRaw));
    if(sizeRaw!==undefined&&String(sizeRaw).trim()!==''&&!size)throw new HttpError(422,`Tamanho inexistente na movimentação (${item.aba} linha ${item.row.linhaOrigem}).`);
    const {tipo,quantidade:qtd}=validarQuantidadeMovimentacao(mapped.tipo,mapped.quantidade);
    const data:Record<string,unknown>={tipo,produto_id:Number(product.id),tamanho_id:size?.id??product.variacao_tamanho_id??null,local:String(local.nome),local_id:Number(local.id),quantidade:qtd,motivo:String(mapped.descricao??mapped.motivo??'Importação universal')};
    if(tipo==='transferencia'){
     const destination=findRef(locais,mapped.local_destino,['nome']);if(!destination||Number(destination.empresa_id)!==empresaId||destination.ativo===false)throw new HttpError(422,`Destino inválido na transferência (${item.aba} linha ${item.row.linhaOrigem}).`);
     data.local_destino=String(destination.nome);data.local_destino_id=Number(destination.id);
    }
    const mov=await lancarMovimentacaoDentro(data,user as Actor,tx,escopoDe(user as any));
    await auditImport(s,tx,user as Actor,empresaId,movementResource,Number(mov.id),{sessionId:id,sheet:item.aba,line:item.row.linhaOrigem,sha:sessionMeta.sha,operation:'movimentação registrada',key:String(product.sku)});
    processResult(item.tipo,item.aba,item.row.linhaOrigem,'criados',Number(mov.id),`${tipo} ${qtd} — ${String(product.sku)}`);
   }
   for(const item of stockRows){
    const mapped=mapSheetRow(item.row,item.aba,mappings),product=findParentForSheet(item.aba,item.row);
    if(!product)throw new HttpError(422,`Saldo sem produto resolvido em ${item.aba} linha ${item.row.linhaOrigem}.`);
    const local=locaisMap.get(normal(mapped.local));
    if(!local||Number(local.empresa_id)!==empresaId||local.ativo===false)throw new HttpError(422,`Local inexistente/inativo no saldo (${item.aba} linha ${item.row.linhaOrigem}).`);
    const sizeRaw=mapped.tamanho,size=sizeRaw===undefined||String(sizeRaw).trim()===''?null:tamanhosMap.get(normal(sizeRaw));
    if(sizeRaw!==undefined&&String(sizeRaw).trim()!==''&&!size)throw new HttpError(422,`Tamanho inexistente no saldo (${item.aba} linha ${item.row.linhaOrigem}).`);
    const sizeId=size?.id??product.variacao_tamanho_id??null,target=parseNumber(mapped.quantidade);
    if(target===null||!Number.isFinite(target))throw new HttpError(422,`Quantidade de saldo inválida (${item.aba} linha ${item.row.linhaOrigem}).`);
    const cell=await s.findOneWhere(stockResource,{empresa_id:empresaId,produto_id:Number(product.id),tamanho_id:sizeId,local_id:Number(local.id)},tx);
    const current=Number(cell?.quantidade??0),delta=calcularDeltaSaldo(current,target);
    if(delta!==0){
     await lancarMovimentacaoDentro({tipo:'ajuste',produto_id:Number(product.id),tamanho_id:sizeId,local:String(local.nome),local_id:Number(local.id),quantidade:delta,motivo:`Importação universal — saldo absoluto ${target}; anterior ${current}`},user as Actor,tx,escopoDe(user as any));
    }
    if(mapped.estoque_min!==undefined&&String(mapped.estoque_min).trim()!==''){
     const minimo=parseNumber(mapped.estoque_min);
     if(minimo===null||minimo<0)throw new HttpError(422,`Estoque mínimo inválido (${item.aba} linha ${item.row.linhaOrigem}).`);
     const atualizado=await s.findOneWhere(stockResource,{empresa_id:empresaId,produto_id:Number(product.id),tamanho_id:sizeId,local_id:Number(local.id)},tx);
     if(atualizado)await s.update(stockResource,Number(atualizado.id),{estoque_min:minimo},tx);
    }
    processResult(item.tipo,item.aba,item.row.linhaOrigem,delta===0?'ignorados':'atualizados',cell?.id===undefined?undefined:Number(cell.id),`Saldo ajustado ${current} → ${target} (delta ${delta})`);
   }

   const genericRows=[...customerRows,...supplierRows,...inputRows];
   const existingGenericRowsByType=new Map<string,Row[]>();
   for(const item of genericRows){
    const mapped=mapSheetRow(item.row,item.aba,mappings),resource=getResource(item.tipo==='cliente'?'clientes':item.tipo==='fornecedor'?'fornecedores':'insumos')!;
    const documentKey=item.tipo==='cliente'?normalizarDocumentoImportacao(mapped.cnpj_cpf):item.tipo==='fornecedor'?normalizarDocumentoImportacao(mapped.cnpj_cpf??mapped.cnpj):'';
    const documentField=item.tipo==='cliente'?'cnpj_cpf':'cnpj';
    const emailKey=String(mapped.email??'').trim().toLowerCase();
    const inputNameKey=item.tipo==='insumo'?normal(mapped.nome):'';
    if(!documentKey&&!emailKey&&!inputNameKey)throw new HttpError(422,'Importacao de '+item.tipo+' exige documento, e-mail ou nome para garantir idempotencia ('+item.aba+' linha '+item.row.linhaOrigem+').');
    let existingRows=existingGenericRowsByType.get(item.tipo);
    if(!existingRows){existingRows=await fetchAll(s,resource,empresaId,tx);existingGenericRowsByType.set(item.tipo,existingRows);}
    const match=documentKey?findByNormalizedDocument(existingRows,documentField,documentKey,empresaId):inputNameKey?existingRows.find(r=>Number(r.empresa_id)===empresaId&&normal(r.nome)===inputNameKey)??null:existingRows.find(r=>Number(r.empresa_id)===empresaId&&String(r.email??'').trim().toLowerCase()===emailKey)??null;
    if(match){processResult(item.tipo,item.aba,item.row.linhaOrigem,'ignorados',Number(match.id),'Registro ja existente; importacao nao sobrescreve dados cadastrais automaticamente.');continue;}
    const payload:Record<string,unknown>={};
    const allowed=new Set(resource.fields.map(f=>f.name));
    for(const [key,value] of Object.entries(mapped)){
     const target=key==='cnpj_cpf'&&item.tipo==='fornecedor'?'cnpj':key==='tipo_cliente'&&item.tipo==='cliente'?'tipo':key;
     if(allowed.has(target)&&value!==undefined&&value!==null&&String(value).trim()!=='')payload[target]=value;
    }
    if(!payload.nome)throw new HttpError(422,`Cadastro ${item.tipo} sem nome (${item.aba} linha ${item.row.linhaOrigem}).`);
    const created=await createRecord(resource,payload,user as Actor,{escopo:escopoDe(user as any),tx});
    existingRows.push(created);
    await auditImport(s,tx,user as Actor,empresaId,resource,Number(created.id),{sessionId:id,sheet:item.aba,line:item.row.linhaOrigem,sha:sessionMeta.sha,operation:item.tipo+' criado',key:documentKey||emailKey});
    processResult(item.tipo,item.aba,item.row.linhaOrigem,'criados',Number(created.id),documentKey||emailKey||inputNameKey);
   }
   for(const item of linhasNormais.filter(x=>x.tipo==='tabela_generica'))processResult(item.tipo,item.aba,item.row.linhaOrigem,'ignorados',undefined,'Tabela genérica: dados mantidos no arquivo original; destino ERP não definido.');
   report.finalizadoEm=new Date().toISOString();
   await s.audit({usuario_id:user.id,usuario:user.name,acao:'importar',recurso:'importacao_universal_sessoes',registro_id:null,descricao:'Importação universal concluída atomically',empresa_id:empresaId,dados:{sessionId:id,fileSha256:sessionMeta.sha,totais:report.porEntidade,summary:{total:report.total,created:report.criados,updated:report.atualizados,skipped:report.ignorados}}},tx);
   const resultPayload={version:1,sessionId:id,fileSha256:sessionMeta.sha,summary:{total:report.total,created:report.criados,updated:report.atualizados,skipped:report.ignorados},entities:report.porEntidade,rows:report.linhas,startedAt:report.iniciadoEm,finishedAt:report.finalizadoEm,atomic:true,idempotent:true};
   if(options.lote)return{alreadyCompleted:false,result:resultPayload,versao:Number(session.versao)};
   const saved=await tx.query(`UPDATE importacao_universal_sessoes SET status='concluido',resultado=$4::jsonb,importacao_iniciada_em=COALESCE(importacao_iniciada_em,now()),importacao_finalizada_em=now(),versao=versao+1,atualizado_em=now(),erro=NULL WHERE id=$1 AND empresa_id=$2 AND usuario_id=$3 AND status='importando' AND versao=$5 RETURNING versao`,[id,empresaId,user.id,JSON.stringify(resultPayload),Number(session.versao)]);
   if(!saved.rows.length)throw new HttpError(409,'A sessão não pôde finalizar por alteração concorrente. A transação foi revertida.');
   return{alreadyCompleted:false,result:resultPayload,versao:Number(saved.rows[0].versao)};
  });
  res.json({id,status:completed.aguardandoJob?'processando':'concluido',idempotente:completed.alreadyCompleted===true,resultado:completed.result,versao:completed.versao,gravacaoAtomica:true,jobId:completed.jobId??null});
 }catch(error:any){
  const message=String(error?.message||error).slice(0,4000);
  if(!options.lote)await queryDb(`UPDATE importacao_universal_sessoes SET status='falhou',erro=$4,resultado=COALESCE(resultado,'{}'::jsonb)||$5::jsonb,atualizado_em=now() WHERE id=$1 AND empresa_id=$2 AND usuario_id=$3 AND status IN ('aprovado','importando')`,[id,empresaId,user.id,message,JSON.stringify({version:1,atomicRollback:true,failedAt:new Date().toISOString(),error:message})]).catch(()=>undefined);
  throw error instanceof HttpError?error:new HttpError(500,'Importação universal falhou. A transação foi revertida.',{detalhe:message});
 }
}

export async function executarImportacaoUniversalHandler(req:Request,res:Response):Promise<void>{
 const user=currentUser(req);const id=String(req.params?.id||'');
 if(user&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){
  const sessionResult=await queryDb(`SELECT id,empresa_id,usuario_id,status,versao,interpretacao,reconciliacao,inventario_abas FROM importacao_universal_sessoes WHERE id=$1 AND empresa_id=$2 AND usuario_id=$3 LIMIT 1`,[id,Number(user.empresa_id),Number(user.id)]);
  const session=sessionResult.rows[0];
  const destino=normalizarDestinoImportacao(session?.interpretacao?.destino);
  const planoHierarquia=session?.reconciliacao?.hierarquia??session?.interpretacao?.mapeamentoConfirmado?.hierarquia;
  const hasHierarchyFamilies=Array.isArray(planoHierarquia?.familias)&&planoHierarquia.familias.length>0;
  const totalLinhas=Array.isArray(session?.inventario_abas)?session.inventario_abas.reduce((total:number,aba:any)=>total+(Array.isArray(aba?.linhas)?aba.linhas.length:0),0):0;
  const deveProcessarEmLotes=totalLinhas>1;
  if(session&&destino!=='politica_comercial'&&!hasHierarchyFamilies&&deveProcessarEmLotes&&(session.status==='aprovado'||session.status==='importando')){
   const {criarLotesImportacaoUniversal,listarLotesImportacaoUniversal}=await import('./importacaoUniversalLotes');
   const transitioned=await queryDb(`UPDATE importacao_universal_sessoes SET status='importando',importacao_iniciada_em=COALESCE(importacao_iniciada_em,now()),atualizado_em=now() WHERE id=$1 AND empresa_id=$2 AND usuario_id=$3 AND status='aprovado' AND versao=$4 RETURNING id`,[id,Number(user.empresa_id),Number(user.id),Number(session.versao)]);
   if(transitioned.rows.length||session.status==='importando'){
    const lotes=await criarLotesImportacaoUniversal({sessaoId:id,empresaId:Number(user.empresa_id),usuarioId:Number(user.id),abas:Array.isArray(session.inventario_abas)?session.inventario_abas:[]});
    const existentes=lotes.length?lotes:await listarLotesImportacaoUniversal(id,Number(user.empresa_id));
    if(!existentes.length){
     await queryDb(`UPDATE importacao_universal_sessoes SET status='concluido',resultado=$3::jsonb,importacao_finalizada_em=now(),versao=versao+1,atualizado_em=now() WHERE id=$1 AND empresa_id=$2 AND status='importando'`,[id,Number(user.empresa_id),JSON.stringify({version:1,sessionId:id,status:'concluido',lotes:{total:0}})]);
    }
    res.status(202).json({id,status:existentes.length?'processando':'concluido',idempotente:session.status==='importando',resultado:{sessionId:id,lotes:existentes.length},gravacaoAtomica:false});
    return;
   }
  }
 }
 await executarImportacaoUniversal(req,res);
}

export async function executarImportacaoUniversalLote(input:{sessaoId:string;actor:AuthUser;referencias:Array<{aba:string;linha:number}>}):Promise<any>{
 const req={params:{id:input.sessaoId},user:input.actor} as unknown as Request;
 const res={json:(_value:unknown)=>undefined} as unknown as Response;
 return executarImportacaoUniversal(req,res,{lote:{referencias:new Set(input.referencias.map((ref)=>`${ref.aba}::${ref.linha}`))}});
}

export async function retryImportacaoUniversalHandler(req:Request,res:Response):Promise<void>{
 const user=currentUser(req);if(!user)throw new HttpError(403,'Usuário sem empresa ativa para retomar importação.');const empresaId=Number(user.empresa_id);if(!Number.isInteger(empresaId)||empresaId<=0)throw new HttpError(403,'Usuário sem empresa ativa para retomar importação.');
 const id=String(req.params?.id||'');if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw new HttpError(400,'ID de sessão inválido.');
 const result=await queryDb(`SELECT id,status,versao,sha256,interpretacao,reconciliacao,preview FROM importacao_universal_sessoes WHERE id=$1 AND empresa_id=$2 AND usuario_id=$3 LIMIT 1`,[id,empresaId,user.id]);
 if(!result.rows.length)throw new HttpError(404,'Sessão não encontrada.');
 const row=result.rows[0];if(row.status!=='falhou')throw new HttpError(409,'Somente uma importação com falha pode ser retomada.');
 const approval=row.preview?.aprovacao,confirmed=row.interpretacao?.mapeamentoConfirmado,recon=row.reconciliacao;
 if(!approval?.hash||!confirmed||!recon)throw new HttpError(409,'Checkpoint de aprovação ausente; faça uma nova reconciliação e aprovação.');
 const hash=hashAprovacaoImportacaoUniversal(row.id,empresaId,String(row.sha256),Number(approval.versao),confirmed,recon);
 if(hash!==approval.hash)throw new HttpError(409,'A aprovação não corresponde mais aos dados. Reconcile e aprove novamente.');
 const saved=await queryDb(`UPDATE importacao_universal_sessoes SET status='aprovado',erro=NULL,versao=versao+1,atualizado_em=now() WHERE id=$1 AND empresa_id=$2 AND usuario_id=$3 AND status='falhou' AND versao=$4 RETURNING versao`,[id,empresaId,user.id,Number(row.versao)]);
 if(!saved.rows.length)throw new HttpError(409,'Sessão alterada em paralelo; atualize e tente novamente.');
 res.json({id,status:'aprovado',versao:Number(saved.rows[0].versao),approvalHash:approval.hash,retomada:true,gravacaoExecutada:false});
}
