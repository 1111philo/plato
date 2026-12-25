import { BrandText } from '../components/Brand.jsx';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useApp } from '../contexts/AppContext.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useTitleNotification } from '../hooks/useTitleNotification.js';
import { LESSON_PHASES, MSG_TYPES } from '../lib/constants.js';
import { launchConfetti } from '../lib/confetti.js';
import {
  getLessonKB, deleteLessonProgress,
  getUserLessonMarkdown, deleteUserLesson,
} from '../../js/storage.js';
import { invalidateLessonsCache, loadLessons } from '../../js/lessonOwner.js';
import * as engine from '../lib/lessonEngine.js';

import ChatArea from '../components/chat/ChatArea.jsx';
import ThinkingSpinner from '../components/chat/ThinkingSpinner.jsx';
import UserMessage from '../components/chat/UserMessage.jsx';
import { PluginSlot } from '../lib/plugins/Slot.jsx';
import PluginErrorBoundary from '../components/PluginErrorBoundary.jsx';
import AssistantMessage from '../components/chat/AssistantMessage.jsx';
import ProgressBar from '../components/chat/ProgressBar.jsx';
import ComposeBar from '../components/chat/ComposeBar.jsx';
import LessonPanel from '../components/chat/LessonPanel.jsx';
import LessonOverview from '../components/chat/LessonOverview.jsx';
import TraceContent from '../components/chat/TraceContent.jsx';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import useTraceSwitch from '../hooks/useTraceSwitch.js';
import TraceRecordingDot from '../components/chat/TraceRecordingDot.jsx';
import { overviewLabel } from '../lib/lessonWork.js';
import { nextLessonAfter } from '../lib/lessonOrder.js';
import LessonLoadingView from '../components/chat/LessonLoadingView.jsx';
import ConfirmModal from '../components/modals/ConfirmModal.jsx';
import { Button } from '@/components/ui/button';

// Submitted posts sent, or being sent, since the page loaded. Kept outside the
// component: leaving the lesson or reloading its data mustn't forget them.
const sentEvidence = new Set();

/** A post submitted from outside the lesson, as the learner sent it. */
function SubmittedPost({ evidence }) {
  return (
    <figure data-chat-message="user" tabIndex={-1} className="ml-auto mt-1 max-w-[85%] rounded-2xl rounded-br-sm border border-border bg-muted px-3 py-2 text-sm">
      <figcaption className="text-xs text-muted-foreground"><span className="sr-only">You sent: </span>Your {evidence.source}</figcaption>
      <blockquote className="whitespace-pre-wrap break-words">{evidence.text}</blockquote>
    </figure>
  );
}

