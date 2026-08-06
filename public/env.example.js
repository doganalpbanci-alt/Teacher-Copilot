/**
 * env.example.js
 * ---------------------------------------------------------------------------
 * Build adımı OLMADAN (npm gerektirmeden) çalıştırmak isteyenler için
 * runtime ortam enjeksiyonu örneği.
 *
 * Kullanım:
 *   1. cp public/env.example.js public/env.js
 *   2. Değerleri doldurun.
 *   3. index.html içinde, app.js'ten ÖNCE ekleyin:
 *      <script src="/env.js"></script>
 *
 * DİKKAT: `public/env.js` .gitignore ile korunmaktadır - ASLA commit etmeyin.
 * Buraya yalnızca tarayıcıya açılması sakıncasız değerler yazın
 * (OPENAI_API_KEY gibi gizli anahtarlar BURAYA YAZILMAZ).
 */
window.__ENV__ = {
  VITE_SUPABASE_URL: '',
  VITE_SUPABASE_ANON_KEY: '',
  VITE_STORAGE_BUCKET: 'meb-books',
  VITE_DEFAULT_LESSON_DURATION: '40',
  VITE_HUB_BASE_URL: '',
};
