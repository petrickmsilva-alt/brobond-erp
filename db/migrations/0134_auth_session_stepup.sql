-- Autorização de reautenticação (step-up) pertence à sessão autenticada.
-- NULL significa que a sessão ainda não confirmou a senha recentemente.
-- A expiração é validada pelo banco em cada requisição protegida.
ALTER TABLE sessoes
  ADD COLUMN IF NOT EXISTS reauth_valid_until TIMESTAMPTZ;
