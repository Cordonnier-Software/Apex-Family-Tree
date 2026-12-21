import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GuidePage from './GuidePage';

vi.mock('@/contexts/AuthContext.js', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'w@e.test', display_name: 'Wes', role: 'admin' },
    logout: vi.fn(),
    isAuthenticated: true,
    isLoading: false,
  }),
}));

const renderPage = () => render(<MemoryRouter><GuidePage /></MemoryRouter>);

beforeEach(() => vi.stubGlobal('__APP_VERSION__', '0.0.0'));
afterEach(() => vi.unstubAllGlobals());

describe('GuidePage', () => {
  it('covers the hidden tree interactions', () => {
    renderPage();
    for (const heading of [
      'Working with the tree',
      'Adding relatives',
      'Setting the home person',
      'The wizard and the editor',
      'Searching and filtering',
    ]) {
      expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    }
    expect(screen.getByText('Double-click a person')).toBeInTheDocument();
    expect(screen.getByText('Right-click a person')).toBeInTheDocument();
  });

  it('points at the other Help pages', () => {
    renderPage();
    expect(screen.getByRole('link', { name: 'FAQ' })).toHaveAttribute('href', '/faq');
    expect(screen.getByRole('link', { name: 'Glossary' })).toHaveAttribute('href', '/glossary');
  });
});
