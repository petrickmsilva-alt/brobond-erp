# Auditoria de código e arquitetura — Fase A integrada

**Data da atualização:** 2026-12-08  
**Base de trabalho:** `main` após o merge do PR #245 (`b1fd6235e1042e5e87b285dce80a8177e0161288`)  
**Frente de execução:** `audit/fase-a-integral-2026-12`  
**Escopo:** duplicações, dependências e vulnerabilidades, direção arquitetural dos imports, código potencialmente órfão, contratos de erros, UI Kits e documentação.

Esta frente consolida a auditoria e as correções restantes em um único fluxo. Os achados A-001 a A-008 permanecem concluídos e não serão reabertos. As demais frentes só serão marcadas como concluídas após análise de impacto, testes e evidência de CI. Os achados abaixo foram confirmados por leitura do código e comparação de contratos. A auditoria não considera semelhança nominal como prova suficiente para remover ou fundir implementações.

## 1. Duplicações confirmadas encaminhadas para correção

| ID | Achado | Evidência | Tratamento |
|---|---|---|---|
| A-001 | CPF/CNPJ, normalização de dígitos, lista de DDDs e normalização de telefone replicados entre front e API | `client/src/lib/format.ts` × `server/src/documentos.ts`; os 67 DDDs eram iguais, mas mantidos em duas listas | PR #237 extrai regras puras para `packages/domain/src/brasil.ts`; máscaras, mensagens e validação de cada camada permanecem locais |
| A-002 | Parser numérico pt-BR duplicado no servidor | Implementações idênticas de `parseNumber` em `server/src/utils.ts` e `server/src/validate.ts`; o importador universal consumia a exportação de `validate.ts` | PR #239 mantém `utils.ts` como fonte única e reexporta pelo módulo de validação; teste verifica identidade da função |
| A-003 | Dependência declarada duas vezes no mesmo workspace | `vite-plugin-pwa` aparecia em `dependencies` e `devDependencies` de `client/package.json`; uso identificado no `client/vite.config.ts` | PR #238 mantém a dependência em `devDependencies` e sincroniza `package-lock.json` |
| A-004 | Regra de e-mail replicada entre API e telas | A mesma expressão regular estava em `server/src/validate.ts`, `client/src/pages/ClienteFormPage.tsx` e `client/src/pages/UsuariosPage.tsx` | PR #241 cria `packages/domain/src/validacao.ts`; API e telas preservam seus contratos e usam a função compartilhada |
| A-005 | Lista de UFs replicada entre cliente e servidor | `UFS_BRASIL` no cliente e `UFS`/`ufValida` no servidor continham os mesmos 27 códigos | Esta alteração centraliza `UFS_BRASIL`, `UF` e `ufValida` em `packages/domain/src/brasil.ts`; cliente e servidor mantêm aliases/reexports compatíveis e testes para as 27 UFs e entradas inválidas |
| A-006 | Normalização de cabeçalhos repetida no fluxo de importação CSV/XLSX/semântica | `csv.ts`, `importacaoUniversalLeitura.ts` e `importacaoUniversalSemantica.ts` repetiam a mesma decomposição Unicode, remoção de acentos, normalização de separadores e trim | PR #243 integrado: reutiliza `normalizarCabecalho` de `csv.ts`; serialização de células e fallback `coluna_N` permanecem no leitor XLSX; mapeamento semântico preserva aliases e níveis de confiança |
| A-007 | Arredondamento de quantidades repetido no adaptador MemStore | `server/src/memdb.ts` mantinha uma cópia literal de `round3` já existente em `server/src/utils.ts`; a regra é idêntica (`Math.round(n * 1000) / 1000`) | PR #244 integrado: MemStore importa a implementação canônica; `aiPlatform.round3` permanece separado porque usa `toFixed(3)` e tem semântica de arredondamento distinta |

| A-008 | Normalização textual para busca duplicada no cliente | `ui-kit.tsx` e `CommandPalette.tsx` aplicavam a mesma sequência: decomposição Unicode NFD, remoção de marcas diacríticas, conversão para minúsculas e `trim()` | PR #245 integrado: `normalizarTextoBusca` centralizada em `client/src/lib/texto.ts`, com testes; `ui-kit-negocios.tsx` permanece separado porque sua regra não remove acentos e tem contrato diferente |

