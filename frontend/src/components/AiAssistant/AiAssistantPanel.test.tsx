import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiAssistantPanel from './AiAssistantPanel';

let currentRole: 'admin' | 'editor' = 'editor';

vi.mock('@/contexts/AuthContext.js', () => ({
  useAuth: () => ({ user: { id: 'user-1', email: 'user@example.test', display_name: 'Test User', role: currentRole } }),
}));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  currentRole = 'editor';
  fetchMock = vi.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.useRealTimers();
});

function jsonOk(body: unknown) {
  return Promise.resolve({ ok: true, json: async () => body });
}
function jsonErr(status: number, body: unknown) {
  return Promise.resolve({ ok: false, status, json: async () => body });
}

describe('AiAssistantPanel', () => {
  it('renders a clear error on the turn when extraction fails (e.g. no API key configured)', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/intake' && (!init || init.method === undefined)) return jsonOk({ items: [] });
      if (url === '/api/v1/intake' && init?.method === 'POST') return jsonOk({ intakeItemId: 'item-1' });
      if (url === '/api/v1/intake/item-1') {
        return jsonOk({ item: { id: 'item-1', source_text: 'John Smith.', status: 'failed', created_at: '2026-01-01' }, error: 'No LLM API key is configured.' });
      }
      return jsonErr(404, {});
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    render(<AiAssistantPanel />);
    const input = screen.getByPlaceholderText(/paste research text/i);
    await userEvent.type(input, 'John Smith.');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    await vi.advanceTimersByTimeAsync(2000);

    expect(await screen.findByText('No LLM API key is configured.')).toBeInTheDocument();
  });

  it('shows proposal cards once extraction succeeds, and lets the reviewer accept and commit', async () => {
    const proposal = {
      id: 'prop-1',
      intake_item_id: 'item-2',
      proposal_type: 'fact',
      payload: { citations: [{ quote: 'John Smith was a sailor', citationStatus: 'verified' }], statement: 'John Smith was a sailor.', subjectRef: 'person_1' },
      confidence: null,
      decision: null,
      edited_payload: null,
      committed_object_id: null,
    };
    let decided = false;

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/intake' && (!init || init.method === undefined)) return jsonOk({ items: [] });
      if (url === '/api/v1/intake' && init?.method === 'POST') return jsonOk({ intakeItemId: 'item-2' });
      if (url === '/api/v1/intake/item-2') return jsonOk({ item: { id: 'item-2', source_text: 'John Smith was a sailor.', status: 'awaiting_review', created_at: '2026-01-01' }, error: null });
      if (url === '/api/v1/intake/item-2/proposals' && (!init || init.method === undefined)) {
        return jsonOk({ proposals: [{ ...proposal, decision: decided ? 'accept' : null }], conflicts: [] });
      }
      if (url === '/api/v1/intake/item-2/proposals/prop-1' && init?.method === 'POST') {
        decided = true;
        return jsonOk({ proposal: { ...proposal, decision: 'accept' } });
      }
      if (url === '/api/v1/intake/item-2/commit' && init?.method === 'POST') {
        return jsonOk({ committed: 1, conflicts: 0 });
      }
      return jsonErr(404, {});
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    render(<AiAssistantPanel />);
    const input = screen.getByPlaceholderText(/paste research text/i);
    await userEvent.type(input, 'John Smith was a sailor.');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await vi.advanceTimersByTimeAsync(2000);

    await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));

    const commitButton = await screen.findByRole('button', { name: /commit accepted/i });
    await userEvent.click(commitButton);

    expect(await screen.findByText('Committed to the tree.')).toBeInTheDocument();
  });

  it('does not duplicate the turn when resubmitting identical text returns the same intake item id', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/intake' && (!init || init.method === undefined)) return jsonOk({ items: [] });
      if (url === '/api/v1/intake' && init?.method === 'POST') return jsonOk({ intakeItemId: 'item-3' });
      if (url === '/api/v1/intake/item-3') {
        return jsonOk({ item: { id: 'item-3', source_text: 'Same text.', status: 'awaiting_review', created_at: '2026-01-01' }, error: null });
      }
      if (url === '/api/v1/intake/item-3/proposals') return jsonOk({ proposals: [], conflicts: [] });
      return jsonErr(404, {});
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    render(<AiAssistantPanel />);
    const input = screen.getByPlaceholderText(/paste research text/i);

    await userEvent.type(input, 'Same text.');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await vi.advanceTimersByTimeAsync(2000);
    await waitFor(() => expect(screen.getAllByText('Same text.')).toHaveLength(1));

    await userEvent.type(input, 'Same text.');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await vi.advanceTimersByTimeAsync(2000);

    expect(screen.getAllByText('Same text.')).toHaveLength(1);
  });

  it('submits an attached file as multipart FormData, with no explicit Content-Type, and renders unconfirmed_image citations', async () => {
    const proposal = {
      id: 'prop-file-1',
      intake_item_id: 'item-file-1',
      proposal_type: 'fact',
      payload: { citations: [{ quote: 'transcribed from the photo', citationStatus: 'unconfirmed_image' }], statement: 'Shown in the photo.', subjectRef: 'person_1' },
      confidence: null,
      decision: null,
      edited_payload: null,
      committed_object_id: null,
    };

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/intake' && (!init || init.method === undefined)) return jsonOk({ items: [] });
      if (url === '/api/v1/intake' && init?.method === 'POST') return jsonOk({ intakeItemId: 'item-file-1' });
      if (url === '/api/v1/intake/item-file-1') {
        return jsonOk({
          item: {
            id: 'item-file-1', source_text: '', status: 'awaiting_review', created_at: '2026-01-01',
            source_file_path: null, source_file_mime_type: 'image/jpeg', source_file_original_name: 'photo.jpg',
          },
          error: null,
        });
      }
      if (url === '/api/v1/intake/item-file-1/proposals') return jsonOk({ proposals: [proposal], conflicts: [] });
      return jsonErr(404, {});
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    render(<AiAssistantPanel />);
    const file = new File(['fake-bytes'], 'photo.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(fileInput, file);

    expect(screen.getByText(/photo\.jpg/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await vi.advanceTimersByTimeAsync(2000);

    const submitCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/v1/intake' && (init as RequestInit)?.method === 'POST');
    expect(submitCall![1].body).toBeInstanceOf(FormData);
    expect((submitCall![1] as RequestInit).headers).toBeUndefined();

    expect(await screen.findByText(/from image, verify against the source/i)).toBeInTheDocument();
  });

  it('hides the Scan for Suggestions button for a non-admin', async () => {
    fetchMock.mockImplementation(() => jsonOk({ items: [] }));
    render(<AiAssistantPanel />);
    await screen.findByText(/paste research text below/i);
    expect(screen.queryByRole('button', { name: /scan for suggestions/i })).not.toBeInTheDocument();
  });

  it('tells the admin when a scan finds nothing new, rather than silently doing nothing', async () => {
    currentRole = 'admin';
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/intake' && (!init || init.method === undefined)) return jsonOk({ items: [] });
      if (url === '/api/v1/intake/scan-suggestions' && init?.method === 'POST') return jsonOk({ queued: 0 });
      return jsonErr(404, {});
    });

    render(<AiAssistantPanel />);
    await userEvent.click(await screen.findByRole('button', { name: /scan for suggestions/i }));

    expect(await screen.findByText(/nothing new to scan/i)).toBeInTheDocument();
  });

  it('shows the Scan for Suggestions button for an admin, and renders a suggested turn distinctly', async () => {
    currentRole = 'admin';
    const proposal = {
      id: 'prop-sugg-1',
      intake_item_id: 'item-sugg-1',
      proposal_type: 'fact',
      payload: { citations: [{ quote: 'John Smith was a sailor', citationStatus: 'verified' }], statement: 'John Smith was a sailor.', subjectRef: 'person_1' },
      confidence: null,
      decision: null,
      edited_payload: null,
      committed_object_id: null,
    };
    let scanned = false;

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/intake' && (!init || init.method === undefined)) {
        return jsonOk({
          items: scanned
            ? [{
                id: 'item-sugg-1', source_text: 'John Smith was a sailor.', status: 'awaiting_review', created_at: '2026-01-01',
                source_file_path: null, source_file_mime_type: null, source_file_original_name: null,
                source_artifact_id: 'artifact-1', trigger: 'suggested',
              }]
            : [],
        });
      }
      if (url === '/api/v1/intake/scan-suggestions' && init?.method === 'POST') {
        scanned = true;
        return jsonOk({ queued: 1 });
      }
      if (url === '/api/v1/intake/item-sugg-1/proposals') return jsonOk({ proposals: [proposal], conflicts: [] });
      return jsonErr(404, {});
    });

    render(<AiAssistantPanel />);
    const scanButton = await screen.findByRole('button', { name: /scan for suggestions/i });
    await userEvent.click(scanButton);

    expect(await screen.findByText('🔍 Suggested')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /from this artifact/i })).toHaveAttribute('href', '/artifacts/artifact-1');
    // Once as the transcript the facts were read from, once as the fact.
    await waitFor(() => expect(screen.getAllByText('John Smith was a sailor.')).toHaveLength(2));
  });
});

