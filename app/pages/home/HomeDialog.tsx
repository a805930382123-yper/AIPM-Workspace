import { useEffect, useId, useRef, type ReactNode } from 'react';

export function HomeDialog({
  title,
  children,
  footer,
  onClose,
  closingDisabled,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  closingDisabled?: boolean;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialogRef.current!;
    const opener = document.activeElement;
    node.showModal();
    return () => {
      node.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className={'home-planner-dialog' + (footer ? ' has-footer' : '')}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!closingDisabled) onClose();
      }}
    >
      <header className="home-planner-dialog-heading">
        <h2 id={id}>{title}</h2>
        <button type="button" className="secondary-button" onClick={onClose} disabled={closingDisabled}>
          关闭
        </button>
      </header>
      <div className="home-planner-dialog-body">{children}</div>
      {footer && <footer className="home-planner-dialog-footer">{footer}</footer>}
    </dialog>
  );
}
