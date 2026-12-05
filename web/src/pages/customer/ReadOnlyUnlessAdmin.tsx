import type { ReactNode } from 'react';
import { useIsAdmin } from '../../auth';

/** Wraps a customer tab so a standard user can read it but not change it: every field and button inside is disabled. */
export function ReadOnlyUnlessAdmin({ children }: { children: ReactNode }) {
  const isAdmin = useIsAdmin();
  if (isAdmin) return <>{children}</>;
  return <fieldset disabled aria-label="Read only" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>{children}</fieldset>;
}
