import { useAuth } from '../context/AuthContext';
import { leaveImpersonation } from '../services/api';
import { backToOwner, impersonationOwner, isImpersonating } from '@/lib/impersonation';

/** Shown while an admin acts as someone else: back to their own account, or end the impersonation. */
export function ImpersonationBanner() {
  const { user } = useAuth();
  if (!user || !isImpersonating()) return null;
  const owner = impersonationOwner();
  return (
    <div className="bg-warning-soft text-warning text-xs px-3 py-1.5 flex items-center gap-3" data-testid="imp-banner">
      <span className="truncate">{owner?.name ? `${owner.name}, you` : 'You'} are acting as <strong>{user.first_name} {user.last_name}</strong></span>
      <button type="button" className="ml-auto underline shrink-0" data-testid="imp-banner-back" onClick={backToOwner}>Back to me</button>
      <button type="button" className="underline shrink-0 text-danger" data-testid="imp-banner-end" onClick={() => void leaveImpersonation(true)}>End impersonation</button>
    </div>
  );
}
