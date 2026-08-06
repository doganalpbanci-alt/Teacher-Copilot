/**
 * config.js
 * ---------------------------------------------------------------------------
 * Uygulamanın TEK ortam değişkeni okuma noktası.
 *
 * Güvenlik kuralları:
 *  - Hiçbir anahtar bu dosyaya (veya başka bir dosyaya) hardcoded yazılmaz.
 *  - Değerler `.env` dosyasından okunur; `.env` .gitignore ile korunur.
 *  - Tarayıcıya yalnızca `VITE_` önekli, public olması sakıncasız değerler
 *    açılır. OPENAI_API_KEY gibi gizli anahtarlar burada OKUNMAZ; onlar
 *    sunucu tarafında (Supabase Edge Function / backend) kalır.
 */

/**
 * Ortam değişkenini birden fazla kaynaktan sırayla dener:
 *   1. import.meta.env  -> Vite (npm run dev / build)
 *   2. window.__ENV__   -> Build gerektirmeyen kullanım (public/env.js, gitignore'da)
 *   3. process.env      -> Node.js script / SSR bağlamı
 *
 * @param {string} key          Değişken adı (örn: 'VITE_SUPABASE_URL')
 * @param {string} [fallback]   Bulunamazsa dönecek varsayılan
 * @returns {string}
 */
function readEnv(key, fallback = '') {
  // 1) Vite
  try {
    const viteEnv = import.meta.env;
    if (viteEnv && viteEnv[key] != null && viteEnv[key] !== '') {
      return String(viteEnv[key]);
    }
  } catch {
    /* import.meta desteklenmiyorsa sessizce geç */
  }

  // 2) Runtime enjeksiyonu (bkz. public/env.example.js)
  if (typeof globalThis !== 'undefined' && globalThis.__ENV__) {
    const value = globalThis.__ENV__[key];
    if (value != null && value !== '') return String(value);
  }

  // 3) Node.js
  if (typeof process !== 'undefined' && process.env && process.env[key]) {
    return String(process.env[key]);
  }

  return fallback;
}

/** Uygulama genelinde kullanılan yapılandırma objesi. */
export const config = Object.freeze({
  supabase: {
    url: readEnv('VITE_SUPABASE_URL'),
    anonKey: readEnv('VITE_SUPABASE_ANON_KEY'),
    storageBucket: readEnv('VITE_STORAGE_BUCKET', 'meb-books'),
  },
  app: {
    name: 'AI Lesson Studio & Copilot',
    defaultLessonDuration: Number(readEnv('VITE_DEFAULT_LESSON_DURATION', '40')),
    hubBaseUrl: readEnv('VITE_HUB_BASE_URL', ''),
  },
});

/**
 * Supabase yapılandırması eksiksiz mi?
 * Eksikse uygulama "demo mod"da (yerel bellek) çalışmaya devam eder.
 * @returns {boolean}
 */
export function isSupabaseConfigured() {
  return Boolean(config.supabase.url && config.supabase.anonKey);
}

/**
 * Eksik olan zorunlu değişkenlerin listesi - UI'da uyarı göstermek için.
 * @returns {string[]}
 */
export function missingEnvKeys() {
  const missing = [];
  if (!config.supabase.url) missing.push('VITE_SUPABASE_URL');
  if (!config.supabase.anonKey) missing.push('VITE_SUPABASE_ANON_KEY');
  return missing;
}
