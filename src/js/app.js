/**
 * app.js - uygulama giriş noktası
 * ---------------------------------------------------------------------------
 * - Sidebar navigasyonu (hash tabanlı basit router)
 * - Bağlantı durumu rozeti (Supabase / demo mod)
 */

import { qs, qsa, toast } from './ui/dom.js';
import { hasSupabase } from './supabaseClient.js';
import { missingEnvKeys, config } from './config.js';
import { openApiSettingsModal } from './ui/apiSettingsModal.js';
import { hasApiKey, API_KEY_CHANGE_EVENT } from './services/apiKeyStore.js';

import * as homeView from './ui/views/homeView.js';
import * as curriculumView from './ui/views/curriculumView.js';
import * as studioView from './ui/views/studioView.js';
import * as archiveView from './ui/views/archiveView.js';
import * as hubView from './ui/views/hubView.js';

const VIEWS = {
  home: homeView,
  curriculum: curriculumView,
  studio: studioView,
  archive: archiveView,
  hub: hubView,
};

const DEFAULT_VIEW = 'home';

function currentViewName() {
  const name = location.hash.replace(/^#\/?/, '');
  return VIEWS[name] ? name : DEFAULT_VIEW;
}

async function renderView(name) {
  const view = VIEWS[name];
  const root = qs('#view-root');

  qs('#view-title').textContent = view.meta.title;
  qs('#view-subtitle').textContent = view.meta.subtitle;

  qsa('.nav-item').forEach((item) =>
    item.classList.toggle('is-active', item.dataset.view === name)
  );

  qs('#sidebar')?.classList.remove('is-open');
  root.innerHTML = '<div class="empty">Yükleniyor…</div>';

  try {
    await view.render(root);
  } catch (error) {
    console.error(error);
    root.innerHTML = `<div class="alert alert--warn"><span class="alert__icon">⚠️</span><span>Görünüm yüklenemedi: ${error.message}</span></div>`;
  }
}

function initNavigation() {
  qsa('.nav-item').forEach((item) =>
    item.addEventListener('click', () => {
      location.hash = `#/${item.dataset.view}`;
    })
  );

  window.addEventListener('hashchange', () => renderView(currentViewName()));

  qs('#sidebar-toggle')?.addEventListener('click', () =>
    qs('#sidebar')?.classList.toggle('is-open')
  );
}

function initConnectionBadge() {
  const badge = qs('#conn-badge');
  const text = qs('.conn-badge__text', badge);
  const envPill = qs('#env-pill');

  if (hasSupabase()) {
    badge.classList.add('is-online');
    text.textContent = 'Supabase bağlı';
    envPill.textContent = `Ortam: Supabase · bucket ${config.supabase.storageBucket}`;
  } else {
    badge.classList.add('is-demo');
    text.textContent = 'Demo mod (yerel)';
    envPill.textContent = 'Ortam: Demo (yerel depolama)';

    toast(
      `Ortam değişkenleri eksik: ${missingEnvKeys().join(', ')}. Veriler yalnızca bu tarayıcıda saklanır.`,
      'error'
    );
  }
}

function initApiSettingsButton() {
  const button = qs('#btn-api-settings');
  if (!button) return;

  button.addEventListener('click', openApiSettingsModal);

  const refreshIndicator = () => button.classList.toggle('btn--warn-outline', !hasApiKey());
  refreshIndicator();
  window.addEventListener(API_KEY_CHANGE_EVENT, refreshIndicator);
}

function start() {
  initNavigation();
  initConnectionBadge();
  initApiSettingsButton();

  if (!location.hash) location.hash = `#/${DEFAULT_VIEW}`;
  renderView(currentViewName());
}

document.addEventListener('DOMContentLoaded', start);