**Estado:** A-001 a A-008 estão integradas na `main` (PRs #237 a #245, conforme inventário). Não há correção desses oito achados pendente nesta frente.

## 2. Dependências: risco transitivo separado

A leitura estática do `package-lock.json` na base desta frente confirmou `exceljs@4.4.0`, `archiver@5.3.2`, `archiver-utils@2.1.0` e `glob@7.2.3` no caminho transitivo. Também há `glob@7.2.3` sob `zip-stream/node_modules/archiver-utils`; o `glob@14.0.6` existente sob `workbox-build` é outra instalação e não corrige os consumidores 7.x.

O advisory [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) marca versões de `glob` anteriores a `14.0.6` como afetadas. A evidência histórica `docs/evidencias/external-homologation-results.json` é de 2026-10-31 e reportava 29 ocorrências de auditoria (27 moderadas, 2 baixas); ela não deve ser apresentada como resultado atual. O estado atual do `npm audit` ainda precisa ser reexecutado na branch desta frente.

**Não aplicar `npm audit fix --force`:** o lockfile mostra consumidores que declaram a linha 7.x e a troca forçada de major pode quebrar contratos. O resultado antigo também sugeria downgrade de ExcelJS, que não é remediação aceitável. A correção exige atualização coordenada/substituição ou patch validado com regressão.

**Tratamento:** manter como dívida de dependência moderada, separada do PR #238. A próxima análise deve avaliar atualização coordenada de ExcelJS/archiver ou substituição/fork, com regressão de leitura e escrita XLSX, importação universal, backup e exportação. Não declarar o achado resolvido até que o lockfile e o runtime instalem apenas versões corrigidas e os fluxos XLSX estejam aprovados.

Referências técnicas adicionais: [issue do ExcelJS sobre dependências transitivas](https://github.com/exceljs/exceljs/issues/3043) e [advisory do glob](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g).

## 3. Componentes com sobreposição — não fundir sem migração

Foram identificadas duas famílias de componentes reutilizáveis:

- `client/src/components/ui-kit.tsx`
- `client/src/components/ui-kit-negocios.tsx`

Ambas expõem componentes com nomes equivalentes — `Tabs`, `Combobox`, `DatePicker`, `DateRangePicker`, `DataTable` e `Pagination` —, mas os contratos e comportamentos não são intercambiáveis:

| Componente | `ui-kit.tsx` | `ui-kit-negocios.tsx` |
|---|---|---|
| Tabs | `items/id/onValueChange`, suporta abas desabilitadas e controle de foco por referência | `tabs/key/onChange`, contrato genérico próprio |
| Combobox | `value: string \| null`, `emptyText`, `disabled` e navegação por opções habilitadas | `value: string`, `hint` e apresentação/estado de busca diferentes |
| DatePicker | Calendário customizado com navegação e foco por teclado | Campo nativo `input type=date` |
| DateRangePicker | Valor composto `{de, ate}`, limites externos e validação do intervalo | Parâmetros separados `de`/`ate`, mensagem/hint próprios |
| DataTable | Tabela genérica com loading, seleção, ações e ordenação local/controlada | Tabela com ordenação server-side por `sortKey` |
| Pagination | Calcula páginas a partir de `pageSize` e `total` | Recebe `totalPages` diretamente |

O uso também é desigual: `ui-kit.tsx` tem 9 consumidores em produção (8 páginas e `client/src/components/Layout.tsx`) e 10 arquivos quando incluído `client/src/components/ui-kit.test.tsx`. A busca encontrou 89 arquivos consumidores de `ui-kit-negocios.tsx`, incluindo `client/src/test/page-shell.test.ts`. `ColecoesPage.tsx` consome as duas famílias.

**Decisão:** não apagar nem substituir componentes nesta rodada. Primeiro será feito inventário de props, comportamento, acessibilidade e consumidores por componente; depois, migração gradual com testes de regressão. A tabela de dados não pode perder ordenação server-side, seleção, loading ou ações no processo.

## 4. Tratamento de erros e contratos de API

A base já possui um núcleo de tratamento de erros:

- `server/src/errors.ts`: `HttpError` carrega status, campos, código estável e detalhes.
- `server/src/services.ts`: `toHttpError` traduz erros conhecidos e evita expor SQL, tokens ou dados pessoais em erros inesperados.
- `server/src/index.ts`: middleware global serializa `error`, `fields`, `code` e `details`.
- `client/src/lib/api.ts`: `ApiError` consome esses campos.
- `OperationalError` herda de `HttpError` e, portanto, usa o serializador central.

Há taxonomias que não devem ser apagadas por padronização mecânica:

- `ConnectorError` carrega `httpStatus`, provedor e `requiresReauth`; o módulo de conectores traduz esse erro para a API e precisa manter a ação de reconexão.
- Webhooks e callbacks externos têm respostas próprias, exigidas pelos respectivos protocolos.
- Rotas de autenticação têm mensagens específicas que o cliente já interpreta.

**Correção nesta frente:** `toHttpError` agora reconhece `entity.parse.failed` e o middleware global usa o mesmo serializador para esse caso. A mensagem pública e o status 400 são preservados; o contrato é coberto por teste unitário do tradutor. Os formatos próprios de autenticação, conectores e webhooks permanecem fora dessa padronização mecânica.

## 5. Direção das dependências entre módulos e servidor

O levantamento inicial contou **53 arquivos** nos módulos de pagamentos, logística e controle operacional que importavam diretamente de `server/src/*`:

- `modules/payments`: 14 arquivos;
- `modules/logistics`: 17 arquivos;
- `modules/operational-control`: 22 arquivos.

Nesta frente, as regras puras `round2` e `somaMoeda` foram movidas para `packages/domain/src/numeros.ts`; `server/src/utils.ts` preserva os reexports compatíveis, e os consumidores de logística e o adaptador legado do Mercado Pago importam diretamente do pacote de domínio. Foram removidos nove arquivos com dependência direta de `server/src` no recorte original; o baseline passa a **44 arquivos com dependência direta**, sujeito à recontagem automatizada completa. Os imports restantes abrangem autenticação, autorização, store, recursos, configuração, criptografia, logging e utilitários. Parte disso é integração de infraestrutura esperada no monólito, mas a dependência concreta de `server/src` reduz a autonomia dos módulos.

**Decisão:** não tentar desacoplar os 44 arquivos em uma refatoração ampla. O caminho arquitetural é definir portas explícitas para Store/Transação, identidade/autorização, configuração/segredos e logging, mantendo adaptadores no servidor. Começar pelos imports de utilitários puros e pelo domínio; migrar aplicações e infraestrutura em etapas, com testes de contrato. Os imports atuais não são tratados como duplicação por si só.

## 6. Semelhanças que foram corretamente preservadas

- `round2` em `server/src/utils.ts` e `server/src/commerce/regras.ts` não foi fundido: a primeira função usa arredondamento simples; a segunda contém lógica de centavos e correção de precisão relativa para cálculo comercial. Mesmo nome não significa mesma regra.
- `cepNormalizado` em `server/src/documentos.ts` e `modules/logistics/domain/contract.ts` também não deve ser fundido como função pública: o primeiro retorna `string | null` e exige exatamente 8 dígitos; o segundo retorna todos os dígitos e é acompanhado por `cepValido`, que rejeita `00000000`. A extração de `somenteDigitos` é compartilhável, mas as regras de CEP são diferentes.
- `server/src/chat.ts` não foi classificado como órfão: suas funções são importadas e suas rotas são montadas em `server/src/index.ts`.
- `produto_composicao` não é órfão: `server/src/producaoCapacidade.ts` e `server/test/producao-capacidade-mrp.test.ts` usam a composição no cálculo MRP/BOM multinível. A afirmação anterior no relatório UX-02 que o classificava como órfão estava incorreta e deve ser desconsiderada.
- `fornecedor_contatos` permanece candidato a contrato latente: a busca de código encontrou schema, matriz RBAC, metadados de dependência e testes de isolamento, mas não identificou consumidor de negócio ou rota pública própria. O domínio e o mapa mestre descrevem contatos de fornecedor como parte da capacidade de fornecedores, portanto não remover: confirmar se a tela/formulário genérico expõe o recurso e se há dados ativos antes de qualquer decisão. Ambos aparecem na matriz nominal de isolamento; ausência de menu próprio não autoriza apagar tabela ou contrato.

## 7. Plano de execução da Frente Única

1. **Dependências e segurança:** reexecutar `npm audit`, identificar cada advisory por pacote/caminho/ambiente, corrigir sem downgrade e provar compatibilidade de ExcelJS, XLSX, importação, backup e exportação.
2. **Imports e limites arquiteturais:** inventariar dependências `modules/* → server/src/*`; classificar domínio, aplicação e infraestrutura; extrair apenas contratos puros e portas com consumidores e testes identificados.
3. **Código potencialmente órfão:** mapear exports, serviços, rotas, jobs, webhooks, scripts, schemas e tabelas; confirmar referências dinâmicas/registro e uso operacional antes de qualquer remoção.
4. **Contratos de erro:** padronizar respostas HTTP internas quando compatível; testar JSON malformado e preservar formatos obrigatórios de autenticação, conectores, webhooks e protocolos externos.
5. **UI Kits:** inventariar consumidores e contratos de `ui-kit.tsx` e `ui-kit-negocios.tsx`; corrigir duplicações seguras e documentar migração incremental para componentes com contratos realmente equivalentes.
6. **Duplicações remanescentes:** procurar regras puras duplicadas além de A-001..A-008; comparar semântica, efeitos colaterais, precisão e contratos antes de consolidar.
7. **Documentação e aceite:** atualizar este inventário com evidências, arquivos, decisões, riscos aceitos e resultados reais de CI.

## 8. Critério de aceite da Fase A

- A-001 a A-008 permanecem integradas e cobertas por seus testes.
- Todos os achados adicionais têm evidência, classificação de risco, decisão e rastreabilidade para código/testes.
- Nenhuma dependência vulnerável é declarada corrigida sem versão efetiva no lockfile e validação dos fluxos consumidores; riscos não corrigíveis ficam explicitamente justificados.
- Nenhum código é removido apenas por ausência de referência textual; rotas dinâmicas, jobs, webhooks, registros e contratos de dados são verificados.
- Mudanças de arquitetura preservam contratos e respeitam a direção de dependências.
- Contratos HTTP e UI têm testes de regressão; acessibilidade e comportamento existentes não são degradados.
- CI aprovado: testes, testes PostgreSQL aplicáveis, typecheck, lint e builds relevantes. Falhas ambientais são identificadas e não convertidas em aprovação.
- PR integrado somente após checks aprovados; deploy somente após autorização e confirmação do Diretor.
