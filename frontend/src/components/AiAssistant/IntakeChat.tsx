import React, { useCallback, useEffect, useRef, useState } from 'react';
import styles from './AiAssistantPanel.module.css';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

interface Props {
  itemId: string;
  /** False once committed: the history stays, the input goes. */
  open: boolean;
  /** Called when a reply arrives, since it may have changed the cards. */
  onApplied: () => Promise<void>;
  onPendingChange: (pending: boolean) => void;
}

/** The conversation about one batch (#113). It sits inside its turn, so a
 *  pasted document in the panel's own box is never taken for an instruction. */
const IntakeChat: React.FC<Props> = ({ itemId, open, onApplied, onPendingChange }) => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/v1/intake/${itemId}/messages`;

  // Held in a ref so a new callback from the parent does not restart polling.
  const applied = useRef(onApplied);
  applied.current = onApplied;

  const fetchLog = useCallback(async () => {
    const res = await fetch(url);
    if (!res.ok) return null;
    const body = await res.json() as { messages?: Message[]; pending?: boolean };
    return { messages: body.messages ?? [], pending: !!body.pending };
  }, [url]);

  useEffect(() => {
    let cancelled = false;
    void fetchLog().then((log) => {
      if (cancelled || !log) return;
      setMessages(log.messages);
      setPending(log.pending);
    });
    return () => { cancelled = true; };
  }, [fetchLog]);

  useEffect(() => {
    onPendingChange(pending);
    if (!pending) return;
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; attempt < 150 && !cancelled; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const log = await fetchLog().catch(() => null);
        if (cancelled) return;
        if (log && !log.pending) {
          await applied.current();
          setMessages(log.messages);
          setPending(false);
          return;
        }
      }
      if (!cancelled) {
        setError('No reply yet. Reopen the panel to check again.');
        setPending(false);
      }
    })();
    return () => { cancelled = true; };
  }, [pending, fetchLog, onPendingChange]);

  const send = async () => {
    const message = draft.trim();
    if (!message || pending || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      if (!res.ok) {
        const failure = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(failure.error ?? 'Could not send that');
      }
      setMessages((earlier) => [...earlier, { id: 'sending', role: 'user', content: message }]);
      setDraft('');
      setPending(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send that');
    } finally {
      setSending(false);
    }
  };

  if (!open && messages.length === 0) return null;

  return (
    <div className={styles.chat}>
      {messages.map((message) => (
        <p key={message.id} className={message.role === 'user' ? styles.chatMine : styles.chatReply}>
          {message.content}
        </p>
      ))}
      {pending && <p className={styles.muted}>Working on it…</p>}
      {error && <p className={styles.error}>{error}</p>}
      {open && (
        <form className={styles.chatForm} onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <textarea
            aria-label="Message about this batch"
            placeholder="Say what to change, e.g. “accept all, skip the occupations”"
            rows={2}
            maxLength={2000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <button type="submit" className={styles.smallButton} disabled={pending || sending || !draft.trim()}>Reply</button>
        </form>
      )}
    </div>
  );
};

export default IntakeChat;
