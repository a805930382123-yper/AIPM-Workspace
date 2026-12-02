import ReactMarkdown from 'react-markdown';
import type { MeetingMinuteItem } from './api';
import { mergeMinuteSections, minuteSectionTitle } from '../services/meeting/minute-heading';

function safeMarkdownHref(value?: string) {
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password ? value : undefined;
  } catch {
    return undefined;
  }
}

export function MinuteMarkdown({ text }: { text: string }) {
  return (
    <div className="meeting-markdown">
      <ReactMarkdown
        skipHtml
        components={{
          a: ({ href, children }) => {
            const safe = safeMarkdownHref(href);
            return safe ? (
              <a href={safe} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            );
          },
          img: ({ alt }) => <span className="meeting-image-marker">[图片已隐藏{alt ? `：${alt}` : ''}]</span>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export function MergedMinuteReading({
  items,
  onCopy,
  onSelect,
}: {
  items: MeetingMinuteItem[];
  onCopy: (text: string) => void;
  onSelect: (itemId: string) => void;
}) {
  return (
    <div className="meeting-minute-version">
      <div className="meeting-minute-meta">
        <strong>按分场顺序阅读 {items.length} 份已保存的工作副本</strong>
        <button
          className="secondary-button"
          onClick={() =>
            void onCopy(
              mergeMinuteSections(
                items.map((entry) => ({
                  label: entry.label,
                  filename: entry.current_version.filename,
                  text: entry.current_version.editable_minutes,
                })),
              ),
            )
          }
        >
          一键复制全文
        </button>
      </div>
      {items.length >= 3 && (
        <nav className="meeting-minute-toc" aria-label="合并纪要目录">
          {items.map((entry) => (
            <button
              key={entry.item_id}
              className="text-button"
              onClick={() =>
                document.getElementById(`minute-section-${entry.item_id}`)?.scrollIntoView({ block: 'start' })
              }
            >
              {entry.label}
            </button>
          ))}
        </nav>
      )}
      {items.map((entry, index) => (
        <section className="meeting-minute-merged-section" id={`minute-section-${entry.item_id}`} key={entry.item_id}>
          <header>
            <h4>{minuteSectionTitle(entry.label, entry.current_version.filename, index)}</h4>
            <button className="text-button" onClick={() => onSelect(entry.item_id)}>
              单独查看此份
            </button>
          </header>
          <div className="meeting-minute-reader">
            <MinuteMarkdown text={entry.current_version.editable_minutes} />
          </div>
        </section>
      ))}
    </div>
  );
}
