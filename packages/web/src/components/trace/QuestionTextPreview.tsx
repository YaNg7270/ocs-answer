import React, { useMemo, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';

const IMAGE_URL_REGEX =
  /https?:\/\/[^\s"'<>]+?(?:\.(?:png|jpe?g|webp|gif|bmp|svg)(?:\?[^\s"'<>]*)?|edu-image\.nosdn\.127\.net\/[^\s"'<>]+)/gi;

export function extractImageUrls(text: string): { cleanText: string; urls: string[] } {
  if (!text) return { cleanText: '', urls: [] };
  const urls: string[] = [];
  const cleanText = text
    .replace(IMAGE_URL_REGEX, (match) => {
      urls.push(match);
      return '';
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { cleanText, urls };
}

function ImageThumb({
  url,
  compact,
}: {
  url: string;
  compact: boolean;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] bg-well border border-hairline-subtle text-[11px] text-ink-secondary hover:border-cobalt hover:text-cobalt shrink-0"
        title="点击在新标签页查看原图"
      >
        <ImageIcon className="h-3 w-3" aria-hidden="true" />
        <span>图片题</span>
      </a>
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => e.stopPropagation()}
      title="点击在新标签页查看原图"
      className="inline-flex items-center shrink-0 rounded-[4px] overflow-hidden border border-hairline bg-surface hover:border-cobalt transition-colors"
    >
      <img
        src={url}
        alt="题目图片预览"
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className={
          compact
            ? 'h-5 max-w-[84px] object-contain bg-white'
            : 'max-h-[96px] max-w-[260px] object-contain bg-white p-0.5'
        }
      />
    </a>
  );
}

export interface QuestionTextPreviewProps {
  text: string;
  transcribedText?: string | null;
  compact?: boolean;
  className?: string;
}

/**
 * Cleanly renders OCS question stems or options that contain raw image URLs:
 * displays readable Vision OCR text (when available) + crisp no-referrer thumbnail(s)
 * instead of dumping long raw CDN URL strings.
 */
export function QuestionTextPreview({
  text,
  transcribedText,
  compact = false,
  className = '',
}: QuestionTextPreviewProps) {
  const { cleanText, urls } = useMemo(() => extractImageUrls(text), [text]);
  const displayText = (transcribedText && transcribedText.trim()) || cleanText;

  if (urls.length === 0) {
    return (
      <span className={className} title={text}>
        {displayText || text}
      </span>
    );
  }

  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 min-w-0 max-w-full ${className}`}
        title={displayText || '图片题目'}
      >
        <ImageThumb url={urls[0]!} compact />
        {urls.length > 1 && (
          <span className="font-mono text-[11px] text-ink-muted shrink-0">
            +{urls.length - 1}
          </span>
        )}
        <span className="truncate">
          {displayText || `图片题目（${urls.length} 张图）`}
        </span>
      </span>
    );
  }

  return (
    <div className={`space-y-2 ${className}`}>
      {displayText && <div className="leading-[1.6] break-words">{displayText}</div>}
      <div className="flex flex-wrap items-center gap-2">
        {urls.map((url, idx) => (
          <ImageThumb key={`${url}-${idx}`} url={url} compact={false} />
        ))}
      </div>
    </div>
  );
}
