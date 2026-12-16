import { useEffect, useState } from 'react';

export type PublicTreeResult<T> =
  | { status: 'loading'; data: T | null }
  | { status: 'ready'; data: T }
  /** Not public, not there, or the public tree is off: the server does not say which. */
  | { status: 'missing'; data: null }
  | { status: 'error'; data: null; message: string };

/* The frame's own data, kept while moving between the two public pages so the
   header and surname list do not blink. Always asked for again as well. */
const FRAME_PATHS = ['', '/surnames'];
const frame = new Map<string, unknown>();

/**
 * Reads one public tree endpoint. While a new path loads, the last answer is
 * kept, so turning a page does not blank the table.
 */
export function usePublicTree<T>(path: string): PublicTreeResult<T> {
  const [result, setResult] = useState<PublicTreeResult<T>>(() => ({
    status: 'loading',
    data: (frame.get(path) as T | undefined) ?? null,
  }));

  useEffect(() => {
    const controller = new AbortController();
    setResult((last) => ({ status: 'loading', data: last.data }));

    fetch(`/api/v1/public${path}`, { credentials: 'include', signal: controller.signal })
      .then(async (res) => {
        if (res.status === 404) {
          frame.delete(path);
          setResult({ status: 'missing', data: null });
          return;
        }
        const body = await res.json() as T & { error?: string };
        if (!res.ok) throw new Error(body.error ?? 'Something went wrong. Please try again.');
        if (FRAME_PATHS.includes(path)) frame.set(path, body);
        setResult({ status: 'ready', data: body });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setResult({
          status: 'error',
          data: null,
          message: error instanceof Error ? error.message : 'Something went wrong. Please try again.',
        });
      });

    return () => controller.abort();
  }, [path]);

  return result;
}
