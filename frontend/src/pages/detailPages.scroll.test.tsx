import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ClaimDetailPage from './ClaimDetailPage';
import CollectionDetailPage from './CollectionDetailPage';
import StoryDetailPage from './StoryDetailPage';

/* The AppShell clips its contents, so every page has to provide its own scroll
   container. These three borrowed the list pages' .page class, which leaves the
   scrolling to a card grid they do not have, and everything below the fold was
   unreachable on a desktop-sized window. */

vi.mock('@/components/AppShell/AppShell', () => ({
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('@/components/Navbar/Navbar', () => ({ default: () => null }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ canCreate: false, canEdit: false, canDelete: false }),
}));

const record = {
  id: 'x-1',
  title: 'Sample record',
  statement: 'Sample record',
  summary: null,
  description: null,
  privacy_level: 'family',
  collection_type: 'manual',
  cover_artifact_id: null,
  item_count: 0,
  items: [],
  tags: [],
  story_type: 'memory',
  body_markdown: 'Text.',
  narrator_person_id: null,
  narrator_title: null,
  status: 'proposed',
  confidence_level_name: null,
  confidence_score: null,
  subjects: [],
  evidence: [],
  date_text: null,
  notes: null,
  connected_objects: [],
};

beforeEach(() => {
  global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => record });
});

describe('detail pages scroll as a whole', () => {
  it.each([
    ['collection', CollectionDetailPage],
    ['story', StoryDetailPage],
    ['claim', ClaimDetailPage],
  ])('gives the %s page a scroll container', async (_name, Page) => {
    render(
      <MemoryRouter initialEntries={['/x-1']}>
        <Routes>
          <Route path="/:id" element={<Page />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Sample record' });

    const root = screen.getByRole('main').firstElementChild as HTMLElement;
    expect(getComputedStyle(root).overflowY).toBe('auto');
  });
});
