import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import PersonEditModal from './PersonEditModal';

const permissions = vi.hoisted(() => ({ canCreate: true, canEdit: true, canDelete: true, canAdmin: true }));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => permissions }));
vi.mock('@/components/modals/useModal', () => ({ useModal: () => ({ openModal: vi.fn() }) }));

const person = {
  id: 'p1', sex: 'F', is_living: 0, is_private: 0, public_override: 0, display_name: 'Una Hollis', notes: null,
  names: [{ id: 'n1', given_name: 'Una', surname: 'Hollis', is_primary: 1, name_type: 'birth', sort_order: 0 }],
  events: [], families: [], media: [],
};

const fetchMock = vi.fn();
beforeEach(() => {
  permissions.canAdmin = true;
  fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => person });
  global.fetch = fetchMock;
});

const open = () => render(
  <MemoryRouter>
    <PersonEditModal open personId="p1" displayName="Una Hollis" onClose={() => {}} onSaved={() => {}} />
  </MemoryRouter>,
);
const save = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Save Identity' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true));
  return JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')![1].body);
};

describe('PersonEditModal — showing someone on the public tree (#95)', () => {
  it('lets an admin set it', async () => {
    open();
    fireEvent.change(await screen.findByLabelText(/Public tree/), { target: { value: '1' } });
    expect(await save()).toMatchObject({ public_override: 1 });
  });

  it('neither offers it to an editor nor sends it for them', async () => {
    permissions.canAdmin = false;
    open();
    const body = await save();
    expect(body).not.toHaveProperty('public_override');
    expect(screen.queryByLabelText(/Public tree/)).not.toBeInTheDocument();
  });
});
