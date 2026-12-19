import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AnimalDetailPage from './AnimalDetailPage';

vi.mock('@/components/AppShell/AppShell', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/Navbar/Navbar', () => ({ default: () => null }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ canCreate: true, canEdit: true, canDelete: true }),
}));
vi.mock('@/components/entity-pickers/PersonPicker', () => ({
  __esModule: true,
  default: ({ label, onSelect }: { label: string; onSelect: (p: unknown) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'ann' })}>Pick {label}</button>
  ),
}));
vi.mock('@/components/entity-pickers/ObjectPicker', () => ({
  __esModule: true,
  default: ({ label, onSelect }: { label: string; onSelect: (o: unknown) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'photo-2', object_type: 'artifact', title: 'Beach', summary: null })}>Pick {label}</button>
  ),
}));

const juno = {
  id: 'juno', title: 'Juno', summary: null, privacy_level: 'family', species: 'Dog', breed: 'Labrador Retriever', sex: 'female',
  description: null, cover_artifact_id: null, birth_date_text: 'abt 2011', death_date_text: 'Oct 2024', keeper_count: 2, updated_at: '',
  keepers: [
    { link_id: 'l1', animal_id: 'juno', keeper_id: 'sam', keeper_type: 'person', keeper_title: 'Sam Carter', from_text: 'Jun 2011', to_text: 'Aug 2022', date_start: '2011-06', date_end: '2022-08', label: null, notes: null },
    { link_id: 'l2', animal_id: 'juno', keeper_id: 'emma', keeper_type: 'person', keeper_title: 'Emma Carter', from_text: 'Aug 2022', to_text: 'Oct 2024', date_start: '2022-08', date_end: '2024-10', label: 'Took Juno when Sam moved overseas', notes: null },
  ],
  connected_objects: [
    { relationship_id: 'r1', relationship_type_code: 'appears_in', role: 'artifact', object_id: 'photo-1', object_type: 'artifact', title: 'Juno at Lake George', summary: null, artifact_type_name: 'Photograph' },
    { relationship_id: 'r2', relationship_type_code: 'describes', role: 'story', object_id: 'story-1', object_type: 'story', title: "Juno's first snow", summary: null, artifact_type_name: null },
  ],
  timeline: [
    { kind: 'birth', date: '2011', date_text: 'abt 2011', label: 'Born', source: 'record', object_id: null, object_type: null },
    { kind: 'keeper_start', date: '2011-06', date_text: 'Jun 2011', label: 'Came to live with Sam Carter', source: 'keeper_link', object_id: 'sam', object_type: 'person' },
    { kind: 'photo', date: '2016-07', date_text: 'Jul 2016', label: 'Photo: Juno at Lake George', source: 'photo', object_id: 'photo-1', object_type: 'artifact' },
    { kind: 'death', date: '2024-10', date_text: 'Oct 2024', label: 'Died', source: 'record', object_id: null, object_type: null },
  ],
};

let posts: { url: string; body: unknown }[];

beforeEach(() => {
  posts = [];
  global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return Promise.resolve({ ok: true, status: 201, json: async () => ({ id: 'x' }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => juno });
  });
});

const renderPage = () => render(
  <MemoryRouter initialEntries={['/animals/juno']}>
    <Routes><Route path="/animals/:id" element={<AnimalDetailPage />} /></Routes>
  </MemoryRouter>,
);

describe('AnimalDetailPage', () => {
  it('shows who the pet lived with, and a timeline built from stored dates', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Juno' })).toBeInTheDocument();
    expect(screen.getByText('Labrador Retriever · Female · abt 2011 – Oct 2024')).toBeInTheDocument();
    expect(screen.getByText('Lived with (2)')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sam Carter' })).toHaveAttribute('href', '/people/sam');
    expect(screen.getByText('Jun 2011 – Aug 2022')).toBeInTheDocument();
    expect(screen.getByText(/Took Juno when Sam moved overseas/)).toBeInTheDocument();

    const timeline = screen.getByRole('heading', { name: 'Timeline' }).closest('section')!;
    const rows = within(timeline).getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toEqual([
      "abt 2011BornFrom Juno's record",
      'Jun 2011Came to live with Sam CarterFrom the keeper link',
      "Jul 2016Photo: Juno at Lake GeorgeFrom the photo's date",
      "Oct 2024DiedFrom Juno's record",
    ]);
    // 2011 to 2024.
    expect(screen.getByText('Years').previousSibling).toHaveTextContent('13');
  });

  it('adds a keeper with dates', async () => {
    renderPage();
    await screen.findByText('Lived with (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Pick Keeper' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2025' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a keeper' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({ url: '/api/v1/animals/juno/keepers', body: { keeper_id: 'ann', from: '2025', to: null } });
  });

  it('connects a photo as appears_in from the Media tab', async () => {
    renderPage();
    await screen.findByText('Lived with (2)');
    fireEvent.click(screen.getByRole('tab', { name: 'Media (1)' }));
    expect(screen.getByRole('link', { name: /Juno at Lake George/ })).toHaveAttribute('href', '/artifacts/photo-1');
    fireEvent.click(screen.getByRole('button', { name: 'Pick Photo or artifact' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add photo' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      url: '/api/v1/relationships',
      body: {
        relationship_type_code: 'appears_in',
        members: [{ object_id: 'photo-2', role: 'artifact' }, { object_id: 'juno', role: 'subject' }],
      },
    });
  });
});
