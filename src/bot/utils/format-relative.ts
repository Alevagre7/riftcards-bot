/** Format an ISO timestamp relative to `now`, clamping clock skew to 0s. */
export function formatRelative(
  iso: string | null,
  now: Date = new Date(),
  emptyLabel = '—',
): string {
  if (!iso) return emptyLabel;
  const parsed = new Date(iso).getTime();
  if (!Number.isFinite(parsed)) return emptyLabel;
  const diffSec = Math.max(0, Math.floor((now.getTime() - parsed) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}
