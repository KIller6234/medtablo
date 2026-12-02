/**
 * Cloudflare's egress IP ranges (IPv4 + IPv6), the authoritative list from
 * https://www.cloudflare.com/ips-v4 and /ips-v6 (compared with the live lists on 2026-12-02; the page date is not asserted here).
 *
 * These are used ONLY to decide whether the socket peer of an incoming request is Cloudflare,
 * so the `CF-Connecting-IP` header is trusted. The list is public, not a secret. Cloudflare
 * changes it occasionally: re-fetch https://www.cloudflare.com/ips/ and refresh both copies
 * here and in the deploy firewall list (see deploy/cloudflare.md, "Оновлення списку").
 */
export const CLOUDFLARE_CIDRS: readonly string[] = [
  // IPv4
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '108.162.192.0/18',
  '131.0.72.0/22',
  '141.101.64.0/18',
  '162.158.0.0/15',
  '172.64.0.0/13',
  '173.245.48.0/20',
  '188.114.96.0/20',
  '190.93.240.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  // IPv6
  '2400:cb00::/32',
  '2405:8100::/32',
  '2405:b500::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
] as const;

/** When this copy of the list was fetched. Keep in sync with deploy/cloudflare.md. */
export const CLOUDFLARE_LIST_REVISION = '2026-12-02 (compared with the live cloudflare.com lists)';
