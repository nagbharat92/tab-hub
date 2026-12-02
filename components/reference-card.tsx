import React, { useEffect, useRef, useState } from "react";
import { getImage } from "@/src/media";
import { relativeTime, saveDomain } from "@/src/meta";
import type { SavedThread, ThreadSave } from "@/src/threads";
import { getOrCacheVisual } from "@/src/visuals";
import { displayTitle } from "@/src/display-title";
import { SCREENSHOT_STATUS_PREFIX, type ScreenshotState } from "@/src/screenshot-state";

interface SaveImage {
  src?: string;
  width?: number;
  height?: number;
  pending: boolean;
  unavailable: boolean;
}

function useSaveImage(save: ThreadSave, visible: boolean): SaveImage {
  const key = `${save.id}:${save.imageId ?? save.previewUrl ?? ""}`;
  const hasVisual = save.kind !== "passage" && Boolean(save.imageId || save.kind === "page" && save.previewUrl);
  const [image, setImage] = useState<Omit<SaveImage, "unavailable"> & { key: string; unavailable?: boolean }>({ key, pending: hasVisual });
  const [revision, setRevision] = useState(0);
  const [work, setWork] = useState<{ cardId: string; pending: boolean; unavailable: boolean }>({
    cardId: save.cardId, pending: false, unavailable: false,
  });
  useEffect(() => {
    if (!visible || save.kind === "passage") return;
    let live = true;
    const jobKey = `screenshot:job:${save.cardId}`;
    const intentKey = `screenshot:backfill-intent:${save.cardId}`;
    const statusKey = `${SCREENSHOT_STATUS_PREFIX}${save.cardId}`;
    const readWork = async () => {
      try {
        const records = await chrome.storage.local.get([jobKey, intentKey, statusKey]);
        const status = records[statusKey] as ScreenshotState | undefined;
        if (live) setWork({
          cardId: save.cardId,
          pending: save.kind === "page" && Boolean(records[jobKey] || records[intentKey] || status?.state === "pending"),
          unavailable: save.kind === "page" && (status?.state === "failed" || status?.state === "blocked"),
        });
      } catch (error) {
        console.warn("Tab Hub: thumbnail progress could not be read.", error);
      }
    };
    void readWork();
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      if (changes[jobKey] || changes[intentKey] || changes[statusKey]) void readWork();
      if (changes.screenshotRevision || changes[statusKey]?.newValue?.state === "captured") setRevision(value => value + 1);
    };
    chrome.storage.onChanged.addListener(changed);
    return () => { live = false; chrome.storage.onChanged.removeListener(changed); };
  }, [visible, save.kind, save.cardId]);
  useEffect(() => {
    if (image.src) return () => URL.revokeObjectURL(image.src!);
  }, [image.src]);
  useEffect(() => {
    if (!visible || save.kind === "passage") return;
    let live = true;
    setImage(previous => previous.key === key && previous.src ? previous : { key, pending: true });
    const image = save.imageId ? getImage(save.imageId) :
      save.kind === "page" ? getOrCacheVisual(save.cardId, save.previewUrl) : Promise.resolve(undefined);
    void image.then(async blob => {
      if (!live) return;
      if (!blob) { setImage({ key, pending: false }); return; }
      const bitmap = await createImageBitmap(blob);
      try {
        if (live) setImage({ key, src: URL.createObjectURL(blob), width: bitmap.width, height: bitmap.height, pending: false });
      } finally { bitmap.close(); }
    }).catch(error => {
      console.info("Tab Hub: locally saved visual unavailable; keeping the reference.", error);
      if (live) setImage({ key, pending: false, unavailable: true });
    });
    return () => { live = false; };
  }, [hasVisual, key, save.cardId, save.imageId, save.kind, save.previewUrl, visible, revision]);
  const current: Omit<SaveImage, "unavailable"> & { unavailable?: boolean } = image.key === key ? image : { pending: hasVisual };
  const pending = current.pending || work.cardId === save.cardId && work.pending;
  return { ...current, pending, unavailable: current.unavailable === true || work.cardId === save.cardId && work.unavailable };
}

