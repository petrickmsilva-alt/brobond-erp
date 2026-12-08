import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  apiPost: vi.fn(),
  apiGet: vi.fn(),
  apiFetch: vi.fn(),
  clearToken: vi.fn(),
  getToken: vi.fn(),
  setToken: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: { get: mocks.apiGet, post: mocks.apiPost },
  apiFetch: mocks.apiFetch,
  clearToken: mocks.clearToken,
  getToken: mocks.getToken,
  setToken: mocks.setToken,
}));

vi.mock('../lib/sentry', () => ({ setSentryUser: vi.fn() }));

import { AuthProvider, useAuth } from './AuthContext';

function LogoutButton() {
  const { logout } = useAuth();
  return <button type="button" onClick={logout}>Sair</button>;
}

describe('AuthProvider — logout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getToken.mockReturnValue(null);
    mocks.apiPost.mockResolvedValue({ ok: true });
  });

  it('revoga a sessão no servidor com keepalive antes de limpar o token local', () => {
    render(
      <AuthProvider>
        <LogoutButton />
      </AuthProvider>
    );

    // O provider não precisa de sessão para montar o botão; o token é lido
    // novamente no instante do logout, como ocorre no uso real.
    mocks.getToken.mockReturnValue('jwt-session-fixture');
    fireEvent.click(screen.getByRole('button', { name: 'Sair' }));

    expect(mocks.apiPost).toHaveBeenCalledWith('/auth/logout', {}, { keepalive: true });
    expect(mocks.clearToken).toHaveBeenCalledTimes(1);
  });

  it('não envia uma chamada de logout sem token local', () => {
    render(
      <AuthProvider>
        <LogoutButton />
      </AuthProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sair' }));

    expect(mocks.apiPost).not.toHaveBeenCalled();
    expect(mocks.clearToken).toHaveBeenCalledTimes(1);
  });
});
