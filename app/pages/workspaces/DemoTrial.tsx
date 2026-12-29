import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { DemoFileRequest, DemoMode, DemoPreview } from '../../../services/collaboration/demo-types';
import { downloadDemo, previewDemo } from '../../api/collaboration';
import { saveCollaborationFile } from './collaborationDisplay';
import type { useCollaborationSession } from './useCollaborationSession';
import './demo-trial.css';

const modeLabels: Record<DemoMode, string> = {
  monthly: '用虚构数据试跑采购月报',
  stock: '用虚构数据核实门店库存',
  walkthrough: '按已保存的操作步骤走查',
};

export function DemoTrial({
  spaceId,
  runId,
  revision,
  session,
}: {
  spaceId: string;
  runId: string;
  revision: string;
  session: ReturnType<typeof useCollaborationSession>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<DemoPreview>();
  const [error, setError] = useState('');
  const lifetime = useRef<AbortController>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previousScroll = useRef<number | undefined>(undefined);
  const busy = Boolean(session.pending);
  const hasPreview = Boolean(preview);

  useLayoutEffect(() => () => lifetime.current?.abort(), []);
  useLayoutEffect(() => {
    if (open) heading.current?.focus({ preventScroll: true });
    else if (previousScroll.current !== undefined) {
      const dialog = trigger.current?.closest('dialog');
      if (dialog) dialog.scrollTop = previousScroll.current;
      previousScroll.current = undefined;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [open]);
  useLayoutEffect(() => {
    if (open) panel.current?.scrollIntoView?.({ block: 'start', inline: 'nearest' });
  }, [open, hasPreview]);

  async function openTrial() {
    if (!open) previousScroll.current = trigger.current?.closest('dialog')?.scrollTop ?? 0;
    setOpen(true);
    setError('');
    const owner = new AbortController();
    lifetime.current?.abort();
    lifetime.current = owner;
    const next = await session.transact('preview', (signal) => previewDemo(spaceId, { runId, revision }, signal), {
      signal: owner.signal,
      onError: setError,
    });
    if (next && !owner.signal.aborted) setPreview(next);
  }

  function closeTrial() {
    lifetime.current?.abort();
    lifetime.current = null;
    setOpen(false);
    setPreview(undefined);
    setError('');
  }

  async function download(format: DemoFileRequest['format']) {
    const owner = lifetime.current;
    if (!owner) return;
    setError('');
    await session.transact(
      'download',
      async (signal) => {
        const { blob, disposition } = await downloadDemo(spaceId, { runId, revision, format }, signal);
        signal.throwIfAborted();
        const filename = /filename\*=UTF-8''([^;]+)/iu.exec(disposition)?.[1];
        saveCollaborationFile(
          blob,
          filename ? decodeURIComponent(filename) : format === 'html' ? 'demo.html' : 'demo-development.zip',
        );
      },
      { signal: owner.signal, onError: setError },
    );
  }

  if (!open) {
    return (
      <div>
        <button type="button" className="p2-primary" ref={trigger} disabled={busy} onClick={() => void openTrial()}>
          试跑 Demo
        </button>
      </div>
    );
  }

  return (
    <section className="p9-demo-trial" aria-labelledby={id} ref={panel}>
      <div className="p5-run-heading">
        <div>
          <h3 id={id} ref={heading} tabIndex={-1}>
            试跑 Demo
          </h3>
          <p>{preview ? `${modeLabels[preview.mode]} · ` : ''}仅本机，未发送</p>
        </div>
        <button type="button" className="p2-quiet" onClick={closeTrial}>
          返回成果
        </button>
      </div>
      {error && (
        <p className="p2-banner p2-error" role="alert">
          {error}
        </p>
      )}
      {preview ? (
        <>
          <div className="p9-demo-files" role="group" aria-label="试跑文件">
            <div>
              <button
                type="button"
                aria-describedby={`${id}-html`}
                disabled={busy}
                onClick={() => void download('html')}
              >
                下载离线 HTML
              </button>
              <p id={`${id}-html`}>双击可离线试跑。含操作步骤，分享前请核对。</p>
            </div>
            <div>
              <button type="button" aria-describedby={`${id}-zip`} disabled={busy} onClick={() => void download('zip')}>
                下载开发包 ZIP
              </button>
              <p id={`${id}-zip`}>同一页面、开发说明和完整故事线。原稿可能含资料摘录，保存前请核对。</p>
            </div>
          </div>
          <iframe data-demo-trial title="Demo 互动页面" sandbox="allow-scripts" srcDoc={preview.html} />
        </>
      ) : session.pending === 'preview' ? (
        <p className="p5-muted" role="status">
          正在核对并打开试跑…
        </p>
      ) : (
        <button type="button" className="p2-primary" disabled={busy} onClick={() => void openTrial()}>
          重试试跑
        </button>
      )}
    </section>
  );
}
