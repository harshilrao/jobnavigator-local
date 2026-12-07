import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function WorkspaceDialog({ titleId, onDismiss, wide, children }: {
  titleId: string;
  onDismiss: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} className={`workspace-dialog${wide ? ' workspace-dialog-wide' : ''}`}
      onCancel={event => { event.preventDefault(); onDismiss(); }}
      onClick={event => { if (event.target === event.currentTarget) onDismiss(); }}>
      {children}
    </dialog>
  );
}
