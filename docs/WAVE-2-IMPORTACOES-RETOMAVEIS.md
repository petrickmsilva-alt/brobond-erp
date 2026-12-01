# Wave 2 — importações retomáveis

## Executor canônico por lotes

Destinos genéricos com mais de uma linha agora são planejados em `importacao_universal_lotes` e executados pelo worker periódico `importacao.universal.lote`. Cada handler reconstrói o ator a partir do usuário persistido e chama o mesmo executor canônico da rota HTTP, recebendo apenas o conjunto `{ aba, linha }` do lote. Assim, validações, escopo multiempresa, auditoria, idempotência por SKU/documento, preços, estoque e movimentações não possuem um caminho de domínio paralelo. Cargas de uma única linha preservam o retorno HTTP síncrono `200` e o caminho atômico, compatível com clientes existentes.

O claim/lease do `async_jobs` permanece separado da transação de negócio. O checkpoint do lote é atualizado para `running`, `succeeded` ou `failed`; retry e dead-letter continuam sob responsabilidade da fila durável. Repetir `POST /sessoes/:id/executar` é idempotente: a transição para `importando` usa CAS e o planejamento usa a chave estável da sessão e do número do lote.

A sessão só passa a `concluido` quando não existem lotes pendentes, falhos ou em dead-letter. Uma falha de lote não marca a sessão inteira como `falhou`, permitindo retry isolado. A política comercial continua no adaptador e na fila especializada já existente.

Famílias hierárquicas não são divididas pelo planner genérico nesta etapa. Se a reconciliação contém hierarquia, o executor atômico é mantido para preservar a ordem pai/variante e evitar materialização parcial; a expansão consciente por família fica como evolução posterior.

## Objetivo

Importações universais grandes não devem depender de uma única requisição HTTP ou de uma única transação longa. O incremento adiciona checkpoints duráveis por lote, reaproveitando a fila `async_jobs` e mantendo a sessão/empresa como escopo de segurança.

## Contrato

`planejarLotesImportacaoUniversal` transforma as linhas inventariadas em lotes determinísticos. Cada lote guarda somente referências `{ aba, linha }`; os bytes e os valores originais continuam na sessão universal, evitando uma segunda cópia do arquivo.

`criarLotesImportacaoUniversal` cria um `async_job` por lote com a chave idempotente `sessaoId:lote:N` e registra o checkpoint em `importacao_universal_lotes`. Repetir a criação não duplica jobs nem lotes.

O worker usa `processarProximoLoteImportacaoUniversal` e `criarHandlerLoteImportacao`:

- claim e heartbeat pertencem ao `async_jobs`;
- o checkpoint muda para `running` antes do handler e para `succeeded` somente após o handler retornar;
- falha do handler grava erro limitado no lote e propaga a falha para o retry/backoff do job;
- lease expirado pode ser retomado por outro worker;
- o processador deve tornar suas escritas de negócio idempotentes e executar uma transação curta por lote;
- lotes de uma empresa nunca são listados ou processados por outra empresa.

A tabela de checkpoints não substitui `commerce_outbox` nem as filas especializadas com invariantes próprias. Ela fornece o contrato comum para adaptadores de importação que precisam de retomada por lote.

## Validação

Com PostgreSQL real e `DATABASE_URL` configurado:

```bash
npm run test:pg:import-lotes
```

A suíte cobre planejamento determinístico, criação idempotente, checkpoint, falha transitória, retry e conclusão de um lote sem repetir o lote já concluído.
