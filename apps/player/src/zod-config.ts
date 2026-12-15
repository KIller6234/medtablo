// Imported FIRST by main.tsx: zod decides at schema construction whether it may compile validators with
// `new Function`; a strict CSP reports that probe as a violation even though it is caught (R1.4e, R1.4f).
// `jitless` skips it, so it must be set before any module that builds a schema (App, @medtablo/shared).
import { z } from 'zod';

z.config({ jitless: true });
