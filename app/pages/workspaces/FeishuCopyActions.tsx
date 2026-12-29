import { createElement, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FeishuCopy } from '../../../services/feishu-copy';
import { ApiError } from '../../api/client';
import { SpaceDialog } from './SpaceDialog';
import './feishu-copy.css';

type CopyState =
  | { kind: 'idle' }
  | { kind: 'checking' | 'writing'; dialog: boolean }
  | { kind: 'error'; dialog: boolean; message: string; retry: 'preview' | 'copy' }
  | { kind: 'preview'; html: string }
  | { kind: 'manual'; text: string }
  | { kind: 'copied'; rich: boolean };

const formatTags = new Set([
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'strong',
  'em',
  'ul',
  'ol',
  'li',
  'pre',
  'code',
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'br',
  'hr',
]);

function FeishuPreview({ html }: { html: string }) {
  const content = useMemo(() => {
    const template = document.createElement('template');
    template.innerHTML = html;
    // Template contents stay inert. Only recreate format tags with their text and fixed attributes.
    function render(node: Node, key: number): ReactNode {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent;
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const element = node as Element;
      const tag = element.localName;
      if (!formatTags.has(tag)) return null;
      if (tag === 'br' || tag === 'hr') return createElement(tag, { key });
      const start = tag === 'ol' ? Number(element.getAttribute('start') ?? 1) : undefined;
      const formatted = createElement(
        tag,
        { key, ...(Number.isSafeInteger(start) ? { start } : {}), ...(tag === 'th' ? { scope: 'col' } : {}) },
        Array.from(element.childNodes, render),
      );
      if (tag !== 'table') return formatted;
      return (
        <div key={key} className="p9b-copy-table" role="region" aria-label="排版表格" tabIndex={0}>
          {formatted}
        </div>
      );
    }
    return Array.from(template.content.childNodes, render);
  }, [html]);
  return (
    <div className="p9b-copy-preview" role="region" aria-label="排版内容，可滚动查看" tabIndex={0}>
      {content}
    </div>
  );
}

async function writeClipboard(content: FeishuCopy, signal: AbortSignal) {
  const clipboard = navigator.clipboard;
  if (
    clipboard?.write &&
    typeof ClipboardItem === 'function' &&
    (!ClipboardItem.supports || (ClipboardItem.supports('text/html') && ClipboardItem.supports('text/plain')))
  ) {
    try {
      await clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([content.html], { type: 'text/html' }),
          'text/plain': new Blob([content.text], { type: 'text/plain' }),
        }),
      ]);
      return true;
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'NotSupportedError')) throw failure;
    }
  }
  signal.throwIfAborted();
  if (!clipboard?.writeText) throw Error('剪贴板不可用。');
  await clipboard.writeText(content.text);
  return false;
}

