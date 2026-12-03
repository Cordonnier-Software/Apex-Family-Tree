import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ResetPasswordPage from './ResetPasswordPage';

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function renderWith(search: string) {
  return render(
    <MemoryRouter initialEntries={[`/reset-password${search}`]}>
      <ResetPasswordPage />
    </MemoryRouter>,
  );
}

async function choose(password: string) {
  await userEvent.type(screen.getByLabelText('New Password'), password);
  await userEvent.type(screen.getByLabelText('Confirm Password'), password);
  await userEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
}

describe('ResetPasswordPage', () => {
  it('sends the token from the emailed link with the new password', async () => {
    renderWith('?token=abc123');
    await choose('newpass12');
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/reset-password', expect.objectContaining({ method: 'POST' }));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'abc123', password: 'newpass12' });
    expect(await screen.findByText('Password Reset!')).toBeInTheDocument();
  });

  it('asks for a number before bothering the server, as sign-up does', async () => {
    renderWith('?token=abc123');
    await choose('nodigitshere');
    expect(screen.getByText('Password must contain at least one number.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the server\'s reason when the link has expired', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'This password reset link is invalid or has expired.' }) });
    renderWith('?token=old');
    await choose('newpass12');
    expect(await screen.findByText('This password reset link is invalid or has expired.')).toBeInTheDocument();
  });
});
