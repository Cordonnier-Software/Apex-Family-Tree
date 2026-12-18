import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CompanionsSection from './CompanionsSection';
import HouseholdPetsSection from './HouseholdPetsSection';
import type { CompanionEntry, PersonCompanions } from './companions';

const openModal = vi.fn();
vi.mock('@/components/modals/useModal', () => ({ useModal: () => ({ openModal }) }));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ canCreate: true, canEdit: true, canDelete: true }) }));

const keeper = (over: Partial<CompanionEntry['link']>): CompanionEntry['link'] => ({
  link_id: 'l', animal_id: 'a', keeper_id: 'k', keeper_type: 'person', keeper_title: 'Someone',
  from_text: null, to_text: null, date_start: null, date_end: null, label: null, notes: null, ...over,
});

const animal = (id: string, title: string, over: Partial<CompanionEntry['animal']> = {}): CompanionEntry['animal'] => ({
  id, title, summary: null, privacy_level: 'family', species: 'Dog', breed: null, sex: null, description: null,
  cover_artifact_id: null, birth_date_text: null, death_date_text: null, keeper_count: 1, updated_at: '', ...over,
});

/* Sam Carter, from the mockups on #50: never married, so a child in his
   parents' family only. */
const sam: PersonCompanions = {
  own: [{
    animal: animal('juno', 'Juno', { breed: 'Labrador Retriever', sex: 'female', birth_date_text: 'abt 2011', death_date_text: 'Oct 2024' }),
    link: keeper({ link_id: 'l1', keeper_id: 'sam', keeper_title: 'Sam Carter', from_text: 'Jun 2011', to_text: 'Aug 2022' }),
    also_with: [keeper({ link_id: 'l2', keeper_id: 'emma', keeper_title: 'Emma Carter', from_text: '2022', to_text: '2024' })],
  }],
  households: [{
    family_id: 'fam', family_title: 'Robert Carter & Linda Carter', member_role: 'child',
    animals: [{ animal: animal('biscuit', 'Biscuit', { breed: 'Beagle' }), link: keeper({ link_id: 'l3', keeper_type: 'household', keeper_id: 'fam' }), also_with: [] }],
    hidden_before_birth: [{
      animal: animal('duke', 'Duke', { birth_date_text: '1968', death_date_text: '1977' }),
      link: keeper({ link_id: 'l4', keeper_type: 'household', keeper_id: 'fam' }), also_with: [],
    }],
  }],
};

function mockFetch(body: unknown) {
  global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body });
}

beforeEach(() => {
  openModal.mockReset();
});

describe('CompanionsSection', () => {
  it("keeps the person's own pets apart from their parents' household", async () => {
    mockFetch(sam);
    const onCount = vi.fn();
    render(<MemoryRouter><CompanionsSection personId="sam" personName="Sam Carter" onCount={onCount} /></MemoryRouter>);

    expect(await screen.findByText('Juno')).toBeInTheDocument();
    expect(screen.getByText('Own pets')).toBeInTheDocument();
    expect(screen.getByText('Labrador Retriever · Female · abt 2011 – Oct 2024')).toBeInTheDocument();
    expect(screen.getByText(/With Sam Carter Jun 2011 – Aug 2022/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Emma Carter' })).toHaveAttribute('href', '/people/emma');

    expect(screen.getByText("Parents' household")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Robert Carter & Linda Carter' })).toHaveAttribute('href', '/families/fam');
    expect(screen.getByRole('link', { name: 'Biscuit' })).toHaveAttribute('href', '/animals/biscuit');
    // Badges say which is which in words, not only in colour.
    expect(screen.getByText('Own pet')).toBeInTheDocument();
    expect(screen.getByText('Household')).toBeInTheDocument();
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(2));
  });

  it('sets aside a household pet that died before the person was born, behind Show', async () => {
    mockFetch(sam);
    render(<MemoryRouter><CompanionsSection personId="sam" personName="Sam Carter" /></MemoryRouter>);

    expect(await screen.findByText(/1 earlier household pet hidden: Duke \(1968 – 1977\) died before Sam Carter was born/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Duke' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByRole('link', { name: 'Duke' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide' })).toBeInTheDocument();
  });

  it('offers the person and their households in the Add pet dialog', async () => {
    mockFetch(sam);
    openModal.mockResolvedValue({ action: 'cancelled' });
    render(<MemoryRouter><CompanionsSection personId="sam" personName="Sam Carter" /></MemoryRouter>);
    await screen.findByText('Juno');

    fireEvent.click(screen.getByRole('button', { name: 'Add pet' }));
    expect(openModal).toHaveBeenCalledWith('AnimalEditor', {
      person: { id: 'sam', name: 'Sam Carter' },
      households: [{ family_id: 'fam', family_title: 'Robert Carter & Linda Carter', member_role: 'child' }],
    });
  });

  it('says so when there are no pets', async () => {
    mockFetch({ own: [], households: [] });
    render(<MemoryRouter><CompanionsSection personId="p" personName="Ann" /></MemoryRouter>);
    expect(await screen.findByText('No pets recorded for Ann.')).toBeInTheDocument();
  });

  it('fails the section, not the page, on a bad response', async () => {
    mockFetch({ id: 'p', names: [] });
    render(<MemoryRouter><CompanionsSection personId="p" personName="Ann" /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Unexpected response');
  });
});

describe('HouseholdPetsSection', () => {
  it('lists the household pets and adds one to this household', async () => {
    mockFetch(sam.households[0].animals);
    openModal.mockResolvedValue({ action: 'cancelled' });
    render(<MemoryRouter><HouseholdPetsSection familyId="fam" familyTitle="Robert Carter & Linda Carter" /></MemoryRouter>);

    expect(await screen.findByRole('link', { name: 'Biscuit' })).toBeInTheDocument();
    expect(screen.getByText('Household pets (1)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add pet' }));
    expect(openModal).toHaveBeenCalledWith('AnimalEditor', {
      households: [{ family_id: 'fam', family_title: 'Robert Carter & Linda Carter', member_role: 'partner' }],
    });
  });
});
