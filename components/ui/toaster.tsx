'use client';

import { useToast } from '@/hooks/use-toast';
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from '@/components/ui/toast';

type Position = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
type ToasterProps = { position?: Position };

const positionClasses: Record<Position, string> = {
  'top-left':    'fixed top-4 left-4',
  'top-right':   'fixed top-4 right-4',
  'bottom-left': 'fixed bottom-4 left-4',
  'bottom-right':'fixed bottom-4 right-4',
};

export function Toaster({ position = 'top-right' }: ToasterProps) {
  const { toasts, dismiss } = useToast();

  return (
      <ToastProvider>
        {toasts.map(({ id, title, description, action, ...props }) => {
          return (
              <Toast
                  key={id}
                  {...props}
                  onClick={() => dismiss(id)}
                  className="cursor-pointer"
              >
                <div className="grid gap-2">
                  {title && (
                      <ToastTitle className="text-lg">
                        {title}
                      </ToastTitle>
                  )}
                  {description && (
                      <ToastDescription className="text-base">
                        {description}
                      </ToastDescription>
                  )}
                </div>
                {action}
                <ToastClose />
              </Toast>
          );
        })}

        <ToastViewport className={`${positionClasses[position]} p-4`} />
      </ToastProvider>
  );
}
