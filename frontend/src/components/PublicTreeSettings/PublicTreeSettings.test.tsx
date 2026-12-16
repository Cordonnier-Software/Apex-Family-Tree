import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PublicTreeSettings from './PublicTreeSettings';

const settings = { enabled: false, years: 100, title: '', login_link: true, invite_requests: true, search_engines: false };
let siteUrl: string | null;
const stats = { years: 100, total: 20, public: 12, living: 4, private: 1, recent: 1, no_dates: 1, no_death_record: 1 };

const onError = vi.fn();
const onSuccess = vi.fn();
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  siteUrl = 'https://tree.example.test';
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as typeof settings;
      if (body.years === null) return new Response(JSON.stringify({ error: 'Years must be a whole number' }), { status: 400 });
      return new Response(JSON.stringify({ settings: { ...body, years: Number(body.years) }, site_url: siteUrl, stats }), { status: 200 });
    }
    if (url.includes('years=10&') || url.endsWith('years=10')) {
      return new Response(JSON.stringify({ error: 'Years must be a whole number from 75 to 300' }), { status: 400 });
    }
    if (url.endsWith('years=150')) return new Response(JSON.stringify({ settings, site_url: siteUrl, stats: { ...stats, years: 150, public: 7 } }), { status: 200 });
    return new Response(JSON.stringify({ settings, site_url: siteUrl, stats }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
});

const open = (accountRequestsOpen = true) => render(
  <PublicTreeSettings accountRequestsOpen={accountRequestsOpen} onError={onError} onSuccess={onSuccess} />,
  { wrapper: MemoryRouter },
);
const puts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PUT');

describe('PublicTreeSettings', () => {
  it('shows who would be published and who needs research', async () => {
    open();
    expect(await screen.findByText(/of 20 people would be on the public tree/)).toHaveTextContent('12 of 20');
    expect(screen.getByRole('link', { name: 'Tree Issues' })).toHaveAttribute('href', '/tools/tree-issues?type=public_tree_no_dates');
  });

  it('turns it on only when saved', async () => {
    open();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Public tree is on/ }));
    expect(puts()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('Saved. The public tree is on, showing 12 people.'));
    expect(JSON.parse(String((puts()[0][1] as RequestInit).body))).toEqual({ ...settings, enabled: true, years: '100' });
  });

  it('previews another limit without saving it', async () => {
    open();
    fireEvent.change(await screen.findByLabelText(/Show records more than/), { target: { value: '150' } });
    expect(await screen.findByText(/of 20 people would be/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/of 20 people would be/)).toHaveTextContent('7 of 20'));
    expect(puts()).toHaveLength(0);
  });

  it('explains a limit that is out of range, and does not save an empty one', async () => {
    open();
    const years = await screen.findByLabelText(/Show records more than/);
    fireEvent.change(years, { target: { value: '10' } });
    expect(await screen.findByText('Years must be a whole number from 75 to 300')).toBeInTheDocument();
    fireEvent.change(years, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Years must be a whole number'));
  });

  it('names the address search engines would list, or asks for one', async () => {
    const { unmount } = open();
    expect(await screen.findByRole('checkbox', { name: /Let search engines list it/ })).not.toBeChecked();
    expect(screen.getByText(/under https:\/\/tree\.example\.test/)).toBeInTheDocument();
    unmount();
    siteUrl = null;
    open();
    expect(await screen.findByText(/Needs the site address/)).toBeInTheDocument();
  });

  it('says when the invitation can have no effect', async () => {
    open(false);
    expect(await screen.findByText(/account requests are closed/)).toBeInTheDocument();
  });
});