describe('reviewing a batch (#112)', () => {
  const card = (id: string, type: string, payload: Record<string, unknown>) => ({
    id, intake_item_id: 'item-1', proposal_type: type, payload: { citations: [], ...payload },
    confidence: null, decision: null as string | null, edited_payload: null, committed_object_id: null,
  });

  let proposals: ReturnType<typeof card>[];
  let posted: { url: string; body: unknown }[];

  beforeEach(() => {
    posted = [];
    proposals = [
      card('john', 'person', { ref: 'person_1', givenName: 'John', surname: 'Smith', matches: [] }),
      card('born', 'event', { personRef: 'person_1', eventType: 'birth', date: '1920' }),
    ];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { decision?: string };
        posted.push({ url, body });
        if (url.endsWith('/decisions')) proposals = proposals.map((p) => ({ ...p, decision: 'accept' }));
        else proposals = proposals.map((p) => (url.endsWith(`/${p.id}`) ? { ...p, decision: body.decision! } : p));
        return jsonOk({});
      }
      if (url === '/api/v1/intake') {
        return jsonOk({ items: [{ id: 'item-1', source_text: 'John Smith.', status: 'awaiting_review', created_at: '2026-01-01', trigger: 'manual' }] });
      }
      return jsonOk({ proposals, conflicts: [] });
    });
  });

  it('summarizes the turn and accepts everything unmatched in one click', async () => {
    render(<AiAssistantPanel />);
    expect(await screen.findByText('Found 1 person, 1 event.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'John Smith' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Accept all except matched people' }));

    expect(posted).toEqual([{ url: '/api/v1/intake/item-1/decisions', body: { mode: 'accept_unmatched' } }]);
    expect(await screen.findByRole('button', { name: 'Commit Accepted' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Accept all except matched people' })).not.toBeInTheDocument();
  });

  it('offers to reject what depends on a rejected person', async () => {
    render(<AiAssistantPanel />);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Reject' }))[0]);

    await userEvent.click(await screen.findByRole('button', { name: 'Also reject 1 related item' }));

    expect(posted.map((p) => p.url)).toEqual(['/api/v1/intake/item-1/proposals/john', '/api/v1/intake/item-1/proposals/born']);
    await waitFor(() => expect(screen.queryByRole('button', { name: /also reject/i })).not.toBeInTheDocument());
  });

  it('shows why a decision was refused', async () => {
    render(<AiAssistantPanel />);
    const accept = (await screen.findAllByRole('button', { name: 'Accept' }))[0];
    fetchMock.mockImplementationOnce(() => jsonErr(409, { error: 'This intake item is no longer awaiting review' }));

    await userEvent.click(accept);

    expect(await screen.findByText('This intake item is no longer awaiting review')).toBeInTheDocument();
  });
});


