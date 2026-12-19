// The real Public Suffix List for the embed rules (ADR 0029): server and admin only. The board does not
// import this file (the list is ~110 KB gzip); it uses `APPROX_RULES` of embed.ts, which only denies more.
import { getDomain, parse } from 'tldts';
import type { DomainRules } from './embed.js';

export const PSL_RULES: DomainRules = {
  // ICANN suffixes only: `x.github.io` makes `github.io` "ours", the broader (safer) reading.
  registrable: (host) => getDomain(host),
  // Private suffixes count too: `*.github.io` would let in every user page of that service.
  isPublicSuffix: (host) => parse(host, { allowPrivateDomains: true }).domain === null,
};
