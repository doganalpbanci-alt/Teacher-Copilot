import { defineConfig } from 'vite';

export default defineConfig({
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
});
