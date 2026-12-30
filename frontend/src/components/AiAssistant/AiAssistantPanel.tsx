import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAiAssistantStore } from '@/stores/aiAssistantStore';
import { useAuth } from '@/contexts/AuthContext.js';
import IntakeChat from './IntakeChat';
import ProposalCard from './ProposalCard';
import type { IntakeConflict, IntakeItem, IntakeProposal } from './intakeReview';
import {
  describeConflict, groupByPerson, personNames, proposalSummary, relatedProposals, turnSummary, unresolvedCount,
} from './intakeReview';
import styles from './AiAssistantPanel.module.css';

// 150 attempts at 2s comfortably outlasts the provider client's own 120s
// request timeout plus its retries, matching Phase 0.5's transcribe poll.
async function pollIntakeItem(id: string): Promise<IntakeItem> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const res = await fetch(`/api/v1/intake/${id}`);
    if (!res.ok) throw new Error('Failed to check extraction status');
    const body = await res.json() as { item: IntakeItem; error: string | null };
    if (body.item.status === 'awaiting_review' || body.item.status === 'failed') {
      if (body.item.status === 'failed') throw new Error(body.error ?? 'Extraction failed');
      return body.item;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error('Extraction is taking longer than expected. It may still finish — reopen the panel in a minute.');
}

interface TurnProps {
  item: IntakeItem;
  pending: boolean;
  error: string | null;
}

/** The document a turn was read from. It stays in view while the turn's
 *  cards scroll past, so their quotes can be checked against it. */
const SourcePreview: React.FC<{ item: IntakeItem }> = ({ item }) => {
  const file = item.source_preview;
  const url = `/api/v1/intake/${item.id}/file`;

  if (file?.mime_type.startsWith('image/')) {
    return (
      <a className={styles.sourcePreview} href={url} target="_blank" rel="noreferrer" title="Open full size">
        <img src={url} alt={file.name} className={styles.userBubbleImage} />
      </a>
    );
  }
  if (file) {
    return (
      <a className={`${styles.sourcePreview} ${styles.fileChip}`} href={url} target="_blank" rel="noreferrer">
        📎 {file.name}
      </a>
    );
  }
  // Just submitted: the server has not described the file yet.
  if (item.source_file_original_name) return <span className={styles.fileChip}>📎 {item.source_file_original_name}</span>;

  // No file. A suggested turn was read from a transcript; an upload with no
  // text and no file left is one that was rejected or failed.
  if (item.trigger === 'suggested') {
    return <p className={styles.sourceTranscript}>{item.source_text}</p>;
  }
  const lost = !item.source_text && (item.status === 'committed' || item.status === 'failed');
  return lost ? <p className={styles.muted}>The uploaded file was not kept.</p> : null;
};

/** One past submission, rendered as a chat "turn": the pasted text and/or
 *  attached file, then the assistant's reply as a list of structured
 *  proposal cards (not free-text chat) once extraction finishes. */
