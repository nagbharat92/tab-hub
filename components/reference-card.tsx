import React, { useEffect, useRef, useState } from "react";
import { getImage } from "@/src/media";
import { relativeTime, saveDomain } from "@/src/meta";
import type { SavedThread, ThreadSave } from "@/src/threads";
import { getOrCacheVisual } from "@/src/visuals";
import { displayTitle } from "@/src/display-title";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function useSaveImage(save: ThreadSave, visible: boolean): { src?: string; pending: boolean } {
  const key = `${save.id}:${save.imageId ?? save.previewUrl ?? ""}`;
  const hasVisual = save.kind !== "passage" && Boolean(save.imageId || save.kind === "page" && save.previewUrl);
  const [image, setImage] = useState<{ key: string; src?: string; pending: boolean }>({ key, pending: hasVisual });
  useEffect(() => {
    if (!visible || !hasVisual) return;
    let live = true;
    let objectUrl: string | undefined;
    setImage({ key, pending: true });
    const image = save.imageId ? getImage(save.imageId) :
      save.kind === "page" ? getOrCacheVisual(save.cardId, save.previewUrl) : Promise.resolve(undefined);
    void image.then(blob => {
      if (!live) return;
      if (blob) objectUrl = URL.createObjectURL(blob);
      setImage({ key, src: objectUrl, pending: false });
    }).catch(error => {
      console.info("Tab Hub: locally saved visual unavailable; keeping the reference.", error);
      if (live) setImage({ key, pending: false });
    });
    return () => { live = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [hasVisual, key, save.cardId, save.imageId, save.kind, save.previewUrl, visible]);
  return image.key === key ? image : { pending: hasVisual };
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
  const [ratio, setRatio] = useState<number>();
  useEffect(() => { setFailed(false); setRatio(undefined); }, [save.imageId, save.id]);
  const image = useSaveImage(save, visible);
  const meta = `${panel ? "" : `${saveDomain(save)} · `}${relativeTime(save.savedAt)}`;
  const measure = (event: React.SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (naturalWidth > 0 && naturalHeight > 0) setRatio(naturalWidth / naturalHeight);
  };
  const regionStyle = save.kind === "region" && ratio ? { aspectRatio: String(clamp(ratio, 0.7, 1.5)) } : undefined;
  const pageImageStyle = ratio ? { aspectRatio: String(clamp(ratio, 1.1, 2.2)) } : undefined;
  return (
    <div ref={node} className={`thread-face face-${save.kind} ${image.src && !failed ? "has-image" : ""} ${image.pending && !failed ? "is-loading-image" : ""}`}
      style={regionStyle} data-kind={save.kind} data-in-viewport={inViewport ? "true" : "false"}>
      {save.kind === "region" && image.src && !failed && <img className="region-image" src={image.src} alt={`Marked region from ${save.title}`} onLoad={measure} onError={() => setFailed(true)} />}
      <span className="face-meta">{meta}</span>
      {save.kind === "page" && <>
        <span className="face-title">{displayTitle(save)}</span>
        {image.src && !failed && <img className="page-image" style={pageImageStyle} src={image.src} alt={`Preview of ${save.title}`} onLoad={measure} onError={() => setFailed(true)} />}
        {!image.src && !image.pending && <span className="page-placeholder" aria-hidden="true" />}
      </>}
      {save.kind === "passage" && <span ref={passage} className={`face-passage ${truncated ? "is-truncated" : ""}`}>{save.text}</span>}
    </div>
  );
}

export function ThreadCard({ thread, index, selected, onSelect, onVisible }: {
  thread: SavedThread;
  index: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onVisible?: (save: ThreadSave) => void;
}) {
  const stacked = thread.visibleSaves.length > 1;
  return (
    <div className={`thread-stack ${stacked ? "is-stack" : ""} ${thread.visibleSaves.length >= 3 ? "is-deep-stack" : ""}`}
      style={{ "--stack-direction": index % 2 ? -1 : 1 } as React.CSSProperties}>
      <article role="button" tabIndex={0} aria-label={`View ${thread.face.title}`}
        aria-pressed={selected} data-testid="reference-card" data-thread-id={thread.id}
        className={`reference-card ${selected ? "is-selected" : ""}`}
        onClick={() => onSelect(thread.id)}
        onKeyDown={event => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(thread.id); }
        }}>
        <ThreadFace save={thread.face} onVisible={onVisible} />
      </article>
    </div>
  );
}

export function ThreadDetail({ save, sole, onOpen }: { save: ThreadSave; sole: boolean; onOpen: () => void }) {
  const image = useSaveImage(save, true);
  const [failed, setFailed] = useState(false);
  if (save.kind === "page" && !sole && !image.pending && (!image.src || failed)) return null;
  return <div className="panel-save">
    <span className="save-time">{relativeTime(save.savedAt)}</span>
    <div role="button" tabIndex={0} className="panel-save-open" aria-label={`Open save from ${save.title}`}
      onClick={onOpen} onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); }
      }}>
      {save.kind === "passage" ? <p className="panel-passage">{save.text}</p> :
        image.src && !failed ? <img className="panel-image" src={image.src}
          alt={save.kind === "region" ? `Marked region from ${save.title}` : `Preview of ${save.title}`}
          onError={() => setFailed(true)} /> : <div className="panel-placeholder" aria-hidden="true" />}
    </div>
  </div>;
}
