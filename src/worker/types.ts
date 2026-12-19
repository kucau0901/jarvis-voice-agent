export interface Env {
  ASSETS: Fetcher;
  CONFIG: KVNamespace;
  /**
   * The Durable Object (src/worker/state.ts): memory, the family, messages,
   * routines, jobs and the daily device counter. Optional so the Node tests,
   * which have no such thing, fall back to KV.
   */
  STATE?: DurableObjectNamespace;

  /*
   * Who a request is for (lib/context.ts). Not settings: filled in per request
   * from who signed in, never saved.
   *
   * JARVIS_PERSON is whose data it uses: "owner" for the first person (and the
   * owner key, and devices), whose memory, mail and routines are what Jarvis
   * kept before families; a member's own id otherwise.
   */
  JARVIS_PERSON?: string;
  /** Which of that person's linked Google accounts a call is for, when not their first (lib/google.ts). */
  GOOGLE_ACCOUNT?: string;
  /** The signed-in person's own id, the first person's too; absent for the owner key and devices (tools/alerts.ts). */
  JARVIS_USER?: string;
  /** The device asking, as its routines and jobs record it (lib/context.ts deviceWho); absent for a person. */
  JARVIS_DEVICE?: string;
  /** Their name, for the model to address them by. */
  JARVIS_PERSON_NAME?: string;
  /** What they like to be called, and their birthday (YYYY-MM-DD), when they said (ui/Profile.ts). */
  JARVIS_PERSON_NICKNAME?: string;
  JARVIS_PERSON_BIRTHDAY?: string;
  /** Their Home Assistant person or tracker, for "when home" (Family): whether the house's media is near them (lib/around.ts). */
  JARVIS_PERSON_PRESENCE?: string;
  /** What the family calls its assistant. */
  JARVIS_AGENT_NAME?: string;
  /** The family's shared memory book, when there is a family. */
  JARVIS_FAMILY?: string;
  /**
   * The cars this person may reach, as JSON (lib/context.ts): their own and
   * those shared with them, each with its level. TESSIE_TOKEN and TESSIE_VIN
   * are then the one used when no car is named.
   */
  JARVIS_CARS?: string;
  /** A guest's pass (lib/access.ts), as JSON: the only things in the house they may work. */
  JARVIS_PASS?: string;

  /** Minutes someone has to answer something passed on to them (lib/relays.ts). Default 60. */
  RELAY_ANSWER_MIN?: string;
  /** An OpenAI-compatible gateway instead of OpenAI itself (lib/openai-base.ts). */
  OPENAI_BASE_URL?: string;

  /**
   * OpenAI key. Worker-only — it must never be sent to the browser. Optional
   * with the owner's ChatGPT plan connected (lib/chatgpt-plan.ts); live voice
   * needs it.
   */
  OPENAI_API_KEY?: string;
  /** "0": at the ChatGPT plan's limit, stop rather than use the key (lib/openai-auth.ts). */
  CHATGPT_FALLBACK?: string;
  /** Shared secret gating every /api/* route. */
  JARVIS_SHARED_SECRET: string;
  /**
   * "1": another Jarvis has taken this one's place. It keeps everything it
   * holds and does nothing on its own clock (state.ts alarm), so it can be
   * gone back to without two of them acting for one family meanwhile.
   */
  JARVIS_STANDBY?: string;
  /** Set only while moving this Jarvis elsewhere: what the new one presents to be given everything (lib/move.ts). */
  MOVE_KEY?: string;

  /** Hermes agent (Nous Research hermes-agent api_server). */
  HERMES_BASE_URL?: string;
  HERMES_API_KEY?: string;
  /** Model name the Hermes api_server expects; defaults to "hermes". */
  HERMES_MODEL?: string;

  /** Where a browser Jarvis may drive answers: Chrome's debugging address, by IP address or localhost (lib/browser.ts). */
  BROWSER_URL?: string;

  /** The workshop's door, and the token shared with it: where a job runs code and makes files (lib/workshop.ts). */
  WORKSHOP_URL?: string;
  WORKSHOP_TOKEN?: string;
  /** The owner's GitHub, for what a job that builds proposes (lib/github.ts): a token, and the repositories it may be used for. */
  GITHUB_PULL_TOKEN?: string;
  GITHUB_REPOS?: string;

  /**
   * Backend model that routes delegations. The settings panel overrides this,
   * and it overrides the default in lib/router-model.ts. Kept as the way to set
   * a model the settings probe would refuse.
   */
  ROUTER_MODEL?: string;

  /** Set to "1" to withhold web search from the router. */
  DISABLE_WEB_SEARCH?: string;
  /** "1" lets the owner's own question in the app, out of steps, be handed to a read-only background job (routes/delegate.ts, lib/router.ts handOff). Default off. */
  JOB_HANDOFF?: string;

  /**
   * Home Assistant long-lived access token, used for REST calls: the camera
   * tools and the Assist fast path (lib/assist.ts).
   */
  HA_TOKEN?: string;
  /** Home Assistant origin, for the camera proxy and the Assist fast path. */
  HA_BASE_URL?: string;
  /** The GPT-Live model a Live session runs on (routes/session.ts); gpt-live-1.2 if unset. */
  LIVE_MODEL?: string;
  /** The model research jobs run on (lib/jobs.ts); GPT-6 Sol if unset. */
  RESEARCH_MODEL?: string;
  /** Research jobs allowed a month; "0" switches them off. Default 10. */
  RESEARCH_MONTHLY_LIMIT?: string;
  /** A month's budget in US dollars (lib/usage.ts): told at 80% and at 100%; unset for none. */
  USAGE_BUDGET?: string;
  /** How long the router thinks on a question someone is waiting on (lib/router-model.ts effortFor). */
  ROUTER_EFFORT?: string;
  /** Where to look for new releases: owner/name on GitHub, "off", or empty for this project's own. */
  UPDATE_REPO?: string;
  /** "0" stops house requests trying Home Assistant's Assist before the router. */
  HA_ASSIST?: string;
  /** Language Assist is asked in. Defaults to "en". */
  HA_ASSIST_LANGUAGE?: string;
  /** Watching the house (lib/house.ts): off, unusual or every. */
  HOUSE_WATCH?: string;

  /** HA MCP endpoint. Held as a secret because the webhook URL IS the credential. */
  HA_MCP_URL?: string;

  /** Tessie personal access token, from dash.tessie.com/settings/api. */
  TESSIE_TOKEN?: string;
  /** Discovered once from GET /vehicles; not a secret. */
  TESSIE_VIN?: string;

  /** Google Maps key, used server-side. Must NOT be referrer-restricted: a
   *  Worker sends no referrer, so such a restriction would break it. */
  GOOGLE_MAPS_API_KEY?: string;

  /**
   * Separate key for the interactive embed, which runs in the browser.
   * Restrict this one BY REFERRER to the app's own hostname, and to the Maps
   * Embed API only. It is delivered over the authenticated stream rather than
   * baked into the bundle, so it never reaches a browser without the shared
   * secret — but assume it is public and restrict it accordingly.
   */
  GOOGLE_MAPS_EMBED_KEY?: string;

  /**
   * Spotify app credentials from developer.spotify.com/dashboard.
   * The refresh token is NOT here: it is obtained at runtime by the OAuth
   * callback and kept in KV, because nobody can type it in ahead of time.
   */
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;

  /**
   * Google OAuth client for Gmail, from console.cloud.google.com → Credentials
   * → OAuth client ID → **Web application**. As with Spotify, the refresh token
   * is not here; the callback writes it to KV.
   *
   * The consent screen MUST be published to "In production". Left in "Testing",
   * Google expires every refresh token after exactly 7 days and Gmail dies
   * weekly with `invalid_grant`. Publishing is self-service and does not
   * require passing verification review.
   */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** "1": mail is only drafted, sent by the person's tap (lib/mail-draft.ts). */
  MAIL_DRAFT_FIRST?: string;
  /** A line under every email Jarvis writes. */
  MAIL_FOOTER?: string;
  /** "0": no cards from anyone's mail (lib/mail-tasks.ts); on otherwise. */
  MAIL_TASKS?: string;

  /**
   * Origins allowed to call the API from a browser, comma-separated and matched
   * exactly. Only needed for a browser-based client on a different origin — a
   * native client or a microcontroller never involves CORS at all.
   */
  JARVIS_ALLOWED_ORIGINS?: string;

  /** Cloudflare's own rate limiter, keyed per device. Optional: absent means off. */
  DEVICE_LIMIT?: RateLimit;
  /** Requests per device per day. Defaults to 500. */
  DEVICE_DAILY_LIMIT?: string;

  /** Cloudflare Access service token fronting Hermes. */
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;

  /*
   * Even Realities G2 glasses (POST /api/v1/chat/completions). All optional.
   */
  /** Characters the glasses show before their renderer gives up. Defaults to 350. */
  G2_CHAR_BUDGET?: string;
  /** Seconds to wait for an answer. The Even app hangs up at 300. Defaults to 240. */
  G2_WAIT_S?: string;
  /** How far back the glasses look after a pause: today (from 4am, the default), 1 hour, 24 hours or off. */
  G2_EARLIER?: string;
  /** Old name of HA_ASSIST, still read. */
  G2_FASTPATH?: string;
  /** Old name of HA_ASSIST_LANGUAGE, still read. */
  G2_HA_LANGUAGE?: string;

  /*
   * Where the user is. Set in the settings panel; see lib/settings.ts and
   * lib/locale.ts. Until September 2026 all four were hard-coded to Malaysia.
   */
  /** IANA time zone. Defaults to UTC. */
  TIMEZONE?: string;
  /** ISO 3166 alpha-2. Biases directions and geocoding when set. */
  COUNTRY?: string;
  /** BCP 47 language tag. Defaults to "en". */
  LOCALE?: string;
  /** "metric" or "imperial". Defaults to metric. */
  UNITS?: string;

  /**
   * The https address people use to reach Jarvis, when it differs from what
   * the server sees — behind a reverse proxy, e.g. in Docker. Used for OAuth
   * redirects (lib/http.ts publicOrigin).
   */
  PUBLIC_URL?: string;

  /*
   * Alerts: how Jarvis reaches you when it speaks first (lib/alerts.ts). An
   * open screen and browser notifications need none of these; each of the
   * rest adds one more way through.
   */
  /** Channels to try, in order, comma-separated. Defaults to all of them. */
  ALERT_ORDER?: string;
  /** From @BotFather. */
  TELEGRAM_BOT_TOKEN?: string;
  /** Who the bot writes to: your own chat id, or a group's. */
  TELEGRAM_CHAT_ID?: string;
  /** "1": messages to the bot are answered (routes/telegram.ts). */
  TELEGRAM_ASK?: string;
  /** An ntfy topic's full address. On a public server the topic name is the only secret. */
  NTFY_URL?: string;
  /** For a topic that needs one. */
  NTFY_TOKEN?: string;
  /** Receives every alert as a JSON POST. May carry a credential in its path, so secret. */
  ALERT_WEBHOOK_URL?: string;
  /** Signs each POST: X-Jarvis-Signature: sha256=HMAC(secret, body). */
  ALERT_WEBHOOK_SECRET?: string;
  /** A Home Assistant notify service, without "notify.": e.g. mobile_app_pixel_9. */
  HA_NOTIFY_SERVICE?: string;
  /** "1": ask the Android Companion app to read alerts aloud. */
  HA_NOTIFY_SPEAK?: string;

  /*
   * Push-to-talk (lib/speech.ts): hearing and speaking one question at a
   * time, without GPT-Live. All optional; OpenAI is the default for both.
   */
  /** "openai", "workers-ai" or "browser". */
  VOICE_STT?: string;
  /** "openai", "workers-ai" or "browser". */
  VOICE_TTS?: string;
  /** An OpenAI voice: cedar, marin, alloy… */
  VOICE_TTS_VOICE?: string;
  /** How the voice should sound, for gpt-4o-mini-tts. */
  VOICE_STYLE?: string;
  /**
   * Cameras by snapshot address, for anyone without Home Assistant (or for
   * cameras it does not have): "Front gate = https://…/snap.jpg; Driveway = …".
   * Secret: an address often carries the camera's password.
   */
  CAMERAS?: string;
  /** Workers AI, for the cheapest hearing and speaking. Cloudflare only; add "ai": {"binding": "AI"}. */
  AI?: { run(model: string, input: unknown): Promise<unknown> };
}
