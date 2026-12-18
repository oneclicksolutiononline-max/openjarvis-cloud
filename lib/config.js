// Central configuration. Everything tunable lives in environment variables so
// limits and models can be changed in Vercel without a code change.

const num = (name, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
};
const str = (name, fallback = '') => (process.env[name] || '').trim() || fallback;

// USD per million tokens. Override with JARVIS_PRICES (JSON) when prices change.
const DEFAULT_PRICES = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  default: { in: 4, out: 20, cacheRead: 0.4, cacheWrite: 5 }
};

export function config() {
  let prices = DEFAULT_PRICES;
  try { if (process.env.JARVIS_PRICES) prices = { ...DEFAULT_PRICES, ...JSON.parse(process.env.JARVIS_PRICES) }; } catch { /* keep defaults */ }
  return {
    anthropicKey: str('ANTHROPIC_API_KEY'),
    models: {
      main: str('JARVIS_MODEL_MAIN', str('CLAUDE_MODEL', 'claude-sonnet-5-5')),
      fast: str('JARVIS_MODEL_FAST', 'claude-haiku-5-5'),
      deep: str('JARVIS_MODEL_DEEP', 'claude-opus-5-5')
    },
    limits: {
      monthlyUsd: num('JARVIS_MONTHLY_USD', 60, 0, 100000),
      dailyUsd: num('JARVIS_DAILY_USD', 3, 0, 100000),
      searchMax: num('JARVIS_SEARCH_MAX', 5, 0, 50),
      deepSearchMax: num('JARVIS_DEEP_SEARCH_MAX', 25, 1, 100),
      ttsMonthlyChars: num('JARVIS_TTS_MONTHLY_CHARS', 30000, 0, 100000000),
      turnSeconds: num('JARVIS_TURN_SECONDS', 240, 10, 280)
    },
    prices,
    searchUsdEach: num('JARVIS_SEARCH_USD_EACH', 0.01, 0, 10),
    webSearchType: str('JARVIS_WEB_SEARCH_TYPE', 'web_search_20250305'),
    databaseUrl: str('DATABASE_URL', str('POSTGRES_URL')),
    // LISTEN/NOTIFY needs a direct (non-pooled) connection; Neon gives both URLs.
    databaseDirectUrl: str('DATABASE_URL_DIRECT', str('DATABASE_URL_UNPOOLED')),
    authMode: str('JARVIS_AUTH_MODE'),
    onVercel: process.env.VERCEL === '1',
    eleven: {
      key: str('ELEVENLABS_API_KEY'),
      // One voice per language; Marathi is the default for anything else.
      voices: {
        mr: str('ELEVENLABS_VOICE_ID_MR', str('ELEVENLABS_VOICE_ID')),
        hi: str('ELEVENLABS_VOICE_ID_HI'),
        en: str('ELEVENLABS_VOICE_ID_EN')
      },
      ttsModel: str('ELEVENLABS_TTS_MODEL', 'eleven_v4_turbo'),
      sttModel: str('ELEVENLABS_STT_MODEL', 'scribe_v3_live')
    },
    integrations: {
      githubToken: str('GITHUB_TOKEN'),
      vercelToken: str('VERCEL_API_TOKEN'),
      vercelTeam: str('VERCEL_TEAM_ID'),
      cloudflareToken: str('CLOUDFLARE_API_TOKEN'),
      supabaseToken: str('SUPABASE_ACCESS_TOKEN'),
      erpBaseUrl: str('LION_ERP_BASE_URL').replace(/\/+$/, ''),
      erpToken: str('LION_ERP_TOKEN')
    },
    ownerName: str('JARVIS_OWNER_NAME')
  };
}

// Picks the voice for a reply language. Falls back to the Marathi voice, then
// to whichever voice is configured.
export function voiceFor(lang, voices) {
  return voices[lang] || voices.mr || voices.hi || voices.en || '';
}
