/**
 * The lesson page's "Submit to plato" card (#695): posts this learner submitted
 * from Slack that wait for this lesson. Nothing shows when there are none, or
 * when the admin hasn't turned it on.
 */
import { useCallback, useEffect, useState } from 'react';
import { authenticatedFetch } from '../../../client/js/auth.js';
import { Button } from '@/components/ui/button';

const BASE = '/v1/plugins/slack/proof';

export default function LessonEvidence({ lessonId, disabled, onSend }) {
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await authenticatedFetch(`${BASE}?lessonId=${encodeURIComponent(lessonId)}`);
      if (res.ok) setItems((await res.json()).items || []);
    } catch { /* offline: the next look tries again */ }
  }, [lessonId]);

  // On opening the lesson, and on coming back from Slack.
  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);

  async function remove(id) {
    setItems((cur) => cur.filter((i) => i.id !== id));
    try { await authenticatedFetch(`${BASE}/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch { /* it expires */ }
  }

  async function send(item) {
    setBusy(true);
    try {
      if (await onSend(item.evidence)) await remove(item.id);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4">
      <p className="sr-only" role="status">{items.length ? 'A Slack post is ready to send to your coach.' : ''}</p>
      {items.map((item) => (
        <section key={item.id} aria-label="Your Slack post, not sent yet" className="mb-2 rounded-lg border border-border bg-card p-3 text-sm">
          <h2 className="font-medium">Your Slack post, not sent yet</h2>
          <p className="text-xs text-muted-foreground">Posted {new Date(item.evidence.postedAt).toLocaleString()}. Removed {new Date(item.expiresAt).toLocaleString()} if you don’t send it.</p>
          <blockquote className="my-2 max-h-32 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-border pl-2" tabIndex={0}>{item.evidence.text}</blockquote>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={disabled || busy} onClick={() => send(item)}>Send to coach</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => remove(item.id)}>Remove</Button>
          </div>
        </section>
      ))}
    </div>
  );
}