describe('inline editing (#112)', () => {
  type Card = {
    id: string; intake_item_id: string; proposal_type: string; payload: Record<string, unknown>;
    confidence: null; decision: string | null; edited_payload: Record<string, unknown> | null; committed_object_id: null;
  };
  const card = (type: string, payload: Record<string, unknown>, extra: Partial<Card> = {}): Card => ({
    id: 'c1', intake_item_id: 'item-1', proposal_type: type, payload: { citations: [], ...payload },
    confidence: null, decision: null, edited_payload: null, committed_object_id: null, ...extra,
  });
  const match = { personId: 'x', score: 82, reasons: [], displayName: 'Alexander Sample', birthYear: null };
  const person = { ref: 'person_1', givenName: 'Alex', surname: 'Sample', birthDate: '1900', deathDate: null, matches: [] };

  let posted: { decision: string; editedPayload?: Record<string, unknown> }[];

  function show(proposal: Card, refusal?: string) {
    posted = [];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)));
        return refusal ? jsonErr(400, { error: refusal }) : jsonOk({});
      }
      if (url === '/api/v1/intake') {
        return jsonOk({ items: [{ id: 'item-1', source_text: 'x', status: 'awaiting_review', created_at: '2026-01-01', trigger: 'manual' }] });
      }
      return jsonOk({ proposals: [proposal], conflicts: [] });
    });
    render(<AiAssistantPanel />);
  }

  const openEditor = async () => userEvent.click(await screen.findByRole('button', { name: 'Edit' }));

  it('shows a person card’s dates and saves a corrected one', async () => {
    show(card('person', person));
    expect(await screen.findByText('born 1900')).toBeInTheDocument();
    await openEditor();

    const birth = screen.getByLabelText('Birth date');
    await userEvent.clear(birth);
    await userEvent.type(birth, '1901');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(posted).toMatchObject([{ decision: 'edit', editedPayload: { birthDate: '1901', givenName: 'Alex' } }]);
  });

  it('edits an event’s type, date and place', async () => {
    show(card('event', { personRef: 'person_1', eventType: 'birth', date: '1920', place: 'Boston' }));
    expect(await screen.findByText('Boston')).toBeInTheDocument();
    await openEditor();

    await userEvent.clear(screen.getByLabelText('Place'));
    await userEvent.type(screen.getByLabelText('Place'), 'Salem');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(posted).toMatchObject([{ editedPayload: { eventType: 'birth', date: '1920', place: 'Salem' } }]);
  });

  it('changes a relationship type', async () => {
    show(card('relationship', { personARef: 'person_1', personBRef: 'person_2', relType: 'parent_of' }));
    await openEditor();

    await userEvent.selectOptions(screen.getByLabelText('Relationship'), 'child_of');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(posted).toMatchObject([{ editedPayload: { relType: 'child_of' } }]);
  });

  it('keeps the form open with the refusal beside the field', async () => {
    show(card('person', person), 'birthDate must be a year');
    await openEditor();
    await userEvent.type(screen.getByLabelText('Birth date'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Birth date must be a year')).toBeInTheDocument();
    expect(screen.getByLabelText('Birth date')).toHaveValue('1900x');
    expect(screen.getByLabelText('Birth date')).toHaveAccessibleDescription('Birth date must be a year');
  });

  it('locks the name once attached to a match, and lets the match be cleared', async () => {
    const payload = { ...person, matches: [match] };
    show(card('person', payload, { decision: 'edit', edited_payload: { ...payload, citations: [], existingPersonId: 'x' } }));
    expect(await screen.findByRole('button', { name: /Alexander Sample/, pressed: true })).toBeInTheDocument();

    await openEditor();
    expect(screen.getByLabelText('Given name')).toBeDisabled();
    expect(screen.getByLabelText('Surname')).toBeDisabled();
    expect(screen.getByText(/recorded as a conflict/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await userEvent.click(screen.getByRole('button', { name: 'Create a new person instead' }));
    expect(posted).toMatchObject([{ decision: 'edit', editedPayload: { existingPersonId: null } }]);
  });

  it('says that saving an undecided matched card creates a new person', async () => {
    show(card('person', { ...person, matches: [match] }));
    await openEditor();
    expect(screen.getByRole('button', { name: 'Save as new person' })).toBeInTheDocument();
  });
});

describe('the source beside its cards (#112)', () => {
  function show(item: Record<string, unknown>) {
    fetchMock.mockImplementation((url: string) => (url === '/api/v1/intake'
      ? jsonOk({ items: [{ id: 'item-1', source_text: '', status: 'committed', created_at: '2026-01-01', trigger: 'manual', source_preview: null, ...item }] })
      : jsonOk({ proposals: [], conflicts: [] })));
    render(<AiAssistantPanel />);
  }

  it('shows the image of a past turn, linked to full size', async () => {
    show({ source_preview: { name: 'letter.jpg', mime_type: 'image/jpeg' } });
    const image = await screen.findByRole('img', { name: 'letter.jpg' });
    expect(image).toHaveAttribute('src', '/api/v1/intake/item-1/file');
    expect(image.closest('a')).toHaveAttribute('href', '/api/v1/intake/item-1/file');
  });

  it('links to a PDF', async () => {
    show({ source_preview: { name: 'will.pdf', mime_type: 'application/pdf' } });
    expect(await screen.findByRole('link', { name: /will\.pdf/ })).toHaveAttribute('href', '/api/v1/intake/item-1/file');
  });

  it('shows the transcript of a suggested turn that has no file', async () => {
    show({ trigger: 'suggested', source_text: 'Dear Mother, we arrived.' });
    expect(await screen.findByText('Dear Mother, we arrived.')).toBeInTheDocument();
  });

  it('says so when an uploaded file was not kept', async () => {
    show({});
    expect(await screen.findByText('The uploaded file was not kept.')).toBeInTheDocument();
  });
});

describe('talking about a batch (#113)', () => {
  const fact = {
    id: 'f1', intake_item_id: 'item-1', proposal_type: 'fact', payload: { citations: [], statement: 'A sailor.', subjectRef: 'p1' },
    confidence: null, decision: null as string | null, edited_payload: null, committed_object_id: null,
  };
  const said = (id: string, role: string, content: string) => ({ id, role, content, created_at: '2026-01-01' });

  function show(status: string, history: ReturnType<typeof said>[], post?: () => Promise<unknown>) {
    let messages = history;
    let decision: string | null = null;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/intake') return jsonOk({ items: [{ id: 'item-1', source_text: 'x', status, created_at: '2026-01-01', trigger: 'manual' }] });
      if (url === '/api/v1/intake/item-1/messages') {
        if (init?.method !== 'POST') return jsonOk({ messages, pending: false });
        if (post) return post();
        const { message } = JSON.parse(String(init.body)) as { message: string };
        messages = [...messages, said('u', 'user', message), said('a', 'assistant', 'Rejected A sailor.')];
        decision = 'reject';
        return jsonOk({ jobId: 'j' });
      }
      return jsonOk({ proposals: [{ ...fact, decision }], conflicts: [] });
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<AiAssistantPanel />);
  }

  const box = () => screen.findByRole('textbox', { name: 'Message about this batch' });

  it('sends an instruction, then shows the reply and the changed cards', async () => {
    show('awaiting_review', []);
    await userEvent.type(await box(), 'drop the sailor{Enter}');

    expect(await screen.findByText('drop the sailor')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(2000);

    expect(await screen.findByText('Rejected A sailor.')).toBeInTheDocument();
    expect(await screen.findByText('reject')).toBeInTheDocument();
    expect(await box()).toHaveValue('');
  });

  it('keeps the draft and says why when a message is refused', async () => {
    show('awaiting_review', [], () => jsonErr(409, { error: 'Still working on your last message' }));
    await userEvent.type(await box(), 'accept all');
    await userEvent.click(screen.getByRole('button', { name: 'Reply' }));

    expect(await screen.findByText('Still working on your last message')).toBeInTheDocument();
    expect(await box()).toHaveValue('accept all');
  });

  it('shows the history of a committed batch, with nowhere to type', async () => {
    show('committed', [said('1', 'user', 'accept all'), said('2', 'assistant', 'Accepted A sailor.')]);
    expect(await screen.findByText('Accepted A sailor.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Message about this batch' })).not.toBeInTheDocument();
  });
});

describe('a date that differs from the tree (#113)', () => {
  it('asks on the card and holds commit until answered', async () => {
    let resolution: string | null = null;
    let posted: unknown;
    const person = {
      id: 'john', intake_item_id: 'item-1', proposal_type: 'person', confidence: null, decision: 'edit',
      edited_payload: null, committed_object_id: null,
      payload: { ref: 'person_1', givenName: 'John', surname: 'Smith', citations: [], matches: [] },
    };
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { resolution: string };
        posted = { url, body };
        resolution = body.resolution;
        return jsonOk({});
      }
      if (url === '/api/v1/intake') {
        return jsonOk({ items: [{ id: 'item-1', source_text: 'John Smith.', status: 'awaiting_review', created_at: '2026-01-01', trigger: 'manual' }] });
      }
      return jsonOk({
        proposals: [person],
        conflicts: [{ id: 'c1', proposal_id: 'john', record_type: 'person', field_name: 'birthDate', existing_value: '1901', incoming_value: '1902', resolution }],
      });
    });
    render(<AiAssistantPanel />);
    expect(await screen.findByRole('button', { name: 'Commit (1 date to choose)' })).toBeDisabled();
    expect(screen.queryByText(/found at commit/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Use 1902' }));

    expect(posted).toEqual({ url: '/api/v1/intake/item-1/conflicts/c1', body: { resolution: 'accept_incoming' } });
    expect(await screen.findByRole('button', { name: 'Commit Accepted' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Use 1902' })).toHaveAttribute('aria-pressed', 'true');
  });
});
