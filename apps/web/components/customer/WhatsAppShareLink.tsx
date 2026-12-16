"use client";

import type { ReactNode } from "react";
import { whatsAppShareUrl } from "../../lib/share";

export function WhatsAppShareLink({
  message,
  className,
  children,
  testId,
}: {
  message: string;
  className?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <a
      href={whatsAppShareUrl(message)}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      data-testid={testId}
    >
      {children}
    </a>
  );
}
