import os from 'node:os';
import path from 'node:path';

export const DOMAIN = process.env.ORANZE_DOMAIN?.trim() || 'shopee.co.id';

export const BASE_URL = `https://${DOMAIN}`;

// Shopee tailors its web app to the visitor's region, so the browser's locale and
// timezone must match the domain we're browsing, because a Malaysian store opened with an
// id-ID/Asia/Jakarta browser is an inconsistency the anti-bot gate can notice.
// Keyed by domain suffix; `ORANZE_LOCALE` / `ORANZE_TIMEZONE` override either one.
// `currency` is here because Shopee's newer search cards omit any per-item
// currency field (the old `item_basic.currency`), so the region is the only
// thing left to infer it from.
interface Region {
  locale: string;
  timezone: string;
  currency: string;
}

const REGION_DEFAULTS: Record<string, Region> = {
  '.id': { locale: 'id-ID', timezone: 'Asia/Jakarta', currency: 'IDR' },
  '.my': { locale: 'en-MY', timezone: 'Asia/Kuala_Lumpur', currency: 'MYR' },
  '.sg': { locale: 'en-SG', timezone: 'Asia/Singapore', currency: 'SGD' },
  '.tw': { locale: 'zh-TW', timezone: 'Asia/Taipei', currency: 'TWD' },
  '.th': { locale: 'th-TH', timezone: 'Asia/Bangkok', currency: 'THB' },
  '.vn': { locale: 'vi-VN', timezone: 'Asia/Ho_Chi_Minh', currency: 'VND' },
  '.ph': { locale: 'en-PH', timezone: 'Asia/Manila', currency: 'PHP' },
  '.br': { locale: 'pt-BR', timezone: 'America/Sao_Paulo', currency: 'BRL' },
};

/** The region for a supported Shopee domain suffix. Anything else is rejected. */
export function regionFor(domain: string): Region {
  const suffix = Object.keys(REGION_DEFAULTS).find((s) => domain.endsWith(s));
  if (!suffix) {
    throw new Error(
      `Unsupported ORANZE_DOMAIN "${domain}". Supported domains end in ` +
        `${Object.keys(REGION_DEFAULTS).join(', ')} (e.g. shopee.co.id).`,
    );
  }
  return REGION_DEFAULTS[suffix];
}

/** `raw` canonicalised, or `fallback` when unset. An invalid tag throws: it would make every number format throw later anyway. */
export function localeFrom(raw: string | undefined, fallback: string): string {
  if (!raw?.trim()) return fallback;
  try {
    return Intl.getCanonicalLocales(raw.trim())[0] ?? fallback;
  } catch {
    throw new Error(
      `ORANZE_LOCALE "${raw}" is not a valid locale tag (write it like ${fallback}).`,
    );
  }
}

function timezoneFrom(raw: string | undefined, fallback: string): string {
  const tz = raw?.trim() || fallback;
  try {
    Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    throw new Error(`ORANZE_TIMEZONE "${tz}" is not a valid timezone (write it like ${fallback}).`);
  }
}

const region = regionFor(DOMAIN);

export const LOCALE = localeFrom(process.env.ORANZE_LOCALE, region.locale);

export const TIMEZONE = timezoneFrom(process.env.ORANZE_TIMEZONE, region.timezone);

export const CURRENCY = region.currency;

export const PROFILE_DIR =
  process.env.ORANZE_PROFILE_DIR || path.join(os.homedir(), '.oranze', 'firefox-profile');

// The browser always runs on Camoucat's virtual display: a headed browser
// inside its own Xvfb display with no physical window and no plain-headless
// detection tell. There is no mode to switch and no fallback: if Xvfb is
// missing, `doctor` says to install it and the launch fails loudly.

// Verbose logging is opt-in: only an explicit "true" enables it, so an unset,
// empty or malformed DEBUG leaves it off. Resolved once, and exported so every
// caller shares one definition of "is debugging on" rather than re-reading env.
export const DEBUG = process.env.DEBUG === 'true';

export function debug(msg: string): void {
  if (DEBUG) process.stderr.write(`[oranze] ${msg}\n`);
}

// No user_agent/viewport overrides: Camoucat draws a coherent fingerprint
// (UA, screen, GPU, fonts, voices) per launch, and a hand-set value would
// contradict it. The rest of the fully-featured preset is Camoucat's own
// defaults, deliberately left alone: the bundled uBlock addon, WebRTC IP
// spoofing, host media features, and the managed pinned browser build.
// `geoip: false` keeps locale/timezone pinned to the Shopee region above
// instead of deriving them from this host's public IP.
// `canvas_noise: false` keeps stock canvas/WebGL readback: the auto-cover
// (random readback data whenever the drawn identity claims another OS/GPU)
// only earns a LeakWarning on every launch, and the virtual-display browser
// presents this machine's real canvas regardless.
export function camoOptions(headless: 'virtual' | false) {
  return {
    persistent_context: true as const,
    user_data_dir: PROFILE_DIR,
    headless,
    locale: LOCALE,
    timezoneId: TIMEZONE,
    humanize: true,
    geoip: false,
    canvas_noise: false,
  };
}
