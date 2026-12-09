// IANA timezone name → ISO-3166-1 alpha-2 country code, for the region
// auto-detect on first MediaDetails open. The timezone comes from the OS, not
// the IP, so a VPN does not fool it. Covers the most populated zones; an
// unknown one returns null and the user's region stays as it is.
//
// Old and new names are both mapped (Europe/Kiev and Europe/Kyiv,
// Asia/Calcutta and Asia/Kolkata): browsers update tzdata at their own pace.
// UTC, GMT and Etc/* zones are left out - they bind to no country.

const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  // ── Europe ──
  'Europe/Kiev':       'UA',
  'Europe/Kyiv':       'UA',
  'Europe/London':     'GB',
  'Europe/Berlin':     'DE',
  'Europe/Paris':      'FR',
  'Europe/Madrid':     'ES',
  'Europe/Rome':       'IT',
  'Europe/Amsterdam':  'NL',
  'Europe/Brussels':   'BE',
  'Europe/Vienna':     'AT',
  'Europe/Warsaw':     'PL',
  'Europe/Prague':     'CZ',
  'Europe/Budapest':   'HU',
  'Europe/Bucharest':  'RO',
  'Europe/Sofia':      'BG',
  'Europe/Athens':     'GR',
  'Europe/Stockholm':  'SE',
  'Europe/Oslo':       'NO',
  'Europe/Copenhagen': 'DK',
  'Europe/Helsinki':   'FI',
  'Europe/Dublin':     'IE',
  'Europe/Lisbon':     'PT',
  'Europe/Zurich':     'CH',
  'Europe/Istanbul':   'TR',
  'Europe/Moscow':     'RU',
  'Europe/Vilnius':    'LT',
  'Europe/Riga':       'LV',
  'Europe/Tallinn':    'EE',
  'Europe/Minsk':      'BY',
  'Europe/Belgrade':   'RS',
  'Europe/Zagreb':     'HR',
  'Europe/Ljubljana':  'SI',
  'Europe/Bratislava': 'SK',

  // ── North America ──
  'America/New_York':    'US',
  'America/Chicago':     'US',
  'America/Denver':      'US',
  'America/Los_Angeles': 'US',
  'America/Phoenix':     'US',
  'America/Anchorage':   'US',
  'America/Detroit':     'US',
  'America/Honolulu':    'US',
  'America/Indiana/Indianapolis': 'US',
  'America/Toronto':     'CA',
  'America/Vancouver':   'CA',
  'America/Montreal':    'CA',
  'America/Edmonton':    'CA',
  'America/Halifax':     'CA',
  'America/Winnipeg':    'CA',
  'America/Mexico_City': 'MX',
  'America/Tijuana':     'MX',
  'America/Monterrey':   'MX',

  // ── South America ──
  'America/Sao_Paulo':              'BR',
  'America/Argentina/Buenos_Aires': 'AR',
  'America/Buenos_Aires':           'AR',
  'America/Bogota':                 'CO',
  'America/Lima':                   'PE',
  'America/Santiago':               'CL',
  'America/Caracas':                'VE',
  'America/Montevideo':             'UY',

  // ── Asia ──
  'Asia/Tokyo':        'JP',
  'Asia/Shanghai':     'CN',
  'Asia/Beijing':      'CN',
  'Asia/Hong_Kong':    'HK',
  'Asia/Taipei':       'TW',
  'Asia/Seoul':        'KR',
  'Asia/Singapore':    'SG',
  'Asia/Kuala_Lumpur': 'MY',
  'Asia/Bangkok':      'TH',
  'Asia/Manila':       'PH',
  'Asia/Jakarta':      'ID',
  'Asia/Ho_Chi_Minh':  'VN',
  'Asia/Saigon':       'VN',
  'Asia/Kolkata':      'IN',
  'Asia/Calcutta':     'IN',
  'Asia/Karachi':      'PK',
  'Asia/Dhaka':        'BD',
  'Asia/Dubai':        'AE',
  'Asia/Riyadh':       'SA',
  'Asia/Tel_Aviv':     'IL',
  'Asia/Jerusalem':    'IL',
  'Asia/Tehran':       'IR',

  // ── Africa ──
  'Africa/Cairo':        'EG',
  'Africa/Lagos':        'NG',
  'Africa/Johannesburg': 'ZA',
  'Africa/Nairobi':      'KE',
  'Africa/Casablanca':   'MA',

  // ── Oceania ──
  'Australia/Sydney':    'AU',
  'Australia/Melbourne': 'AU',
  'Australia/Brisbane':  'AU',
  'Australia/Perth':     'AU',
  'Australia/Adelaide':  'AU',
  'Pacific/Auckland':    'NZ',
};

export function timezoneToCountry(tz: string | null | undefined): string | null {
  if (!tz) return null;
  return TIMEZONE_TO_COUNTRY[tz] ?? null;
}

// Browser-only: read the user's IANA timezone via Intl. Returns null in SSR
// or environments where Intl is unavailable.
export function detectBrowserTimezone(): string | null {
  if (typeof Intl === 'undefined') return null;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
}

export function detectBrowserRegion(): string | null {
  return timezoneToCountry(detectBrowserTimezone());
}
