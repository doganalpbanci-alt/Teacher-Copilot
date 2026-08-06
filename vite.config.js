import { defineConfig } from 'vite';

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
}));
