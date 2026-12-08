# Auditoria de código e arquitetura — rodada inicial

**Data:** 2026-12-06  
**Base examinada:** `main` em `9116eb4ddfc2f584e7da32158c6f885b9edc3246`  
**Escopo:** duplicação de regras puras, dependências, componentes de interface, tratamento de erros e indícios de código órfão.

Esta é uma rodada incremental. Os achados abaixo foram confirmados por leitura do código e comparação de contratos. A auditoria não considera semelhança nominal como prova suficiente para remover ou fundir implementações.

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

| A-008 | Normalização textual para busca duplicada no cliente | `ui-kit.tsx` e `CommandPalette.tsx` aplicavam a mesma sequência: decomposição Unicode NFD, remoção de marcas diacríticas, conversão para minúsculas e `trim()` | Branch atual extrai `normalizarTextoBusca` para `client/src/lib/texto.ts`; `ui-kit-negocios.tsx` não é incluído porque sua regra não remove acentos e tem contrato diferente |\n\n**Estado da rodada:** A-001 a A-007 estão integradas na `main`. A-008 está em branch/PR; sua integração depende da aprovação integral dos checks aplicáveis.

## 2. Dependências: risco transitivo separado

A instalação/CI registra **5 ocorrências moderadas no `npm audit`**, sem achados altos ou críticos nesta execução. A cadeia confirmada no lockfile é:

`exceljs@4.4.0 → archiver@5.3.2 → archiver-utils@2.1.0 → glob@7.2.3`

O advisory [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) marca versões de `glob` anteriores a `14.0.6` como afetadas. O lockfile também contém o uso de `glob@7.2.3` por dependências transitivas do ExcelJS. O override já existente para `workbox-build.glob` não corrige essa cadeia distinta.

**Não aplicar `npm audit fix --force`:** o próprio CI propõe `exceljs@0.3.0`, um downgrade incompatível que não é uma remediação aceitável. Forçar `glob@14` sobre consumidores que declaram a linha 7.x também exige comprovação de compatibilidade.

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

**Ponto de atenção:** o erro de JSON malformado (`entity.parse.failed`) é serializado diretamente em `server/src/index.ts` como `{ error }`, fora do middleware comum. O cliente consegue ler a mensagem, mas o caminho não entrega a mesma taxonomia opcional de `code`/campos. Será tratado em uma revisão específica de compatibilidade e testes HTTP; não foi alterado sem teste de contrato.

## 5. Direção das dependências entre módulos e servidor

A busca de imports encontrou **53 arquivos** nos módulos de pagamentos, logística e controle operacional que importam diretamente de `server/src/*`:

- `modules/payments`: 14 arquivos;
- `modules/logistics`: 17 arquivos;
- `modules/operational-control`: 22 arquivos.

Os imports abrangem autenticação, autorização, store, recursos, configuração, criptografia, logging e utilitários. Parte disso é integração de infraestrutura esperada no monólito, mas a dependência concreta de `server/src` reduz a autonomia dos módulos. Um exemplo mais sensível à direção de camadas é `modules/logistics/domain/rules.ts` importando `round2` de `server/src/utils.ts`.

**Decisão:** não tentar desacoplar os 53 arquivos em uma refatoração ampla. O caminho arquitetural é definir portas explícitas para Store/Transação, identidade/autorização, configuração/segredos e logging, mantendo adaptadores no servidor. Começar pelos imports de utilitários puros e pelo domínio; migrar aplicações e infraestrutura em etapas, com testes de contrato. Os imports atuais não são tratados como duplicação por si só.

## 6. Semelhanças que foram corretamente preservadas

- `round2` em `server/src/utils.ts` e `server/src/commerce/regras.ts` não foi fundido: a primeira função usa arredondamento simples; a segunda contém lógica de centavos e correção de precisão relativa para cálculo comercial. Mesmo nome não significa mesma regra.
- `cepNormalizado` em `server/src/documentos.ts` e `modules/logistics/domain/contract.ts` também não deve ser fundido como função pública: o primeiro retorna `string | null` e exige exatamente 8 dígitos; o segundo retorna todos os dígitos e é acompanhado por `cepValido`, que rejeita `00000000`. A extração de `somenteDigitos` é compartilhável, mas as regras de CEP são diferentes.
- `server/src/chat.ts` não foi classificado como órfão: suas funções são importadas e suas rotas são montadas em `server/src/index.ts`.
- `produto_composicao` não é órfão: `server/src/producaoCapacidade.ts` e `server/test/producao-capacidade-mrp.test.ts` usam a composição no cálculo MRP/BOM. `fornecedor_contatos` é um contrato interno sem rota pública ou consumidor funcional localizado na busca atual; é um candidato a legado/funcionalidade latente, mas não deve ser removido sem decisão de produto, verificação de dados existentes e plano de migração. Ambos aparecem na matriz nominal de isolamento; nenhum tem tela própria. Ausência de menu, isoladamente, não autoriza apagar tabela ou contrato.

## 7. Próximas verificações da Frente A

1. Concluir CI e revisão da extração A-007; corrigir qualquer falha antes de merge.
2. Continuar o mapeamento de regras puras duplicadas no servidor e entre módulos, comparando entradas, saídas, arredondamento, efeitos colaterais e contratos; não unificar fórmulas com semânticas distintas.
3. Auditar dependências declaradas e imports não utilizados por workspace, distinguindo dependências de runtime, build, teste e scripts.
4. Mapear exports e serviços sem consumidores reais, verificando rotas, jobs, webhooks, ferramentas e consumidores externos antes de classificar qualquer item como órfão.
5. Revisar os contratos de erro e resposta por família de endpoint; manter as exceções de autenticação e provedores quando forem requisitos de protocolo.
6. Planejar a convergência dos dois UI kits sem quebrar props, acessibilidade, ordenação server-side, seleção, loading ou padrão de navegação sem modal.

## 8. Critério de aceite

Nenhuma duplicação será eliminada apenas por semelhança textual. Toda refatoração deve preservar contrato ou trazer migração explícita, testes de regressão, typecheck, lint, build e, quando houver acesso a banco, validação PostgreSQL. Não realizar merge ou deploy com checks pendentes ou reprovados.
