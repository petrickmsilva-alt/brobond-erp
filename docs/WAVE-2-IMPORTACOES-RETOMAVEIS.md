# Wave 2 — importações retomáveis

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
