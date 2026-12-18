import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AnimalEditor from './AnimalEditor';

vi.mock('@/components/entity-pickers/ObjectPicker', () => ({
  __esModule: true,
  default: ({ label, onSelect }: { label: string; onSelect: (o: unknown) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'rex', object_type: 'animal', title: 'Rex', summary: null })}>
      Pick {label}
    </button>
  ),
}));

const childHousehold = { family_id: 'fam', family_title: 'Robert Carter & Linda Carter', member_role: 'child' as const };
let calls: { url: string; body: Record<string, unknown> }[];
let failKeeper = false;

beforeEach(() => {
  calls = [];
  failKeeper = false;
  global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url: String(url), body });
    if (String(url).endsWith('/keepers')) {
      if (failKeeper) return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: 'keeper must be a person or a family' }) });
      return Promise.resolve({ ok: true, status: 201, json: async () => ({ link_id: 'link-1' }) });
    }
    return Promise.resolve({ ok: true, status: 201, json: async () => ({ id: 'new-pet' }) });
  });
});

const renderSam = (onClose = vi.fn()) => {
  render(<AnimalEditor modalId="m" onClose={onClose} person={{ id: 'sam', name: 'Sam Carter' }} households={[childHousehold]} />);
  return onClose;
};

describe('AnimalEditor — Add a pet', () => {
  it('creates the pet, then links it to just the person by default', async () => {
    const onClose = renderSam();
    expect(screen.getByLabelText(/Just Sam Carter/)).toBeChecked();
    expect(screen.getByText(/Will appear on:/).parentElement).toHaveTextContent('Sam Carter. Linking a second person later adds their own dates.');

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Juno' } });
    fireEvent.change(screen.getByLabelText('Species'), { target: { value: 'Dog' } });
    fireEvent.change(screen.getByLabelText('Sex'), { target: { value: 'female' } });
    fireEvent.change(screen.getByLabelText('Born'), { target: { value: 'abt 2011' } });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: 'Jun 2011' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add pet' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.map((c) => c.url)).toEqual(['/api/v1/animals', '/api/v1/animals/new-pet/keepers']);
    expect(calls[0].body).toMatchObject({ title: 'Juno', species: 'Dog', sex: 'female', birth_date: 'abt 2011', death_date: null });
    expect(calls[1].body).toEqual({ keeper_id: 'sam', from: 'Jun 2011', to: null });
    expect(onClose.mock.calls[0][0]).toMatchObject({ action: 'created', entityType: 'animal' });
  });

  it("links to the parents' household when chosen, and says where it will show", async () => {
    renderSam();
    fireEvent.click(screen.getByLabelText(/Parents' household/));
    expect(screen.getByText(/Dates with the household/)).toBeInTheDocument();
    expect(screen.getByText(/Will appear on:/).parentElement).toHaveTextContent('everyone in Robert Carter & Linda Carter, and on the family page.');

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Biscuit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add pet' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body.keeper_id).toBe('fam');
  });

  it('explains why a person who never married has no household of their own', () => {
    renderSam();
    expect(screen.getByText(/Sam Carter isn.t a partner in any family/)).toBeInTheDocument();
  });

  it('links an existing pet without creating one', async () => {
    const onClose = renderSam();
    fireEvent.click(screen.getByRole('tab', { name: 'Link an existing pet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pick Pet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add pet' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.map((c) => c.url)).toEqual(['/api/v1/animals/rex/keepers']);
  });

  it('keeps a saved pet when the link fails, and retries only the link', async () => {
    failKeeper = true;
    renderSam();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Juno' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add pet' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The pet was saved, but linking it failed: keeper must be a person or a family');

    failKeeper = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry link' }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls.filter((c) => c.url === '/api/v1/animals')).toHaveLength(1);
  });

  it('from a family page, offers only that household', () => {
    render(<AnimalEditor modalId="m" onClose={vi.fn()} households={[{ ...childHousehold, member_role: 'partner' }]} />);
    expect(screen.queryByLabelText(/Just/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Household/)).toBeChecked();
    expect(screen.queryByText(/isn.t a partner/)).not.toBeInTheDocument();
  });
});
