import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import LoginPage from './LoginPage';

vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({ login: vi.fn(), isAuthenticated: false, isLoading: false, needsSetup: false }),
}));

const openWith = (answer: object) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 })));
  return render(<LoginPage />, { wrapper: MemoryRouter });
};

describe('LoginPage — the public tree link (#95)', () => {
  it('is there when the server offers it', async () => {
    openWith({ selfRegistration: false, publicTree: true });
    expect(await screen.findByRole('link', { name: 'Browse the public family tree' })).toHaveAttribute('href', '/public');
  });

  it('is not otherwise', async () => {
    openWith({ selfRegistration: true });
    await waitFor(() => expect(screen.getByText('Need an account? Request one')).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: /public family tree/ })).not.toBeInTheDocument();
  });
});
