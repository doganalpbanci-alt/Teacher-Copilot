import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages proje siteleri "kullanici.github.io/<repo>/" alt yolunda
// yayınlanır; bu yüzden yalnızca build sırasında bu alt yolu base al.
// Dev sunucusunda (npm run dev) kök '/' olarak kalır.
const REPO_NAME = 'Teacher-Copilot';

export default defineConfig(({ command }) => ({
  base: command === 'build' ? `/${REPO_NAME}/` : '/',
  server: {
    port: 5174,
    open: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  // NOT: Vite yalnızca `VITE_` önekli değişkenleri istemciye açar.
  // OPENAI_API_KEY gibi gizli anahtarlar bu sayede bundle'a sızmaz.
  envPrefix: 'VITE_',
  plugins: [
    // PWA: telefona "Ana Ekrana Ekle" ile kurulabilsin diye manifest + service
    // worker üretir. Service worker YALNIZCA build edilen statik uygulama
    // kabuğunu (JS/CSS/HTML/ikonlar) önbelleğe alır - Supabase/OpenAI gibi
    // çapraz-origin API çağrılarına asla dokunmaz (workbox varsayılanı zaten
    // yalnızca same-origin GET isteklerini önbelleğe alır), bu yüzden gerçek
    // zamanlı veri hiçbir zaman bayat bir önbellekten servis edilmez.
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/favicon-32.png'],
      manifest: {
        id: `/${REPO_NAME}/`,
        name: 'AI Lesson Studio & Copilot',
        short_name: 'Lesson Studio',
        description: 'Ders planlama ve materyal üretim asistanı - MEB müfredatı uyumlu.',
        lang: 'tr',
        start_url: `/${REPO_NAME}/`,
        scope: `/${REPO_NAME}/`,
        display: 'standalone',
        background_color: '#0f1420',
        theme_color: '#0f1420',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Hash-tabanlı SPA yönlendirme (#/hub gibi) hep aynı index.html'i
        // kullanır - navigasyon isteklerinde offline'da da bu kabuğa düş.
        navigateFallback: `/${REPO_NAME}/index.html`,
      },
    }),
  ],
}));