export function FeishuCopyActions({
  scope,
  description,
  disabledReason,
  prepare,
  recheck,
}: {
  scope: string;
  description: string;
  disabledReason?: string;
  prepare: (signal: AbortSignal) => Promise<FeishuCopy>;
  recheck: () => Promise<void>;
}) {
  const id = useId();
  const [state, setState] = useState<CopyState>({ kind: 'idle' });
  const [previousScope, setPreviousScope] = useState(scope);
  const request = useRef<AbortController>(null);
  const manual = useRef<HTMLTextAreaElement>(null);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setState(state.kind === 'error' && !state.dialog ? state : { kind: 'idle' });
  }
  const dialog = state.kind === 'preview' || state.kind === 'manual' || ('dialog' in state && state.dialog);
  const busy = state.kind === 'checking' || state.kind === 'writing';
  const message =
    state.kind === 'error'
      ? state.message
      : state.kind === 'checking'
        ? '正在核对已保存版本…'
        : state.kind === 'writing'
          ? '正在写入剪贴板…'
          : state.kind === 'copied'
            ? `${state.rich ? '已复制排版和文字' : '已复制纯文本'}，请到选好的飞书文档粘贴。`
            : undefined;

  function close() {
    request.current?.abort();
    request.current = null;
    setState({ kind: 'idle' });
  }

  useLayoutEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [scope],
  );

  useLayoutEffect(() => {
    function hide() {
      if (document.visibilityState === 'hidden') close();
    }
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', close);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', close);
    };
  }, []);

  async function open(mode: 'preview' | 'copy') {
    if (disabledReason || request.current || document.hidden) return;
    const inside = dialog || mode === 'preview';
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setState({ kind: 'checking', dialog: inside });
    try {
      const content = await prepare(signal);
      if (signal.aborted || document.hidden) return;
      if (
        typeof content?.html !== 'string' ||
        typeof content?.text !== 'string' ||
        !content.html.trim() ||
        !content.text.trim()
      ) {
        throw Error('没有可复制的内容。请检查已保存的原稿。');
      }
      if (mode === 'preview') {
        setState({ kind: 'preview', html: content.html });
        return;
      }
      setState({ kind: 'writing', dialog: inside });
      try {
        const rich = await writeClipboard(content, signal);
        if (!signal.aborted) setState({ kind: 'copied', rich });
      } catch {
        if (!signal.aborted) setState({ kind: 'manual', text: content.text });
      }
    } catch (failure) {
      if (signal.aborted) return;
      const stale = failure instanceof ApiError && [403, 404, 409].includes(failure.status);
      setState({
        kind: 'error',
        dialog: inside && !stale,
        message: failure instanceof Error ? failure.message : '没有取得可复制的内容，请重试。',
        retry: mode,
      });
      if (stale) void recheck();
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <div className="p9b-copy">
      <div className="p9b-copy-actions" role="group" aria-label="复制到飞书" aria-describedby={id}>
        <button
          type="button"
          className="p2-primary"
          disabled={Boolean(disabledReason)}
          aria-disabled={busy || undefined}
          onClick={() => void open('copy')}
        >
          复制到飞书
        </button>
        <button
          type="button"
          className="p2-text"
          aria-haspopup="dialog"
          disabled={Boolean(disabledReason)}
          aria-disabled={busy || undefined}
          onClick={() => void open('preview')}
        >
          看排版
        </button>
      </div>
      {state.kind !== 'copied' && <p id={id}>{disabledReason ?? description}</p>}
      {!dialog && message && (
        <p
          id={state.kind === 'copied' ? id : undefined}
          className={state.kind === 'copied' ? 'p9b-copy-success' : undefined}
          role={state.kind === 'error' ? 'alert' : 'status'}
        >
          {message}
        </p>
      )}
      {dialog && (
        <SpaceDialog title="飞书粘贴预览" className="p9b-copy-dialog" onClose={close}>
          <p className="p9b-copy-notice">{description}</p>
          {message && <p role={state.kind === 'error' ? 'alert' : 'status'}>{message}</p>}
          {state.kind === 'preview' && <FeishuPreview html={state.html} />}
          {state.kind === 'manual' && (
            <>
              <p role="alert">无法写入剪贴板。可选择文字后手动复制，或重试。</p>
              <label htmlFor={`${id}-manual`}>可手动复制的纯文本</label>
              <textarea id={`${id}-manual`} ref={manual} readOnly rows={8} value={state.text} />
            </>
          )}
          <footer>
            <button type="button" data-focus onClick={close}>
              返回原稿
            </button>
            {state.kind === 'manual' && (
              <button
                type="button"
                onClick={() => {
                  manual.current?.focus();
                  manual.current?.select();
                }}
              >
                选择文本
              </button>
            )}
            {!busy && (
              <button
                type="button"
                className="p2-primary"
                onClick={() => void open(state.kind === 'error' ? state.retry : 'copy')}
              >
                {state.kind === 'error' && state.retry === 'preview'
                  ? '重试看排版'
                  : state.kind === 'manual' || state.kind === 'error'
                    ? '重试复制'
                    : '复制到飞书'}
              </button>
            )}
          </footer>
        </SpaceDialog>
      )}
    </div>
  );
}
