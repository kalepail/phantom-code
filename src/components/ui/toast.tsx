import { useState, useCallback, useEffect, createContext, useContext } from "react";
import { cn } from "@/lib/utils";

type ToastVariant = "default" | "error";

interface Toast {
  id: number;
  message: string;
  variant: ToastVariant;
  duration: number;
}

interface ToastContextValue {
  showToast: (message: string, options?: { variant?: ToastVariant; duration?: number }) => void;
}

const ToastContext = createContext<ToastContextValue>({
  showToast: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const showToast = useCallback(
    (message: string, options?: { variant?: ToastVariant; duration?: number }) => {
      const id = Date.now() + Math.random();
      const variant = options?.variant ?? "default";
      const duration = options?.duration ?? (variant === "error" ? 4000 : 2500);
      setToasts((prev) => [...prev, { id, message, variant, duration }]);
    },
    [],
  );

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div className="fixed bottom-24 left-1/2 z-50 flex flex-col items-center gap-2 -translate-x-1/2">
        {toasts.map((toast) => (
          <ToastItem
            key={toast.id}
            message={toast.message}
            variant={toast.variant}
            duration={toast.duration}
            onDone={() => removeToast(toast.id)}
          />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({
  message,
  variant = "default",
  duration = 2500,
  onDone,
}: {
  message: string;
  variant?: ToastVariant;
  duration?: number;
  onDone: () => void;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
    const timer = setTimeout(() => {
      setVisible(false);
      setTimeout(onDone, 300);
    }, duration);
    return () => clearTimeout(timer);
  }, [onDone, duration]);

  return (
    <div
      className={cn(
        "max-w-[90vw] rounded-xl px-4 py-2.5 font-mono text-sm text-center transition-all duration-300 shadow-lg",
        variant === "error"
          ? "bg-danger/15 border border-danger/40 text-danger"
          : "bg-surface border border-border text-foreground",
        visible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-5",
      )}
    >
      {message}
    </div>
  );
}
