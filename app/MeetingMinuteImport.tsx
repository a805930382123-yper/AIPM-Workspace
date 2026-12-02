import { Fragment, type Ref } from 'react';

export type ImportFile = { id: number; file: File; label: string; reason?: string };

type Props = {
  itemLabel?: string;
  updating: boolean;
  drawerDisabled: boolean;
  source: 'paste' | 'file';
  paste: string;
  pasteLabel: string;
  files: ImportFile[];
  fileInput: Ref<HTMLInputElement>;
  setSource: (source: 'paste' | 'file') => void;
  setPaste: (text: string) => void;
  setPasteLabel: (label: string) => void;
  setFiles: (files: ImportFile[]) => void;
  chooseFiles: (files: File[]) => void;
  onSubmit: () => void;
  onClear: () => void;
};

export function MeetingMinuteImport({
  itemLabel,
  updating,
  drawerDisabled,
  source,
  paste,
  pasteLabel,
  files,
  fileInput,
  setSource,
  setPaste,
  setPasteLabel,
  setFiles,
  chooseFiles,
  onSubmit,
  onClear,
}: Props) {
  const pendingImport = !!paste.trim() || files.length > 0;
  const canSubmit = source === 'paste' ? !!paste.trim() : files.some((entry) => entry.file.size <= 2 * 1024 * 1024);
  return (
    <div id="meeting-minute-import" className="meeting-minute-import">
      {updating && <p>将替换「{itemLabel}」的正文与原文件，不会新建独立标签。</p>}
      <div className="meeting-import-tabs">
        <button
          type="button"
          disabled={drawerDisabled || (source !== 'paste' && pendingImport)}
          className={source === 'paste' ? 'selected' : ''}
          onClick={() => setSource('paste')}
        >
          粘贴文本
        </button>
        <button
          type="button"
          disabled={drawerDisabled || (source !== 'file' && pendingImport)}
          className={source === 'file' ? 'selected' : ''}
          onClick={() => setSource('file')}
        >
          上传文件
        </button>
      </div>
      {source === 'paste' ? (
        <Fragment key="paste">
          {!updating && (
            <label className="field">
              标签名称（可选）
              <input
                value={pasteLabel}
                maxLength={100}
                disabled={drawerDisabled}
                onChange={(event) => setPasteLabel(event.target.value)}
              />
            </label>
          )}
          <label className="field">
            Markdown 或文本
            <textarea
              aria-label="粘贴会议纪要"
              placeholder="粘贴获准保存在本机的会议纪要"
              value={paste}
              disabled={drawerDisabled}
              onChange={(event) => setPaste(event.target.value)}
            />
          </label>
        </Fragment>
      ) : (
        <Fragment key="files">
          <label
            className="field meeting-minute-drop"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (!drawerDisabled) chooseFiles(Array.from(event.dataTransfer.files));
            }}
          >
            {updating ? '拖入或选择一份纪要' : '拖入或选择本地纪要（支持多选）'}
            <input
              ref={fileInput}
              type="file"
              accept=".md,.txt,.docx,.pdf"
              multiple={!updating}
              disabled={drawerDisabled}
              onChange={(event) => chooseFiles(Array.from(event.target.files ?? []))}
            />
            <small>支持 DOCX、PDF（文字层）、UTF-8 MD/TXT，每份最大 2 MiB。</small>
          </label>
          {!!files.length && (
            <ul className="meeting-minute-upload-list">
              {files.map((entry) => (
                <li key={entry.id}>
                  <div>
                    <strong>{entry.file.name}</strong>
                    {entry.reason && <p role="alert">{entry.reason}</p>}
                  </div>
                  {!updating && (
                    <label className="field">
                      分场标签
                      <input
                        aria-label={`${entry.file.name} 的分场标签`}
                        value={entry.label}
                        maxLength={100}
                        disabled={drawerDisabled}
                        onChange={(event) =>
                          setFiles(
                            files.map((value) =>
                              value.id === entry.id ? { ...value, label: event.target.value } : value,
                            ),
                          )
                        }
                      />
                    </label>
                  )}
                  <button
                    className="text-button"
                    type="button"
                    disabled={drawerDisabled}
                    aria-label={`移除 ${entry.file.name}`}
                    onClick={() => setFiles(files.filter((value) => value.id !== entry.id))}
                  >
                    移除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Fragment>
      )}
      <div className="meeting-minute-actions">
        <button
          className="primary-button"
          type="button"
          disabled={drawerDisabled || !canSubmit}
          onClick={() => onSubmit()}
        >
          {updating ? '确认替换' : '添加纪要'}
        </button>
        {pendingImport && (
          <button className="text-button" type="button" disabled={drawerDisabled} onClick={onClear}>
            清空待导入内容
          </button>
        )}
      </div>
    </div>
  );
}