const IntakeTurn: React.FC<TurnProps> = ({ item: initialItem, pending, error }) => {
  // A manual submission's extraction is actively polled by the parent
  // (handleSubmit), which owns pendingItemId/errorsByItem for it. A
  // 'suggested' item (#73 Phase 3) is created by a scan the parent doesn't
  // track the same way -- several may be queued at once -- so this turn
  // polls its own status independently until it settles.
  const [item, setItem] = useState(initialItem);
  const [selfError, setSelfError] = useState<string | null>(null);

  // The parent actively updates its items array as a manual submission's
  // extraction resolves (pollIntakeItem) -- that new prop value has to win
  // here too, or this turn keeps showing its stale initial mount state.
  useEffect(() => {
    setItem(initialItem);
  }, [initialItem]);
  const [proposals, setProposals] = useState<IntakeProposal[]>([]);
  const [conflicts, setConflicts] = useState<IntakeConflict[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [committed, setCommitted] = useState(item.status === 'committed');

  const [replying, setReplying] = useState(false);

  const loadProposals = useCallback(async () => {
    const res = await fetch(`/api/v1/intake/${item.id}/proposals`);
    if (!res.ok) return;
    const body = await res.json() as { proposals: IntakeProposal[]; conflicts: IntakeConflict[] };
    setProposals(body.proposals);
    setConflicts(body.conflicts);
    setLoaded(true);
  }, [item.id]);

  useEffect(() => {
    if (item.status === 'awaiting_review' || item.status === 'committed') void loadProposals();
  }, [item.status, loadProposals]);

  useEffect(() => {
    if (item.trigger !== 'suggested' || (item.status !== 'pending' && item.status !== 'extracting')) return;
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; attempt < 150 && !cancelled; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const res = await fetch(`/api/v1/intake/${item.id}`);
        if (!res.ok || cancelled) return;
        const body = await res.json() as { item: IntakeItem; error: string | null };
        if (body.item.status === 'awaiting_review') {
          if (!cancelled) setItem(body.item);
          return;
        }
        if (body.item.status === 'failed') {
          if (!cancelled) {
            setItem(body.item);
            setSelfError(body.error ?? 'Extraction failed');
          }
          return;
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, item.trigger]);

  const [decisionError, setDecisionError] = useState<string | null>(null);

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`/api/v1/intake/${item.id}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const failure = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(failure.error ?? 'Could not save that decision');
    }
  };

  // Reloads even after a failure: part of a run of decisions may have saved.
  const attempt = async (work: () => Promise<void>): Promise<string | null> => {
    setDecisionError(null);
    let failure: string | null = null;
    try {
      await work();
    } catch (err) {
      failure = err instanceof Error ? err.message : 'Could not save that decision';
    }
    await loadProposals();
    return failure;
  };

  const save = async (work: () => Promise<void>) => setDecisionError(await attempt(work));

  /** A refused edit goes back to its card; anything else is shown on the turn. */
  const decide = async (proposalId: string, decision: 'accept' | 'edit' | 'reject', editedPayload?: Record<string, unknown>) => {
    const failure = await attempt(() => post(`proposals/${proposalId}`, { decision, editedPayload }));
    if (decision !== 'edit') setDecisionError(failure);
    return failure;
  };

  const resolve = (conflictId: string, resolution: 'accept_incoming' | 'keep_existing') =>
    save(() => post(`conflicts/${conflictId}`, { resolution }));

  const acceptUnmatched = () => save(() => post('decisions', { mode: 'accept_unmatched' }));

  const rejectAll = (targets: IntakeProposal[]) => save(async () => {
    for (const target of targets) await post(`proposals/${target.id}`, { decision: 'reject' });
  });

  const handleCommit = async () => {
    setCommitting(true);
    setCommitError(null);
    try {
      const res = await fetch(`/api/v1/intake/${item.id}/commit`, { method: 'POST' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'Commit failed');
      }
      setCommitted(true);
      void loadProposals();
    } catch (err) {
      setCommitError(err instanceof Error ? err.message : 'Commit failed');
    } finally {
      setCommitting(false);
    }
  };

  const remaining = unresolvedCount(proposals);
  const unanswered = committed ? 0 : conflicts.filter((conflict) => !conflict.resolution).length;
  const selfPending = item.status === 'pending' || item.status === 'extracting';
  const isPending = pending || (item.trigger === 'suggested' && selfPending);
  const effectiveError = error ?? selfError;
  const names = personNames(proposals);
  // The same rule the server applies: a possible match keeps its own review.
  const canBulkAccept = !committed && proposals.some((proposal) => !proposal.decision
    && !(proposal.proposal_type === 'person' && ((proposal.payload.matches as unknown[] | undefined)?.length ?? 0) > 0));

  return (
    <div className={styles.turn}>
      {item.trigger === 'suggested' ? (
        <div className={styles.suggestedBubble}>
          <span className={styles.suggestedBadge}>🔍 Suggested</span>
          {item.source_artifact_id && (
            <a href={`/artifacts/${item.source_artifact_id}`} className={styles.suggestedLink} target="_blank" rel="noreferrer">
              from this artifact
            </a>
          )}
        </div>
      ) : item.source_text && (
        <div className={styles.userBubble}>
          <p className={styles.userBubbleText}>{item.source_text}</p>
        </div>
      )}

      <SourcePreview item={item} />

      <div className={styles.assistantReply}>
        {isPending && <p className={styles.muted}>Reading the source and looking for citable facts…</p>}
        {!isPending && effectiveError && <p className={styles.error}>{effectiveError}</p>}

        {!isPending && !effectiveError && loaded && proposals.length === 0 && (
          <p className={styles.muted}>No citable facts found in this source.</p>
        )}

        {proposals.length > 0 && <p className={styles.turnSummary}>{turnSummary(proposals)}</p>}

        {canBulkAccept && (
          <button type="button" className={styles.bulkButton} onClick={() => void acceptUnmatched()}>
            Accept all except matched people
          </button>
        )}

        {groupByPerson(proposals).map((group) => (
          <section key={group.key} className={styles.personGroup}>
            <h3 className={styles.personHeading}>{group.title}</h3>
            {group.proposals.map((proposal) => {
              const dependents = !committed && proposal.proposal_type === 'person' && proposal.decision === 'reject'
                ? relatedProposals(proposal, proposals).filter((related) => related.decision !== 'reject')
                : [];
              return (
                <React.Fragment key={proposal.id}>
                  <ProposalCard
                    proposal={proposal}
                    summary={proposalSummary(proposal, names)}
                    disabled={committed}
                    conflicts={conflicts.filter((conflict) => conflict.proposal_id === proposal.id)}
                    onResolve={(conflictId, resolution) => void resolve(conflictId, resolution)}
                    onDecide={(decision, editedPayload) => decide(proposal.id, decision, editedPayload)}
                  />
                  {dependents.length > 0 && (
                    <button type="button" className={styles.smallButtonDanger} onClick={() => void rejectAll(dependents)}>
                      Also reject {dependents.length} related item{dependents.length === 1 ? '' : 's'}
                    </button>
                  )}
                </React.Fragment>
              );
            })}
          </section>
        ))}

        {decisionError && <p className={styles.error}>{decisionError}</p>}

        {committed && conflicts.length > 0 && (
          <div className={styles.conflictBanner}>
            <strong>{conflicts.length} conflict{conflicts.length === 1 ? '' : 's'}</strong> noted at commit.
            <ul>
              {conflicts.map((conflict) => (
                <li key={conflict.id}>{describeConflict(conflict, proposals, names)}</li>
              ))}
            </ul>
          </div>
        )}

        {(committed || (loaded && proposals.length > 0)) && (
          <IntakeChat
            itemId={item.id}
            open={!committed}
            onApplied={loadProposals}
            onPendingChange={setReplying}
          />
        )}

        {loaded && proposals.length > 0 && !committed && (
          <div className={styles.commitRow}>
            <button
              type="button"
              className={styles.commitButton}
              disabled={committing || replying || remaining > 0 || unanswered > 0}
              onClick={() => void handleCommit()}
            >
              {committing ? 'Committing…' : remaining > 0 ? `Commit (${remaining} undecided)`
                : unanswered > 0 ? `Commit (${unanswered} date${unanswered === 1 ? '' : 's'} to choose)` : 'Commit Accepted'}
            </button>
          </div>
        )}
        {committed && <p className={styles.committedNote}>Committed to the tree.</p>}
        {commitError && <p className={styles.error}>{commitError}</p>}
      </div>
    </div>
  );
};

// Same five types the backend's ALLOWED_UPLOAD_MIME_TYPES accepts.
const ACCEPTED_FILE_TYPES = 'image/jpeg,image/png,image/gif,image/webp,application/pdf';

/** The global AI Assistant panel's content (#73). AiAssistantHost portals
 *  this in; it is otherwise a normal component so it's easy to test. */
const AiAssistantPanel: React.FC = () => {
  const close = useAiAssistantStore((s) => s.close);
  const { user } = useAuth();
  const [items, setItems] = useState<IntakeItem[]>([]);
  const [text, setText] = useState('');
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  const [errorsByItem, setErrorsByItem] = useState<Record<string, string>>({});
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadItems = useCallback(async () => {
    const res = await fetch('/api/v1/intake');
    if (!res.ok) return;
    const body = await res.json() as { items: IntakeItem[] };
    // Oldest first, so the transcript reads top-to-bottom like a chat log.
    const ordered = [...body.items].reverse();
    setItems(ordered);

    // A previously-failed submission's error lives on its ai_job, not on the
    // item row itself -- fetch it so history doesn't render a silently blank
    // reply for a turn that failed before this session opened the panel.
    for (const item of ordered) {
      if (item.status !== 'failed') continue;
      const detail = await fetch(`/api/v1/intake/${item.id}`);
      if (!detail.ok) continue;
      const detailBody = await detail.json() as { error: string | null };
      setErrorsByItem((prev) => ({ ...prev, [item.id]: detailBody.error ?? 'Extraction failed' }));
    }
  }, []);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    // jsdom (unit tests) has no scrollTo implementation on Element.
    scrollRef.current?.scrollTo?.({ top: scrollRef.current.scrollHeight });
  }, [items, pendingItemId]);

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if (!trimmed && !attachedFile) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      let res: Response;
      if (attachedFile) {
        const formData = new FormData();
        formData.append('file', attachedFile);
        if (trimmed) formData.append('text', trimmed);
        // No Content-Type header: the browser sets the multipart boundary
        // itself, and setting it by hand here would omit that boundary.
        res = await fetch('/api/v1/intake', { method: 'POST', body: formData });
      } else {
        res = await fetch('/api/v1/intake', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: trimmed }),
        });
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'Submission failed');
      }
      const { intakeItemId } = await res.json() as { intakeItemId: string };

      setText('');
      setAttachedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setItems((prev) => (prev.some((item) => item.id === intakeItemId)
        ? prev
        : [...prev, {
            id: intakeItemId,
            source_text: trimmed,
            status: 'extracting',
            created_at: new Date().toISOString(),
            source_file_path: null,
            source_file_mime_type: attachedFile?.type ?? null,
            source_file_original_name: attachedFile?.name ?? null,
            source_artifact_id: null,
            trigger: 'manual',
          }]));
      setErrorsByItem((prev) => { const { [intakeItemId]: _omit, ...rest } = prev; return rest; });
      setPendingItemId(intakeItemId);

      try {
        const finished = await pollIntakeItem(intakeItemId);
        setItems((prev) => prev.map((item) => (item.id === intakeItemId ? finished : item)));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Extraction failed';
        setItems((prev) => prev.map((item) => (item.id === intakeItemId ? { ...item, status: 'failed' } : item)));
        setErrorsByItem((prev) => ({ ...prev, [intakeItemId]: message }));
      } finally {
        setPendingItemId(null);
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setSubmitting(false);
    }
  };

  // #73 Phase 3. Admin-only server-side (the route 403s anyone else), and
  // the button is hidden for anyone else too rather than shown-then-denied.
  const handleScan = async () => {
    setScanning(true);
    setScanError(null);
    setScanNotice(null);
    try {
      const res = await fetch('/api/v1/intake/scan-suggestions', { method: 'POST' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'Scan failed');
      }
      const { queued } = await res.json() as { queued: number };
      if (queued === 0) {
        setScanNotice('Nothing new to scan — every transcribed artifact has already been reviewed.');
      }
      await loadItems();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Scan failed');
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className={styles.panel} role="dialog" aria-label="AI Assistant">
      <div className={styles.header}>
        <span className={styles.title}>AI Assistant</span>
        {user?.role === 'admin' && (
          <button
            type="button"
            className={styles.scanButton}
            disabled={scanning}
            onClick={() => void handleScan()}
            title="Scan existing artifacts with a transcript for facts worth suggesting"
          >
            {scanning ? 'Scanning…' : '🔍 Scan for Suggestions'}
          </button>
        )}
        <button type="button" className={styles.closeButton} aria-label="Close AI Assistant" onClick={close}>
          ×
        </button>
      </div>

      <div className={styles.transcript} ref={scrollRef}>
        {items.length === 0 && (
          <p className={styles.muted}>
            Paste research text below — a letter transcript, an obituary, a census note — and I&apos;ll propose
            facts to add, each backed by a quote from what you pasted. Nothing is added to the tree until you
            review and commit it.
          </p>
        )}
        {items.map((item) => (
          <IntakeTurn
            key={item.id}
            item={item}
            pending={item.id === pendingItemId}
            error={errorsByItem[item.id] ?? null}
          />
        ))}
      </div>

      {submitError && <p className={styles.error}>{submitError}</p>}
      {scanError && <p className={styles.error}>{scanError}</p>}
      {scanNotice && <p className={styles.muted}>{scanNotice}</p>}

      <div className={styles.inputRow}>
        {attachedFile && (
          <div className={styles.attachedFileRow}>
            <span className={styles.fileChip}>📎 {attachedFile.name}</span>
            <button
              type="button"
              className={styles.removeFileButton}
              aria-label="Remove attached file"
              onClick={() => {
                setAttachedFile(null);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
            >
              ×
            </button>
          </div>
        )}
        <textarea
          className={styles.textInput}
          placeholder="Paste research text to analyze…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          disabled={submitting}
        />
        <div className={styles.inputActions}>
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_FILE_TYPES}
            className={styles.hiddenFileInput}
            onChange={(e) => setAttachedFile(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            className={styles.attachButton}
            disabled={submitting}
            onClick={() => fileInputRef.current?.click()}
          >
            {attachedFile ? 'Change file' : 'Attach file'}
          </button>
          <button
            type="button"
            className={styles.sendButton}
            disabled={submitting || (!text.trim() && !attachedFile)}
            onClick={() => void handleSubmit()}
          >
            {submitting ? 'Sending…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default AiAssistantPanel;
