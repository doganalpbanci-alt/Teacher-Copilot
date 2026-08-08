/**
 * config.js
 * ---------------------------------------------------------------------------
 * Uygulamanın TEK ortam değişkeni okuma noktası.
 *
 * Güvenlik kuralları:
 *  - Gerçek GİZLİ anahtarlar (OPENAI_API_KEY, Supabase service_role key)
 *    ASLA bu dosyaya veya başka bir dosyaya hardcoded yazılmaz - service_role
 *    RLS'yi bypass eder ve yalnızca sunucu tarafında kalmalıdır.
 *  - Supabase URL + anon/publishable key BUNUN DIŞINDADIR: Supabase'in kendi
 *    güvenlik modelinde bu ikili PUBLIC olacak şekilde tasarlanmıştır (erişim
 *    kontrolü anahtarın gizliliğiyle değil, veritabanındaki Row Level
 *    Security politikalarıyla sağlanır) - GitHub Pages gibi statik bir
 *    ortamda zaten derlenmiş JS paketine gömülecekleri için burada varsayılan
 *    değer olarak tutulmaları ek bir risk oluşturmaz. Değerler önce `.env`
 *    (yerel geliştirme, .gitignore'da) veya CI ortam değişkenlerinden okunur;
 *    hiçbiri yoksa aşağıdaki varsayılana düşülür.
 *  - Tarayıcıya yalnızca `VITE_` önekli, public olması sakıncasız değerler
 *    açılır. OPENAI_API_KEY gibi gizli anahtarlar burada OKUNMAZ; onlar
 *    kullanıcının kendi tarayıcısında BYOK ile (bkz. apiKeyStore.js) tutulur.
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

/**
 * Varsayılan Supabase projesi (bkz. yukarıdaki güvenlik notu - bu ikili
 * public olacak şekilde tasarlanmıştır, erişim kontrolü RLS ile sağlanır).
 * `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` env değişkenleriyle her
 * zaman başka bir projeye geçirilebilir.
 */
const DEFAULT_SUPABASE_URL = 'https://evnxzhommyhglccymevh.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_MQkZ7AMTwXpp7afIgltEig_h_pFIqIZ';

/** Uygulama genelinde kullanılan yapılandırma objesi. */
export const config = Object.freeze({
  supabase: {
    url: readEnv('VITE_SUPABASE_URL', DEFAULT_SUPABASE_URL),
    anonKey: readEnv('VITE_SUPABASE_ANON_KEY', DEFAULT_SUPABASE_ANON_KEY),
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
