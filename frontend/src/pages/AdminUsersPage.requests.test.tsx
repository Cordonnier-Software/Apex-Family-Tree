import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdminUsersPage from './AdminUsersPage';

vi.mock('../contexts/AuthContext.js', () => ({ useAuth: () => ({ user: { id: 'admin-1' } }) }));
vi.mock('@/components/InviteCodePanel/InviteCodePanel', () => ({ default: () => null }));
vi.mock('@/components/InviteUserModal/InviteUserModal', () => ({ default: () => null }));
vi.mock('@/components/CreateUserModal/CreateUserModal', () => ({ default: () => null }));

const users = [
  { id: 'admin-1', email: 'boss@example.test', display_name: 'Boss', role: 'admin', status: 'active', last_login_at: null, created_at: '2026-12-01 10:00:00' },
  { id: 'p1', email: 'pat@example.test', display_name: 'Cousin Pat', role: 'viewer', status: 'pending', last_login_at: null, created_at: '2026-12-02 10:00:00' },
];

let calls: { url: string; method: string; body?: unknown }[] = [];

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith('/approve')) {
      return { ok: true, status: 200, json: async () => ({ user: { ...users[1], status: 'active' }, emailSent: true }) } as Response;
    }
    return { ok: true, status: 200, json: async () => ({ users, roleCounts: { admin: 1 } }) } as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('AdminUsersPage account requests (#88)', () => {
  it('lists requests apart from the members table', async () => {
    render(<AdminUsersPage />);
    const panel = await screen.findByRole('region', { name: /Account requests/ });
    expect(within(panel).getByText('Cousin Pat')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByText('Cousin Pat')).toBeNull();
  });

  it('approves with the chosen role and says the person was emailed', async () => {
    render(<AdminUsersPage />);
    await screen.findByRole('region', { name: /Account requests/ });

    await userEvent.selectOptions(screen.getByLabelText('Role for Cousin Pat'), 'editor');
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));

    const approve = calls.find((c) => c.url.endsWith('/users/p1/approve'));
    expect(approve).toMatchObject({ method: 'POST', body: { role: 'editor' } });
    expect(await screen.findByRole('status')).toHaveTextContent('has been emailed');
  });

  it('asks before denying', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<AdminUsersPage />);
    await screen.findByRole('region', { name: /Account requests/ });

    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(confirm).toHaveBeenCalled();
    expect(calls.some((c) => c.url.endsWith('/deny'))).toBe(false);
  });
});
