/**
 * Small badge «Черга недоступна» (R1.13): shown while the queue system is silent. It is only a note:
 * the schedule and the air-raid warning are not touched by it (the alert screen is drawn over the
 * board and never renders this). The label comes from i18n (the caller passes it).
 */
export function QueueUnavailableBadge({ label }: { label: string }) {
  return (
    <p className="qdown" role="status">
      {label}
    </p>
  );
}
