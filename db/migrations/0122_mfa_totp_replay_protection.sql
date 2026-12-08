-- MFA/TOTP replay protection.
-- NULL preserves existing accounts until their first successful TOTP after deploy.
-- The application atomically advances this counter; a step can be consumed once.
ALTER TABLE usuarios
  ADD COLUMN IF NOT EXISTS mfa_ultimo_passo BIGINT;

COMMENT ON COLUMN usuarios.mfa_ultimo_passo IS
  'Highest accepted RFC 6238 time-step; prevents TOTP replay across app instances.';