export function ThreadFace({ save, panel = false, onVisible }: {
  save: ThreadSave;
  panel?: boolean;
  onVisible?: (save: ThreadSave) => void;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(panel);
  const [inViewport, setInViewport] = useState(panel);
  const notified = useRef<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const passage = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  const isText = save.kind === "passage";
  useEffect(() => {
    const element = passage.current;
    if (!element) return;
    const measure = () => setTruncated(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    void document.fonts.ready.then(measure);
    return () => observer.disconnect();
  }, [save.text]);
  useEffect(() => {
    if (panel) { setVisible(true); setInViewport(true); return; }
    const element = node.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => {
      const inside = entries.some(entry => entry.isIntersecting);
      setInViewport(inside);
      if (inside) {
        setVisible(true);
        if (notified.current !== save.id) {
          notified.current = save.id;
          onVisible?.(save);
        }
      }
    }, { rootMargin: "240px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [onVisible, panel, save]);
  const image = useSaveImage(save, visible);
  useEffect(() => { setFailed(false); }, [save.imageId, save.id, image.src]);
  const meta = `${panel ? "" : `${saveDomain(save)} · `}${relativeTime(save.savedAt)}`;
  return (
    <div ref={node}
      className={`thread-face face-${isText ? "text" : "standard"} ${image.src && !failed ? "has-image" : ""} ${image.pending && !failed ? "is-loading-image" : ""}`}
      data-kind={save.kind} data-in-viewport={inViewport ? "true" : "false"}>
      <span className="face-meta">{meta}</span>
      {isText
        ? <span ref={passage} className={`face-passage ${truncated ? "is-truncated" : ""}`}>{save.text}</span>
        : <>
          <span className="face-title">{displayTitle(save)}</span>
          {image.src && !failed && <span className={`standard-frame ${image.pending ? "is-refreshing" : ""}`} aria-busy={image.pending}>
            <img className="standard-image" src={image.src} width={image.width} height={image.height}
              alt={save.kind === "region" ? `Marked region from ${save.title}` : `Preview of ${save.title}`}
              onError={() => setFailed(true)} />
          </span>}
          {image.pending && (!image.src || failed) && <span className="standard-frame is-loading"
            role="status" aria-label="Loading preview" aria-busy="true" />}
          {((!image.src && !image.pending) || failed && !image.pending) &&
            <span className="standard-frame is-empty">
              {(image.unavailable || failed) && <span className="thumbnail-unavailable" role="status">Preview unavailable</span>}
            </span>}
        </>}
    </div>
  );
}

export function ThreadCard({ thread, count, selected, onActivate, onContextMenu, onVisible }: {
  thread: SavedThread;
  count: number;
  selected: boolean;
  onActivate: (thread: SavedThread) => void;
  onContextMenu: (thread: SavedThread, point: { x: number; y: number }) => void;
  onVisible?: (save: ThreadSave) => void;
}) {
  const label = count > 1
    ? `${thread.face.title} and ${count - 1} other ${count === 2 ? "save" : "saves"}`
    : thread.face.title;
  return (
    <div className="thread-stack">
      <article role="button" tabIndex={0} aria-label={`${count > 1 ? "View" : "Open"} ${label}`}
        aria-pressed={selected} data-testid="reference-card" data-thread-id={thread.id} data-count={count}
        className={`reference-card ${selected ? "is-selected" : ""}`}
        onClick={() => onActivate(thread)}
        onContextMenu={event => {
          event.preventDefault();
          onContextMenu(thread, { x: event.clientX, y: event.clientY });
        }}
        onKeyDown={event => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onActivate(thread); }
          else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            onContextMenu(thread, { x: box.left + 12, y: box.top + 12 });
          }
        }}>
        <ThreadFace save={thread.face} onVisible={onVisible} />
        {count > 1 && <span className="count-badge" aria-hidden="true">{count}</span>}
      </article>
    </div>
  );
}

export function ThreadDetail({ save, sole, onOpen }: { save: ThreadSave; sole: boolean; onOpen: () => void }) {
  const image = useSaveImage(save, true);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [save.id, image.src]);
  if (save.kind === "page" && !sole && !image.pending && (!image.src || failed)) return null;
  return <div className="panel-save">
    <span className="save-time">{relativeTime(save.savedAt)}</span>
    <div role="button" tabIndex={0} className="panel-save-open" aria-label={`Open save from ${save.title}`}
      onClick={onOpen} onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); }
      }}>
      {save.kind === "passage" ? <p className="panel-passage">{save.text}</p> :
        image.src && !failed ? <img className="panel-image" src={image.src} width={image.width} height={image.height}
          alt={save.kind === "region" ? `Marked region from ${save.title}` : `Preview of ${save.title}`}
          onError={() => setFailed(true)} /> : <div className={`panel-placeholder ${image.pending ? "is-loading" : ""}`}
            role={image.pending || image.unavailable || failed ? "status" : undefined}
            aria-label={image.pending ? "Loading preview" : image.unavailable || failed ? "Preview unavailable" : undefined}
            aria-busy={image.pending} />}
    </div>
  </div>;
}
