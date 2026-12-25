/**
 * Admin setup for "Submit to plato" (#695, experimental). Off until the signing
 * secret, workspace ID, a lesson channel and a retention period are all set;
 * turning it on is the privacy decision.
 */
import { useEffect, useState } from 'react';
import { authenticatedFetch } from '../../../client/js/auth.js';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

async function api(path, method = 'GET', body) {
  const res = await authenticatedFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const slack = (path, method, body) => api(`/v1/plugins/slack/admin/${path}`, method, body);
const SELECT = 'h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm';

export default function SubmitToPlatoSettings({ settings, onSave }) {
  const [state, setState] = useState(null);
  const [form, setForm] = useState({ enabled: false, teamId: '', rows: [], retentionHours: '' });
  const [secret, setSecret] = useState('');
  const [lessons, setLessons] = useState([]);
  const [channels, setChannels] = useState([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  function show(data) {
    const c = data.config || {};
    setState(data);
    setForm({ enabled: !!c.enabled, teamId: c.teamId || '', rows: Object.entries(c.lessonChannels || {}), retentionHours: c.retentionHours ?? '' });
  }

  useEffect(() => {
    let cancelled = false;
    slack('proof').then((d) => { if (!cancelled) show(d); }).catch((e) => { if (!cancelled) setStatus(e.message); });
    api('/v1/admin/lessons').then((d) => { if (!cancelled) setLessons(d); }).catch(() => {});
    slack('channels').then((d) => { if (!cancelled) setChannels(d); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setRow = (i, lessonId, channelId) => set({ rows: form.rows.map((r, j) => (j === i ? [lessonId, channelId] : r)) });

  async function run(work) {
    setBusy(true);
    setStatus('');
    try { await work(); } catch (e) { setStatus(e.message); } finally { setBusy(false); }
  }

  const save = () => run(async () => {
    if (secret.trim()) {
      await onSave({ ...settings, signingSecret: secret.trim() });
      setSecret('');
    }
    show(await slack('proof', 'PUT', {
      enabled: form.enabled,
      teamId: form.teamId.trim(),
      lessonChannels: Object.fromEntries(form.rows.filter(([l, c]) => l && c)),
      retentionHours: form.retentionHours === '' ? null : Number(form.retentionHours),
    }));
    setStatus(form.enabled ? 'Saved. Learners can submit their posts.' : 'Saved. Submit to plato is off.');
  });

  return (
    <fieldset className="space-y-3 rounded-md border border-border p-3">
      <legend className="px-1 text-sm font-medium">Submit to plato (experimental)</legend>
      <p className="text-sm text-muted-foreground">
        A Slack message shortcut that lets learners send their own post to a lesson. Set the app up as described in the Slack plugin’s docs
        (request URL below, the <code>commands</code> scope, then reinstall).
      </p>
      {state && <p className="break-all font-mono text-xs">{state.requestUrl}</p>}
      <div className="space-y-1">
        <Label htmlFor="slack-signing-secret">Signing secret{state?.hasSigningSecret ? ' (saved; enter a new one to replace it)' : ''}</Label>
        <Input id="slack-signing-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} className="font-mono" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="slack-team-id">Workspace ID</Label>
        <div className="flex flex-wrap gap-2">
          <Input id="slack-team-id" value={form.teamId} onChange={(e) => set({ teamId: e.target.value })} placeholder="T…" className="min-w-0 flex-1 font-mono" />
          <Button type="button" variant="outline" disabled={busy} onClick={() => run(async () => set({ teamId: (await slack('proof/workspace')).teamId || '' }))}>Fill from Slack</Button>
        </div>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium" id="slack-proof-lessons">Lesson channels</p>
        {form.rows.map(([lessonId, channelId], i) => (
          <div key={i} className="flex flex-wrap gap-2" role="group" aria-label={`Lesson channel ${i + 1}`}>
            <select aria-label="Lesson" className={SELECT} value={lessonId} onChange={(e) => setRow(i, e.target.value, channelId)}>
              <option value="">Choose a lesson</option>
              {lessons.map((l) => <option key={l.lessonId} value={l.lessonId}>{l.name}</option>)}
            </select>
            <select aria-label="Channel" className={SELECT} value={channelId} onChange={(e) => setRow(i, lessonId, e.target.value)}>
              <option value="">Choose a channel</option>
              {channels.map((ch) => <option key={ch.id} value={ch.id}>#{ch.name}</option>)}
            </select>
            <Button type="button" variant="outline" onClick={() => set({ rows: form.rows.filter((_, j) => j !== i) })}>Remove</Button>
          </div>
        ))}
        <Button type="button" variant="outline" onClick={() => set({ rows: [...form.rows, ['', '']] })}>Add a lesson channel</Button>
        <p className="text-xs text-muted-foreground">A post in the channel then stands in for that lesson’s screenshot.</p>
      </div>
      <div className="space-y-1">
        <Label htmlFor="slack-retention">Keep posts that haven’t been sent for (hours, 1 to 168; 72 suggested)</Label>
        <Input id="slack-retention" type="number" min="1" max="168" value={form.retentionHours} onChange={(e) => set({ retentionHours: e.target.value })} className="w-32" />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>On. plato stores a submitted post’s text until it’s sent or expires, and sends it to the AI model when the learner sends it.</span>
      </label>
      <Button type="button" onClick={save} disabled={busy || !state}>{busy ? 'Saving…' : 'Save Submit to plato'}</Button>
      <p className="text-sm" role="status" aria-live="polite">{status}</p>
    </fieldset>
  );
}
