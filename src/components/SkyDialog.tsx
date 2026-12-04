import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  closeLabel?: string;
}

export function SkyDialog({ title, onClose, children, footer, className = '', closeLabel = 'Close' }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const pressedBackdrop = useRef(false);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      className={`sky-dialog ${className}`}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onPointerDown={(event) => { pressedBackdrop.current = event.target === event.currentTarget; }}
      onClick={(event) => { if (pressedBackdrop.current && event.target === event.currentTarget) onClose(); }}
    >
      <header className="sky-dialog-header">
        <h2 id={headingId}>{title}</h2>
        <button type="button" className="sky-icon-button" onClick={onClose} aria-label={closeLabel} autoFocus>
          <X size={19} aria-hidden="true" />
        </button>
      </header>
      <div className="sky-dialog-body">{children}</div>
      {footer && <div className="sky-dialog-footer">{footer}</div>}
    </dialog>
  );
}
