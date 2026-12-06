import { BrandText } from '../Brand.jsx';
import { useState, useRef, useId, useEffect } from 'react';
import { useAutoResize } from '../../hooks/useAutoResize.js';
import { compressImageDataUrl } from '../../lib/imageCompression.js';
import { useApp } from '../../contexts/AppContext.jsx';
import { sendKeyOf, isSendKeystroke, sendHint } from '../../lib/chatPrefs.js';
import { Button } from '@/components/ui/button';

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // Bedrock 5 MB limit

function readImageAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ dataUrl: reader.result, name: file.name || 'image.png' });
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

/**
 * `disabled` turns the whole composer off (read-only views). `sendDisabled`
 * only blocks sending, so the learner can write the next message while the
 * coach is still replying (#247). How a message is sent comes from the
 * learner's `sendKey` preference, shown as a hint next to Send.
 * `sendDisabledHint` replaces "Send when the reply finishes" when sending is
 * blocked for another reason (a busy-service cooldown).
 */
export default function ComposeBar({
  placeholder = 'Ask a question...',
  onSend,
  disabled = false,
  sendDisabled = false,
  sendDisabledHint = 'Send when the reply finishes',
  allowImages = false,
  elevated = false,
  text: textProp,
  onTextChange,
  images: imagesProp,
  onImagesChange,
}) {
  const [localText, setLocalText] = useState('');
  const [localImages, setLocalImages] = useState([]); // array of { dataUrl, name }
  const [loadingImages, setLoadingImages] = useState(false);
  const text = textProp !== undefined ? textProp : localText;
  const setText = onTextChange || setLocalText;
  const images = imagesProp !== undefined ? imagesProp : localImages;
  const setImages = onImagesChange || setLocalImages;
  const inputRef = useRef(null);
  const fileRef = useRef(null);
  const handleResize = useAutoResize();
  const inputId = useId();
  const statusId = useId();
  const [loadingCount, setLoadingCount] = useState(0);
  const hintId = useId();
  const { state: appState } = useApp();
  const sendKey = sendKeyOf(appState.preferences);


  // The lesson chat mounts two ComposeBar instances — an inline one and a
  // fixed-overlay one — and a window-scroll listener swaps which is visible
  // (`composePinned` in `LessonChat.jsx`). Each instance owns its own
  // textarea ref. Without this effect, the freshly-mounted instance renders
  // at `rows={1}` (its default) even when `text` already has multiple lines,
  // because `useAutoResize` only fires on the `change` event and never sees
  // the externally-supplied initial value. Result before this fix: when the
  // user scrolls and the overlay swap happens, the textarea collapses back
  // to a single line. (Bug #161.) Resync on every change to `text`, which
  // covers both mount-with-prefilled-value and the rare case of the parent
  // setting text from outside (e.g. retry / paste flows).
  useEffect(() => {
    if (!inputRef.current) return;
    handleResize({ target: inputRef.current });
  }, [text, handleResize]);

  const send = () => {
    const val = text.trim();
    if ((!val && images.length === 0) || disabled || sendDisabled || loadingImages) return;
    const imageDataUrls = images.length > 0 ? images.map(i => i.dataUrl) : null;
    // Links are pasted into the text; the lesson engine opens them.
    const payload = { text: val || null, imageDataUrls, links: null };
    setText('');
    setImages([]);
    if (inputRef.current) { inputRef.current.style.height = 'auto'; inputRef.current.style.overflowY = 'hidden'; }
    onSend(payload);
  };

  // Reads N files in parallel, applies a single state update once all readers
  // resolve. Disabling Send while pending closes the race where a fast user
  // could submit before async readers finished.
  const addImagesFromFiles = async (files) => {
    const remaining = MAX_IMAGES - images.length;
    if (remaining <= 0) {
      alert(`You can attach up to ${MAX_IMAGES} images per message.`);
      return;
    }
    const valid = [];
    let oversize = false;
    for (const file of files) {
      if (!file || !file.type.startsWith('image/')) continue;
      if (file.size > MAX_IMAGE_BYTES) { oversize = true; continue; }
      valid.push(file);
      if (valid.length >= remaining) break;
    }
    if (oversize) alert('Image must be under 5 MB.');
    if (files.length > valid.length + (oversize ? 1 : 0)) {
      alert(`You can attach up to ${MAX_IMAGES} images per message.`);
    }
    if (!valid.length) return;

    setLoadingImages(true);
    setLoadingCount(valid.length);
    try {
      // Read each file independently (allSettled, not all): a single
      // unreadable file must not discard the others. FileReader rejects with
      // a DOMException whose `.name` is the actionable signal — e.g.
      // NotReadableError (file locked by antivirus / in use) or NotFoundError
      // (a OneDrive "files on-demand" entry not yet downloaded locally). We
      // surface that name so a screenshot of the alert is self-diagnosing
      // (issue #228 — "Failed to read image" with no other clue).
      const settled = await Promise.allSettled(valid.map(readImageAsDataUrl));
      const loaded = [];
      const readErrors = [];
      for (const r of settled) {
        if (r.status === 'fulfilled') loaded.push(r.value);
        else { readErrors.push(r.reason); console.error('[plato] failed to read image', r.reason); }
      }
      if (readErrors.length > 0) {
        const reason = readErrors[0]?.name || readErrors[0]?.message || 'unknown error';
        const n = readErrors.length;
        alert(`Couldn't read ${n} image${n === 1 ? '' : 's'} (${reason}). Please try again or pick a different file.`);
      }
      if (loaded.length === 0) return;
      // Compress before the image enters the compose state: it's persisted
      // one-per-record as `screenshot:*` sync data, which DynamoDB caps at
      // 400 KB. A raw screenshot can blow that limit (issues #191, #193).
      const compressed = await Promise.all(loaded.map(async (img) => ({
        ...img,
        dataUrl: await compressImageDataUrl(img.dataUrl),
      })));
      // Filter out images that couldn't be compressed enough (null dataUrl)
      const usable = compressed.filter(img => img.dataUrl !== null);
      if (usable.length < compressed.length) {
        alert(`${compressed.length - usable.length} image(s) were too large and could not be compressed enough. Please use smaller images.`);
      }
      setImages([...images, ...usable].slice(0, MAX_IMAGES));
    } catch (err) {
      console.error('[plato] image processing failed', err);
      alert(`Failed to read image (${err?.name || err?.message || 'unknown error'}). Please try again.`);
    } finally {
      setLoadingImages(false);
      setLoadingCount(0);
    }
  };

  const handleFileChange = async (e) => {
    const files = Array.from(e.target.files || []);
    if (fileRef.current) fileRef.current.value = '';
    if (!files.length) return;
    await addImagesFromFiles(files);
  };

  const handlePaste = (e) => {
    if (!allowImages) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length === 0) return;
    e.preventDefault();
    addImagesFromFiles(files);
  };

  const removeImage = (idx) => {
    setImages(images.filter((_, i) => i !== idx));
  };

  const hasContent = text.trim() || images.length > 0;
  const busy = loadingImages;

  return (
    <div className="px-4 pb-4 pt-2">
      {/* The textarea has no outline of its own; the box shows keyboard focus. */}
      <div className={`mx-auto max-w-3xl rounded-lg border border-input bg-background focus-within:ring-2 focus-within:ring-ring ${elevated ? 'shadow-lg' : ''}`}>
        {images.length > 0 && (
          <div className="m-2 space-y-2">
            <div className="flex flex-wrap gap-2">
              {images.map((img, idx) => (
                <div key={idx} className="relative inline-block">
                  <img src={img.dataUrl} alt={img.name} className="h-20 rounded-md object-cover" />
                  <Button
                    variant="secondary"
                    size="icon-xs"
                    className="absolute -top-1.5 -right-1.5 rounded-full"
                    onClick={() => removeImage(idx)}
                    aria-label={`Remove ${img.name}`}
                  >
                    &times;
                  </Button>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Images will be stored and sent to the AI coach. Be mindful of sensitive information.
            </p>
          </div>
        )}
        <label htmlFor={inputId} className="sr-only">Your message</label>
        <textarea
          ref={inputRef}
          id={inputId}
          className="w-full resize-none bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
          rows={1}
          placeholder={placeholder}
          value={text}
          onChange={(e) => { setText(e.target.value); handleResize(e); }}
          onKeyDown={(e) => {
            if (isSendKeystroke(e, sendKey)) { e.preventDefault(); send(); }
          }}
          onPaste={handlePaste}
          disabled={disabled}
          aria-describedby={disabled ? undefined : hintId}
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          {allowImages && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handleFileChange}
                className="sr-only"
                aria-label={`Upload images (up to ${MAX_IMAGES})`}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => fileRef.current?.click()}
                disabled={disabled || images.length >= MAX_IMAGES}
                aria-label={images.length >= MAX_IMAGES
                  ? `Maximum ${MAX_IMAGES} images attached`
                  : 'Attach images'}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
                </svg>
              </Button>
            </>
          )}
          {/* Persistent live region — keeps the same node mounted so transitions
              (e.g. "Loading 3 images…" → cleared) are announced reliably. */}
          {allowImages && (
            <span id={statusId} className="text-xs text-muted-foreground" role="status" aria-live="polite">
              {loadingImages ? `Loading ${loadingCount} image${loadingCount === 1 ? '' : 's'}…` : ''}
            </span>
          )}
          <div className="flex-1" />
          {!disabled && (
            <span id={hintId} className="text-xs text-muted-foreground px-1 truncate">
              <BrandText>{sendDisabled ? sendDisabledHint : sendHint(sendKey)}</BrandText>
            </span>
          )}
          <Button
            variant="default"
            size="icon-sm"
            className={`transition-opacity ${hasContent ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
            aria-label="Send"
            aria-describedby={allowImages && busy ? statusId : undefined}
            onClick={send}
            disabled={disabled || sendDisabled || !hasContent || busy}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="19" x2="12" y2="5" />
              <polyline points="5 12 12 5 19 12" />
            </svg>
          </Button>
        </div>
      </div>
    </div>
  );
}