export default function LessonChat() {
  const { lessonGroupId } = useParams();
  const navigate = useNavigate();
  const { state, dispatch } = useApp();
  const { lessons } = state;
  const lesson = lessons.find(c => c.lessonId === lessonGroupId);
  const { impersonatedUser } = useAuth();
  const impersonating = !!impersonatedUser;

  // The resume/start effect below must run once per lesson — NOT every time
  // the lessons array is rebuilt. Returning to the browser tab re-runs
  // `loadAll()` + `loadLessons()`, which produces a fresh `lesson` object
  // with the same contents but a new identity. Keying the effect on that
  // identity made it re-run on every tab refocus, re-fetching messages from
  // the (just-cleared) cache and resetting the conversation to its last
  // persisted state mid-lesson (issue #191). The effect reads `lesson` via
  // this ref and keys only on stable values (id + presence).
  const lessonRef = useRef(lesson);
  useEffect(() => { lessonRef.current = lesson; }, [lesson]);
  const lessonLoaded = !!lesson;

  const [phase, setPhase] = useState(null);
  const [messages, setMessages] = useState([]);
  const [lessonKB, setLessonKB] = useState(null);
  const [loading, setLoading] = useState('');
  const [loadingStep, setLoadingStep] = useState('initializing');
  const [loadingEnrichments, setLoadingEnrichments] = useState([]);
  const [error, setError] = useState('');
  // After a busy / rate-limited reply: Send waits out the server's retryAfter,
  // with a visible countdown; the start and end are announced (#451 scale review).
  const [cooldown, setCooldown] = useState({ until: 0, left: 0, note: '' });

  const [streamingText, setStreamingText] = useState(null);
  const pendingAfterStreamRef = useRef(null);
  const [srAnnouncement, setSrAnnouncement] = useState('');
  const srClearTimeoutRef = useRef(null);
  const srRafRef = useRef(null);
  const chatAreaRef = useRef(null);
  const notifyTitle = useTitleNotification(
    lesson ? `${lesson.name} — plato` : 'Lesson — plato'
  );

  const [confirmModal, setConfirmModal] = useState(null);
  // The lesson panel (LessonPanel.jsx): Overview (#438) and Trace (#595)
  // tabs, opened from the Overview button. `?view=overview` opens it on
  // Overview (from the lessons page; `?view=work` is the old name). Wide
  // screens dock it beside the chat; narrow ones open a dialog. No Trace
  // while viewing as a learner.
  const [panel, setPanel] = useState(() => ({
    open: ['overview', 'work'].includes(new URLSearchParams(window.location.search).get('view')), tab: 'overview', focusAt: null,
  }));
  const [panelFrame, setPanelFrame] = useState({ top: 0, bottom: 0 });
  const overviewButtonRef = useRef(null);
  const openerRef = useRef(null);
  const wide = useMediaQuery('(min-width: 1024px)');
  const traceSwitch = useTraceSwitch(lessonGroupId);
  const recording = !impersonating && traceSwitch.on;
  const docked = panel.open && wide;
  const openPanel = (tab, focusAt = null) => {
    openerRef.current = document.activeElement;
    setPanel({ open: true, tab, focusAt });
  };
  const togglePanel = () => (panel.open ? closePanel() : openPanel('overview'));
  // Focus goes back to whatever opened it, or the Overview button.
  const closePanel = () => {
    setPanel((p) => ({ ...p, open: false, focusAt: null }));
    const back = openerRef.current?.isConnected ? openerRef.current : overviewButtonRef.current;
    requestAnimationFrame(() => back?.focus());
  };
  // The docked panel fills the space the page's <main> has (below the app
  // header, above the footer).
  useEffect(() => {
    if (!docked) return undefined;
    const measure = () => {
      const rect = document.getElementById('main-content')?.getBoundingClientRect();
      if (!rect) return;
      // Clamped to the window: the page itself can scroll (an admin's extra bar
      // makes it taller than the window), taking <main>'s top above the screen.
      const next = { top: Math.max(0, Math.round(rect.top)), bottom: Math.max(0, Math.round(window.innerHeight - rect.bottom)) };
      setPanelFrame((prev) => (prev.top === next.top && prev.bottom === next.bottom ? prev : next));
    };
    // Re-measure whenever <main> moves or resizes: bars above it (the admin
    // bar, View as User) can appear after the panel opens, and the page can scroll.
    const main = document.getElementById('main-content');
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (main) observer?.observe(main);
    if (main?.parentElement) observer?.observe(main.parentElement);
    measure();
    window.addEventListener('resize', measure);
    // Capture: any scroll container, including the page itself.
    window.addEventListener('scroll', measure, true);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [docked]);
  const [headerPinned, setHeaderPinned] = useState(false);
  const headerRef = useRef(null);
  const [composePinned, setComposePinned] = useState(true);
  const composeAnchorRef = useRef(null);
  const [composeText, setComposeText] = useState('');
  const [composeImages, setComposeImages] = useState([]);

  // Pin header when its top edge reaches the viewport top
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const check = () => {
      const rect = el.getBoundingClientRect();
      setHeaderPinned(rect.top < 0);
    };
    const checkCompose = () => {
      const anchor = composeAnchorRef.current;
      if (anchor) {
        const rect = anchor.getBoundingClientRect();
        // Unpin only when the bottom of the inline compose is fully visible
        setComposePinned(rect.bottom > window.innerHeight);
      }
    };
    const checkAll = () => { check(); checkCompose(); };
    window.addEventListener('scroll', checkAll, true);
    checkAll();
    return () => window.removeEventListener('scroll', checkAll, true);
  }, []);

  useEffect(() => {
    if (streamingText === null && pendingAfterStreamRef.current) {
      const { msgs, p, confetti } = pendingAfterStreamRef.current;
      pendingAfterStreamRef.current = null;
      if (msgs) {
        setMessages(prev => [...prev, ...msgs]);
        const hasAssistant = msgs.some(m => m.role === 'assistant');
        if (hasAssistant) {
          if (srClearTimeoutRef.current) clearTimeout(srClearTimeoutRef.current);
          if (srRafRef.current) cancelAnimationFrame(srRafRef.current);
          setSrAnnouncement('');
          notifyTitle();
          // If focus is inside the chat log, move it to the new message so
          // VoiceOver announces it via the inline "Coach says:" prefix.
          // Otherwise fire the live region — both paths must not run together
          // or VoiceOver reads "Coach says: … New message from coach" as one
          // utterance, which sounds like the coach said those words.
          srRafRef.current = requestAnimationFrame(() => {
            srRafRef.current = null;
            const log = chatAreaRef.current;
            const focusInLog = log && (log.contains(document.activeElement) || document.activeElement === log);
            if (focusInLog) {
              const assistantMsgs = log.querySelectorAll('[data-chat-message="assistant"]');
              const last = assistantMsgs[assistantMsgs.length - 1];
              if (last) last.focus();
            } else {
              setSrAnnouncement('New message from coach');
              srClearTimeoutRef.current = setTimeout(() => setSrAnnouncement(''), 3000);
            }
          });
        }
      }
      if (p) setPhase(p);
      if (confetti) {
        launchConfetti();
        // Signal lesson list to refresh completion state
        window.dispatchEvent(new CustomEvent('plato:lesson-completed', {
          detail: { lessonId: lessonGroupId }
        }));
      }
      setLoading('');
    }
  }, [streamingText]);

  useEffect(() => {
    if (!cooldown.until) return undefined;
    const id = setInterval(() => {
      const left = Math.max(0, Math.ceil((cooldown.until - Date.now()) / 1000));
      setCooldown((c) => (left > 0 ? { ...c, left } : { until: 0, left: 0, note: 'You can send again.' }));
    }, 1000);
    return () => clearInterval(id);
  }, [cooldown.until]);

  useEffect(() => () => {
    if (srClearTimeoutRef.current) clearTimeout(srClearTimeoutRef.current);
    if (srRafRef.current) cancelAnimationFrame(srRafRef.current);
  }, []);

  useEffect(() => {
    const lesson = lessonRef.current;
    if (!lesson) return;
    let cancelled = false;

    (async () => {
      const existing = await engine.resumeLesson(lessonGroupId);
      if (cancelled) return;

      if (existing.messages.length > 0) {
        setMessages(existing.messages);
        setLessonKB(existing.lessonKB);
        setPhase(existing.phase);
      } else if (impersonating) {
        // Admin "View as User": the target hasn't started this lesson yet.
        // Don't auto-start (engine guard would throw, and we'd be writing
        // with the admin's JWT anyway). Show an informational state instead.
        setError('This learner has not started this lesson yet — there is nothing to view.');
        setPhase(LESSON_PHASES.LEARNING);
      } else {
        setLoading('starting');
        setLoadingStep('initializing');
        setLoadingEnrichments([]);
        setStreamingText('');
        try {
          const result = await engine.startLesson(
            lessonGroupId,
            lesson,
            (partial) => { if (!cancelled) setStreamingText(partial); },
            (step, data) => {
              if (!cancelled) {
                setLoadingStep(step);
                if (data?.enrichments) setLoadingEnrichments(data.enrichments);
              }
            }
          );
          if (cancelled) return;
          setLessonKB(result.lessonKB);
          pendingAfterStreamRef.current = { msgs: result.messages, p: result.phase };
          setStreamingText(null);
        } catch (e) {
          if (!cancelled) { setError(e.message || 'Failed to start lesson.'); setLoading(''); setStreamingText(null); }
        }
      }
    })();

    return () => { cancelled = true; };
  }, [lessonGroupId, lessonLoaded, impersonating]);

  const handleSend = useCallback(async ({ text, imageDataUrls, links, evidence }) => {
    const sentKey = evidence && `${lessonGroupId}|${evidence.ref}`;
    if (sentKey && sentEvidence.has(sentKey)) {
      setError('You’ve already sent that post. If it isn’t saved in the chat, reload the page to send it again.');
      return false;
    }
    const hasImages = Array.isArray(imageDataUrls) && imageDataUrls.length > 0;
    const hasLinks = Array.isArray(links) && links.length > 0;
    if (!text && !hasImages && !hasLinks && !evidence) return false;
    if (sentKey) sentEvidence.add(sentKey);
    setError('');
    setLoading('qa');
    setStreamingText('');

    const optimisticMeta = (hasImages || hasLinks || evidence)
      ? {
          ...(evidence ? { evidence } : {}),
          ...(hasImages ? { imageDataUrls } : {}),
          ...(hasLinks ? { links: links.map(({ url, title }) => ({ url, title })) } : {}),
        }
      : null;
    let saveFailed = false;
    setMessages(prev => [...prev, {
      role: 'user', content: text || '', msgType: MSG_TYPES.USER,
      phase: LESSON_PHASES.LEARNING,
      metadata: optimisticMeta,
      timestamp: Date.now(),
    }]);

    try {
      const result = await engine.sendMessage(
        lessonGroupId, lesson, text, imageDataUrls, links,
        (partial) => setStreamingText(partial),
        evidence
      );
      // Links pasted into the message are opened by the engine: show a chip
      // for each page it opened on the message just sent.
      const sentLinks = result.messages.find(m => m.role === 'user')?.metadata?.links;
      if (Array.isArray(sentLinks) && sentLinks.length) {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          return last?.role === 'user' ? [...prev.slice(0, -1), { ...last, metadata: { ...(last.metadata || {}), links: sentLinks } }] : prev;
        });
      }
      const assistantMsg = result.messages.find(m => m.role === 'assistant');
      pendingAfterStreamRef.current = { msgs: assistantMsg ? [assistantMsg] : [], p: result.phase, confetti: result.achieved };
      saveFailed = !!result.saveFailed;
      if (result.saveFailed === 'too_long') setError('This conversation is too long to save any more of it. Your progress is still saved; copy anything you need from new replies.');
      else if (result.saveFailed) setError('This reply couldn’t be saved, so it may be missing after you reload. Copy anything you need from it.');
      setStreamingText(null);
    } catch (e) {
      setError(e.message || 'Failed to send.');
      setStreamingText(null);
      setLoading('');
      if (e.type === 'rate_limit' || e.type === 'overloaded') {
        const ms = Math.min(60_000, e.retryAfterMs || 10_000);
        const left = Math.ceil(ms / 1000);
        setCooldown({ until: Date.now() + ms, left, note: `plato is busy. You can send again in ${left} seconds.` });
      }
      sentEvidence.delete(sentKey);
      // Nothing was saved (the user message is written with the reply), so
      // take the optimistic copy back out and return the message to the
      // composer to try again, ahead of anything typed meanwhile.
      setMessages((prev) => prev.slice(0, -1));
      setComposeText((cur) => [text || '', cur].filter((t) => t.trim()).join('\n\n'));
      if (Array.isArray(imageDataUrls) && imageDataUrls.length) {
        setComposeImages((cur) => [...imageDataUrls.map((dataUrl, i) => ({ dataUrl, name: `image-${i + 1}.png` })), ...cur].slice(0, 4));
      }
      return false;
    }
    // Outside the try: the turn is saved, so a failed refresh must not hand
    // the message back (that would invite sending it twice).
    try {
      setLessonKB(await getLessonKB(lessonGroupId));
    } catch { /* the next turn refreshes it */ }
    // Evidence that didn't save stays waiting with its plugin.
    return !(evidence && saveFailed);
  }, [lessonGroupId, lesson, setComposeText, setComposeImages]);

  const isCustomLesson = lessonGroupId?.startsWith('custom-');

  // The next lesson in the admin-defined order: the rest of this unit, then
  // the next unit of the same course (#408).
  const nextLesson = lesson ? nextLessonAfter(lessons, lessonGroupId) : null;

  const handleExport = useCallback(async () => {
    const markdown = await getUserLessonMarkdown(lessonGroupId);
    if (!markdown) return;
    const blob = new Blob([markdown], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${lesson?.name || 'lesson'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }, [lessonGroupId, lesson]);

  const handleReset = () => {
    setConfirmModal({
      title: 'Reset Lesson?',
      message: "This will delete all progress. You'll start from scratch.",
      confirmLabel: 'Reset Lesson',
      onConfirm: async () => { await deleteLessonProgress(lessonGroupId); navigate('/lessons'); },
    });
  };

  const handleDelete = () => {
    setConfirmModal({
      title: 'Delete Lesson?',
      message: 'This will permanently delete this lesson and all its progress.',
      confirmLabel: 'Delete Lesson',
      onConfirm: async () => {
        await deleteLessonProgress(lessonGroupId);
        await deleteUserLesson(lessonGroupId);
        invalidateLessonsCache();
        dispatch({ type: 'REFRESH_LESSONS', lessons: await loadLessons() });
        navigate('/lessons');
      },
    });
  };

  if (!state.loaded) return <div className="flex items-center justify-center py-12 text-muted-foreground" role="status" aria-live="polite">Loading...</div>;
  if (!lesson) return <p className="p-4 text-muted-foreground">Lesson not found.</p>;
  // The header button opening the lesson panel: "Overview (N of M Objectives)".
  const metLabel = overviewLabel(lessonKB, lesson.learningObjectives);
  const busy = !!loading;
  const sendBlocked = busy || cooldown.left > 0;
  const composePlaceholder = phase === LESSON_PHASES.COMPLETED
    ? 'Share feedback about this lesson...'
    : 'Chat with your coach...';

  const renderMessage = (msg, idx) => {
    switch (msg.msgType) {
      case MSG_TYPES.GUIDE:
        return (
          <div key={idx}>
            <AssistantMessage content={msg.content} />
          </div>
        );
      case MSG_TYPES.USER:
        return (
          <div key={idx}>
            {msg.content && msg.content !== '[post]' && <UserMessage content={msg.content} />}
            {msg.metadata?.evidence && <SubmittedPost evidence={msg.metadata.evidence} />}
            {(() => {
              const urls = Array.isArray(msg.metadata?.imageDataUrls)
                ? msg.metadata.imageDataUrls
                : msg.metadata?.imageDataUrl ? [msg.metadata.imageDataUrl] : [];
              if (urls.length === 0) return null;
              return (
                <div className="flex justify-end mt-1">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary p-1.5 flex flex-wrap gap-1">
                    {urls.map((url, i) => (
                      <img key={i} src={url} alt={`Your uploaded work ${i + 1}`} className="max-w-full rounded-lg" />
                    ))}
                  </div>
                </div>
              );
            })()}
            {Array.isArray(msg.metadata?.links) && msg.metadata.links.length > 0 && (
              <div className="flex justify-end mt-1">
                <div className="flex max-w-[85%] flex-col items-end gap-1">
                  {msg.metadata.links.map((link, i) => {
                    let host = link.url;
                    try { host = new URL(link.url).hostname.replace(/^www\./, ''); } catch { /* keep raw */ }
                    return (
                      <a
                        key={i}
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Attached link: ${link.title || host} (${host}) — opens in a new tab`}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-2xl rounded-br-sm bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:underline"
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
                          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                        </svg>
                        <span className="truncate" aria-hidden="true">{link.title || host}</span>
                        <span className="shrink-0 opacity-80" aria-hidden="true">{host}</span>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      default:
        return <AssistantMessage key={idx} content={msg.content} />;
    }
  };

  return (
    <div className={`flex flex-col min-h-[calc(100vh-theme(spacing.20))] ${docked ? 'pr-[26rem]' : ''}`}>
      {/* Fixed header clone — appears when inline header scrolls out of view.
          aria-hidden (a screen reader would hear the header twice), so its
          controls are out of the Tab order too (axe aria-hidden-focus); the
          inline header's controls are the keyboard path, #584 e2e. */}
      {headerPinned && (
        <div id="lesson-header-pinned" aria-hidden="true" className={`fixed top-0 left-0 z-50 border-b border-border bg-background px-4 py-2 shadow-md ${docked ? 'right-[26rem]' : 'right-0'}`}>
          <div className="mx-auto max-w-5xl flex items-center gap-2">
            <Button variant="ghost" size="icon-sm" tabIndex={-1} aria-label="Back to lessons" onClick={() => navigate('/lessons')}>
              &larr;
            </Button>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-3">
                <h1 className="text-sm font-semibold truncate mr-auto"><BrandText>{lesson.name}</BrandText></h1>
                {recording && (
                  <button tabIndex={-1} className="shrink-0 cursor-pointer text-xs" onClick={() => openPanel('trace')} title="Trace is recording">
                    <TraceRecordingDot withText="wide" />
                  </button>
                )}
                <button
                  tabIndex={-1}
                  className="text-xs text-primary hover:underline shrink-0 cursor-pointer"
                  onClick={togglePanel}
                >
                  {metLabel}
                </button>
              </div>
              <ProgressBar lessonKB={lessonKB} />
            </div>
            {isCustomLesson && (
              <Button variant="ghost" size="icon-sm" tabIndex={-1} onClick={handleExport} title="Export lesson markdown">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              </Button>
            )}
            {phase && (
              <Button variant="ghost" size="icon-sm" tabIndex={-1} onClick={handleReset} title="Reset lesson">
                &#8635;
              </Button>
            )}
            {isCustomLesson && (
              <Button variant="ghost" size="icon-sm" tabIndex={-1} onClick={handleDelete} title="Delete lesson">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Inline header — observed for scroll position */}
      <div ref={headerRef} id="lesson-header" className="border-b border-border bg-background px-4 py-2">
        <div className="mx-auto max-w-5xl flex items-center gap-2">
          <Button variant="ghost" size="icon-sm" aria-label="Back to lessons" onClick={() => navigate('/lessons')}>
            &larr;
          </Button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-3">
              <h1 className="text-sm font-semibold truncate mr-auto"><BrandText>{lesson.name}</BrandText></h1>
              {recording && (
                <button className="shrink-0 cursor-pointer rounded-sm text-xs focus-visible:outline-2 focus-visible:outline-ring" onClick={() => openPanel('trace')}
                  aria-label="Trace is recording this lesson: open the Trace">
                  <TraceRecordingDot withText="wide" />
                </button>
              )}
              <button
                ref={overviewButtonRef}
                className="text-xs text-primary hover:underline shrink-0 cursor-pointer"
                onClick={togglePanel}
                aria-label={`${metLabel}: lesson panel`}
                aria-expanded={panel.open}
                aria-controls="lesson-panel"
              >
                {metLabel}
              </button>
            </div>
            <ProgressBar lessonKB={lessonKB} />
          </div>
          {isCustomLesson && (
            <Button variant="ghost" size="icon-sm" onClick={handleExport} aria-label="Export lesson" title="Export lesson markdown">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            </Button>
          )}
          {phase && (
            <Button variant="ghost" size="icon-sm" onClick={handleReset} aria-label="Reset lesson" title="Reset lesson">
              &#8635;
            </Button>
          )}
          {isCustomLesson && (
            <Button variant="ghost" size="icon-sm" onClick={handleDelete} aria-label="Delete lesson" title="Delete lesson">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1">
      {loading === 'starting' && !streamingText ? (
        <LessonLoadingView step={loadingStep} enrichments={loadingEnrichments} />
      ) : (
        <ChatArea ref={chatAreaRef} announcement={srAnnouncement}>
          {messages.map(renderMessage)}
          {streamingText != null && streamingText.length > 0 && (
            <AssistantMessage content={streamingText} streaming />
          )}
          {loading === 'qa' && !streamingText && <ThinkingSpinner />}
          {error && <div className="px-3 py-2 text-sm text-red-800 dark:text-destructive" role="alert">{error}</div>}
          {phase === LESSON_PHASES.COMPLETED && (
            <div className="flex flex-col items-center gap-3 mt-8 mb-4 px-4">
              {nextLesson ? (
                <Button
                  size="lg"
                  onClick={() => navigate(`/lessons/${nextLesson.lessonId}`)}
                  className="min-w-[200px]"
                  aria-label={`Continue to next lesson: ${nextLesson.name}`}
                >
                  Continue to Next Lesson
                </Button>
              ) : (
                <Button
                  size="lg"
                  onClick={() => navigate('/lessons')}
                  className="min-w-[200px]"
                  aria-label="Back to lesson list"
                >
                  Back to Lesson List
                </Button>
              )}
            </div>
          )}
        </ChatArea>
      )}
      </div>

      {/* Send cooldown after a busy reply: the start and end are announced once;
          the countdown itself is visible only (a per-second announcement is noise). */}
      <p className="sr-only" role="status" aria-live="polite">{cooldown.note}</p>
      {cooldown.left > 0 && (
        <p className="mx-auto max-w-5xl px-4 pb-1 text-xs text-muted-foreground" aria-hidden="true" data-testid="send-cooldown">
          You can send again in {cooldown.left} second{cooldown.left === 1 ? '' : 's'}.
        </p>
      )}
      {/* Proof a plugin has waiting for this lesson. Once, above the composer:
          the composer itself is rendered twice (inline and pinned). */}
      {phase && phase !== LESSON_PHASES.COMPLETED && !impersonating && (
        <PluginErrorBoundary>
          <PluginSlot name="lessonEvidence" context={{ lessonId: lessonGroupId, disabled: sendBlocked, onSend: (evidence) => handleSend({ text: '', evidence }) }} />
        </PluginErrorBoundary>
      )}
      {/* Inline compose — always in document flow for layout; invisible when pinned */}
      {phase && (
        <div ref={composeAnchorRef} inert={composePinned || undefined} className={composePinned ? 'invisible' : ''}>
          <ComposeBar
            placeholder={impersonating ? 'Read-only — viewing as another user' : composePlaceholder}
            onSend={handleSend}
            disabled={impersonating}
            sendDisabled={sendBlocked}
            sendDisabledHint={!busy && cooldown.left > 0 ? 'Send when plato is ready again' : undefined}
            allowImages
            text={composeText}
            onTextChange={setComposeText}
            images={composeImages}
            onImagesChange={setComposeImages}
          />
        </div>
      )}

      {/* Fixed compose overlay — interactive when pinned */}
      {phase && composePinned && (
        <div className={`fixed bottom-9 left-0 z-50 ${docked ? 'right-[26rem]' : 'right-0'}`}>
          <ComposeBar
            placeholder={impersonating ? 'Read-only — viewing as another user' : composePlaceholder}
            onSend={handleSend}
            disabled={impersonating}
            sendDisabled={sendBlocked}
            sendDisabledHint={!busy && cooldown.left > 0 ? 'Send when plato is ready again' : undefined}
            allowImages
            elevated
            text={composeText}
            onTextChange={setComposeText}
            images={composeImages}
            onImagesChange={setComposeImages}
          />
        </div>
      )}

      <LessonPanel open={panel.open} tab={panel.tab} onTabChange={(tab) => setPanel((p) => ({ ...p, tab }))} onClose={closePanel}
        docked={docked} frame={panelFrame} title={lesson.name} recording={recording}
        overview={(active) => (
          <LessonOverview active={active} lesson={lesson} lessonKB={lessonKB} messages={messages} />
        )}
        trace={impersonating ? undefined : (active) => (
          <TraceContent scope={lessonGroupId} active={active} recording={recording} what="this lesson"
            onStart={() => traceSwitch.set(true)} onStop={() => traceSwitch.set(false)} error={traceSwitch.error}
            focusAt={panel.focusAt} stamp={lessonKB?.trace} title={lesson.name} />
        )} />


      {confirmModal && (
        <ConfirmModal
          open={!!confirmModal}
          onOpenChange={(open) => { if (!open) setConfirmModal(null); }}
          title={confirmModal.title}
          message={confirmModal.message}
          confirmLabel={confirmModal.confirmLabel}
          onConfirm={() => { setConfirmModal(null); confirmModal.onConfirm(); }}
        />
      )}
    </div>
  );
}
