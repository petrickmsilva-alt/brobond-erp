# Wave 2 — infraestrutura de jobs assíncronos

## Objetivo

A tabela `async_jobs` é a fila durável para trabalhos internos longos, retomáveis e idempotentes. Ela não substitui `commerce_outbox`, que continua sendo a fila de eventos de integração e publicação. Também não substitui as tabelas especializadas de importação que possuem invariantes próprias.

## Contrato

Um job possui `tipo`, `payload` JSON objeto, `empresa_id` opcional, `usuario_id` opcional e `idempotency_key`. A combinação tenant + tipo + chave é única, incluindo jobs de sistema sem tenant. Os estados são:

- `queued`: aguardando disponibilidade ou retry;
- `running`: reivindicado por um worker e protegido por lease;
- `succeeded`: concluído com resultado JSON;
- `failed`: encerrado sem retry por erro não transitório;
- `dead_letter`: limite de tentativas atingido;
- `cancelled`: cancelado antes de ser reivindicado.

`attempts` aumenta no claim. O job não fica preso para sempre: um worker posterior recolhe leases vencidos. Se o número máximo de tentativas já foi atingido, a recuperação vai para `dead_letter` em vez de reenfileirar.

## API de aplicação

O módulo `server/src/asyncJobs.ts` fornece:

- `enqueueAsyncJob`: inserção idempotente;
- `claimAsyncJob`: claim atômico com `FOR UPDATE SKIP LOCKED`;
- `heartbeatAsyncJob`: renovação do lease com owner + token;
- `completeAsyncJob`: conclusão fenced, aceitando resultado JSON;
- `failAsyncJob`: falha retryable com backoff ou transição terminal;
- `cancelAsyncJob` e `getAsyncJob`;
- `processOneAsyncJob` e `processAsyncJobs`: execução usando um mapa de handlers por tipo.

O worker nunca deve compartilhar um `PoolClient` entre jobs concorrentes. Cada claim usa uma transação curta e o handler roda fora dela. Escritas de negócio devem ser idempotentes ou usar suas próprias transações e chaves de negócio.

## Fencing e efeitos externos

O lease fornece exclusão e impede que um worker antigo conclua o registro depois que outro worker retomou o job. Ele não garante exatamente-uma-vez para um provedor externo: se o processo cair depois do efeito externo e antes da conclusão local, o efeito pode ser repetido. Handlers de integração devem usar idempotência do provedor ou uma chave de deduplicação própria.

Payloads e resultados devem ser JSON serializáveis. Erros são reduzidos a uma mensagem limitada, sem objetos com ciclos, proxies ou referências não clonáveis. Segredos e payloads sensíveis não devem ser enviados a logs.

## Teste direcionado

Com um PostgreSQL real e `DATABASE_URL` configurado:

```bash
npm run test:pg:async-jobs
```

A suíte cobre idempotência, claim concorrente, expiração e retomada de lease, fencing do token antigo, backoff, dead-letter, resultado do handler e falha não retryable.
