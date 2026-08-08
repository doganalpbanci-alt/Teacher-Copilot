/**
 * supabaseClient.js
 * ---------------------------------------------------------------------------
 * Supabase JS SDK istemcisinin tek örneği (singleton).
 *
 * Anahtarlar `config.js` üzerinden ortam değişkenlerinden okunur; bu dosyada
 * hiçbir URL/key hardcoded DEĞİLDİR.
 *
 * Ortam değişkenleri tanımlı değilse istemci `null` olur ve uygulama
 * "demo mod"a düşer (veriler yalnızca tarayıcı belleğinde tutulur).
 */

import { createClient } from '@supabase/supabase-js';
import { config, isSupabaseConfigured, missingEnvKeys } from './config.js';

/** @type {import('@supabase/supabase-js').SupabaseClient | null} */
let client = null;

if (isSupabaseConfigured()) {
  client = createClient(config.supabase.url, config.supabase.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
    },
    global: {
      headers: { 'x-application-name': 'ai-lesson-studio' },
    },
  });
} else {
  console.warn(
    `[supabaseClient] Ortam değişkenleri eksik: ${missingEnvKeys().join(', ')}.\n` +
      'Uygulama DEMO MOD ile başlatılıyor. Kurulum için .env.example dosyasına bakın.'
  );
}

export const supabase = client;

/** Supabase bağlantısı kullanılabilir mi? */
export const hasSupabase = () => client !== null;

/**
 * İstemciyi zorunlu kılan çağrılar için yardımcı.
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
export function requireSupabase() {
  if (!client) {
    throw new Error(
      'Supabase yapılandırılmamış. .env dosyanıza VITE_SUPABASE_URL ve ' +
        'VITE_SUPABASE_ANON_KEY ekleyin.'
    );
  }
  return client;
}

/** Tablo adları - string tekrarını önlemek için tek noktada. */
export const TABLES = Object.freeze({
  CURRICULUM_PLANS: 'curriculum_plans',
  MEB_BOOKS: 'meb_books',
  LESSON_PLANS: 'lesson_plans',
  MATERIALS: 'materials',
  CHAT_MESSAGES: 'chat_messages',
});

/** materials.type için izin verilen değerler (SQL enum ile birebir). */
export const MATERIAL_TYPES = Object.freeze({
  GAME: 'GAME',
  WORKSHEET: 'WORKSHEET',
  LISTENING: 'LISTENING',
  SLIDE: 'SLIDE',
});
