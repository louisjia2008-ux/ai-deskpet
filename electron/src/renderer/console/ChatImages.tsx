import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import type { ChatImageAttachment, MediaAsset } from '../../shared/media';
import { mediaAssetUrl } from '../../shared/media';
import { usePresence } from './use-presence';
import './media-library.css';

/** Asset metadata may supply a URL in older preloads. Always construct our own
 * bounded local address instead of trusting that field or model-authored text. */
export const localMediaUrl = (asset: Pick<MediaAsset, 'id' | 'extension'>): string | null =>
  /^[a-f0-9]{64}$/u.test(asset.id) && ['png', 'jpg', 'webp', 'gif'].includes(asset.extension)
    ? mediaAssetUrl(asset) : null;

export const ChatImages = ({ attachments }: { attachments?: ChatImageAttachment[] | undefined }): JSX.Element | null =>
  attachments?.length ? <AttachedImages attachments={attachments} /> : null;

const AttachedImages = ({ attachments }: { attachments: ChatImageAttachment[] }): JSX.Element => {
  const api = window.deskpet?.media;
  const [assets, setAssets] = useState<MediaAsset[]>([]), [failed, setFailed] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<string | null>(null);
  const shown = usePresence(preview);
  const dialog = useRef<ComponentRef<'dialog'>>(null);
  const previousFocus = useRef<HTMLButtonElement | null>(null);
  const ids = attachments.map(item => item.assetId).join(',');
  useEffect(() => {
    if (!api || !ids) return;
    let active = true;
    const refresh = async (): Promise<void> => {
      try { const snapshot = await api.snapshot(); if (active) { setAssets(snapshot.assets); setFailed(new Set()); } }
      catch { if (active) setAssets([]); }
    };
    void refresh(); const stop = api.onChanged?.(() => void refresh());
    return () => { active = false; stop?.(); };
  }, [api, ids]);
  const selected = assets.find(asset => asset.id === shown.value);
  const selectedUrl = selected ? localMediaUrl(selected) : null;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (preview !== null) {
      if (!element.open) element.showModal();
      element.querySelector('button')?.focus();
    } else if (element.open) {
      element.close();
      previousFocus.current?.focus({ preventScroll: true });
    }
  }, [preview, selectedUrl]);
  return <div className="chat-images" aria-label="图片附件">
    {attachments.map((attachment, index) => {
      const asset = assets.find(value => value.id === attachment.assetId);
      const url = asset ? localMediaUrl(asset) : null;
      return <figure key={`${attachment.assetId}:${index}`}>
        {asset && url && !failed.has(asset.id) ? <button type="button" className="chat-image-open" aria-label={`放大图片：${attachment.alt || asset.title}`} onClick={event => {
          previousFocus.current = event.currentTarget; setPreview(asset.id);
        }}><img src={url} alt={attachment.alt || asset.title} loading="lazy" onError={() => setFailed(value => new Set(value).add(asset.id))} /></button>
          : <div className="chat-image-unavailable" role="status">图片暂时无法读取，可能已丢失或损坏。</div>}
        {attachment.alt && <figcaption>{attachment.alt}</figcaption>}
      </figure>;
    })}
    {selected && selectedUrl && <dialog className="media-preview-dialog" ref={dialog} inert={shown.leaving} aria-label={`图片预览：${selected.title}`}
      onCancel={event => { event.preventDefault(); setPreview(null); }} onClick={event => { if (event.target === event.currentTarget) setPreview(null); }}>
      <div className="media-preview"><button type="button" className="secondary" onClick={() => setPreview(null)}>关闭预览</button>
        <img src={selectedUrl} alt={selected.title} /><p>{selected.title}</p></div>
    </dialog>}
  </div>;
};
