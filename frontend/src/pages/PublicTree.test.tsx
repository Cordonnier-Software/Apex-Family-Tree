import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PublicPersonPage from './PublicPersonPage';
import PublicTreePage from './PublicTreePage';

const auth = vi.hoisted(() => ({ isAuthenticated: false, isLoading: false }));
vi.mock('@/contexts/AuthContext.js', () => ({ useAuth: () => auth }));

const info = { title: 'The Hollis Family', years: 100, people: 5, enabled: true, account_requests: true };
const thomas = { id: 'thomas', name: 'Thomas Brandt', lifespan: '1848–1915' };
const henry = {
  id: 'henry', name: 'Henry Hollis', lifespan: 'b. 1890', surname: 'Hollis',
  events: [
    { type: 'birth', date: '4 Feb 1890', place: 'Reading, Pennsylvania' },
    { type: 'marriage', date: '1920', place: 'Omaha, Nebraska', spouse: null },
  ],
  parents: [{
    people: [{ id: 'samuel', name: 'Samuel Hollis', lifespan: '1820–1889' }],
    siblings: [{ id: 'eliza', name: 'Eliza Hollis', lifespan: '1852–1921' }],
  }],
  unions: [{ spouse: thomas, children: [{ id: 'clara', name: 'Clara Brandt', lifespan: null }] }],
};

let answers: Record<string, unknown>;
const asked: string[] = [];

beforeEach(() => {
  auth.isAuthenticated = false;
  asked.length = 0;
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  answers = {
    '': info,
    '/surnames': { data: [{ surname: 'Hollis', count: 3 }, { surname: 'O’Brien & Co', count: 1 }] },
    '/people': {
      data: [
        { ...thomas, birth: { date: '1848', place: null }, death: { date: '1915', place: 'Omaha' }, spouses: [] },
        { id: 'henry', name: 'Henry Hollis', lifespan: 'b. 1890', birth: { date: '4 Feb 1890', place: 'Reading' }, death: null, spouses: [thomas] },
      ],
      page: 1, total_pages: 3, total_count: 60,
    },
    '/people/henry': henry,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).replace('/api/v1/public', '');
    asked.push(path);
    const answer = answers[path.split('?')[0]];
    return new Response(JSON.stringify(answer ?? { error: 'Not found' }), { status: answer ? 200 : 404 });
  }));
});

const open = (at: string) => render(
  <MemoryRouter initialEntries={[at]}>
    <Routes>
      <Route path="/public" element={<PublicTreePage />} />
      <Route path="/public/people/:id" element={<PublicPersonPage />} />
    </Routes>
  </MemoryRouter>,
);

describe('the public search page', () => {
  it('lists people with links, and says what the tree is', async () => {
    open('/public');
    const row = (await screen.findByRole('link', { name: 'Henry Hollis' })).closest('tr')!;
    expect(within(row).getByText('4 Feb 1890')).toBeInTheDocument();
    expect(within(row).getByRole('link')).toHaveAttribute('href', '/public/people/henry');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('The Hollis Family');
    expect(screen.getByText(/only shows records over 100 years old/)).toBeInTheDocument();
    expect(document.title).toBe('The Hollis Family');
  });

  it('puts the search in the address, and starts again from page one', async () => {
    open('/public?surname=Brandt&page=2');
    const surname = await screen.findByLabelText('Surname');
    expect(surname).toHaveValue('Brandt');
    fireEvent.change(surname, { target: { value: ' Hollis ' } });
    fireEvent.change(screen.getByLabelText('Born from'), { target: { value: '1850' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(asked).toContain('/people?surname=Hollis&born_from=1850'));
  });

  it('keeps the search when turning a page', async () => {
    open('/public?surname=Hollis');
    expect(await screen.findByRole('link', { name: 'Next' })).toHaveAttribute('href', '/public?surname=Hollis&page=2');
    expect(screen.queryByRole('link', { name: 'Previous' })).not.toBeInTheDocument();
  });

  it('links surnames safely', async () => {
    open('/public');
    expect(await screen.findByRole('link', { name: 'O’Brien & Co' }))
      .toHaveAttribute('href', `/public?${new URLSearchParams({ surname: 'O’Brien & Co' })}`);
  });

  it('says when nobody matches', async () => {
    answers['/people'] = { data: [], page: 1, total_pages: 0, total_count: 0 };
    open('/public?surname=Nobody');
    expect(await screen.findByText(/Nobody on the public tree matches/)).toBeInTheDocument();
  });

  it('shows only a way in when the tree is off', async () => {
    answers = {};
    open('/public');
    expect(await screen.findByText('This family tree is only open to members.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });

  it('tells an admin that they are looking at a preview', async () => {
    answers[''] = { ...info, enabled: false };
    auth.isAuthenticated = true;
    open('/public');
    expect(await screen.findByText(/only admins can see this page/)).toBeInTheDocument();
  });
});

describe('the browser tab', () => {
  it('goes back to the app name, not the title the server sent', async () => {
    document.title = 'Henry Hollis (b. 1890) · The Hollis Family';
    const { unmount } = open('/public/people/henry');
    await screen.findByRole('heading', { level: 1, name: 'Henry Hollis' });
    unmount();
    expect(document.title).toBe('Apex Family Tree');
  });
});

describe('inviting visitors', () => {
  const invitations = () => screen.queryAllByRole('link', { name: 'Request an account' });

  it('offers an account request when requests are open', async () => {
    open('/public/people/henry');
    await screen.findByRole('heading', { name: 'Henry Hollis' });
    expect(invitations().length).toBeGreaterThan(0);
    expect(invitations()[0]).toHaveAttribute('href', '/signup');
  });

  it('does not when they are closed, or to a member', async () => {
    answers[''] = { ...info, account_requests: false };
    const { unmount } = open('/public/people/henry');
    await waitFor(() => expect(invitations()).toHaveLength(0));
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    unmount();

    answers[''] = info;
    auth.isAuthenticated = true;
    open('/public/people/henry');
    expect(await screen.findByRole('link', { name: 'Open the full tree' })).toHaveAttribute('href', '/');
    expect(invitations()).toHaveLength(0);
  });
});

describe('a public person page', () => {
  it('shows the records on hand and links the family', async () => {
    open('/public/people/henry');
    expect(await screen.findByRole('heading', { level: 1, name: 'Henry Hollis' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Birth 4 Feb 1890 Reading, Pennsylvania/ })).toBeInTheDocument();
    for (const [name, id] of [['Samuel Hollis', 'samuel'], ['Eliza Hollis', 'eliza'], ['Thomas Brandt', 'thomas'], ['Clara Brandt', 'clara']]) {
      expect(screen.getByRole('link', { name })).toHaveAttribute('href', `/public/people/${id}`);
    }
    expect(document.title).toBe('Henry Hollis (b. 1890) · The Hollis Family');
  });

  it('does not remark on a missing death', async () => {
    open('/public/people/henry');
    await screen.findByRole('heading', { level: 1, name: 'Henry Hollis' });
    expect(screen.queryByText(/private|hidden|death/i)).not.toBeInTheDocument();
  });

  it('gives a hidden person the same page as a wrong link', async () => {
    open('/public/people/ruth');
    expect(await screen.findByText(/This person is not on the public tree/)).toBeInTheDocument();
  });
});
