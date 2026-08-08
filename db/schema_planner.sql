-- ===========================================================================
-- AI Lesson Studio & Copilot - Veritabanı Şeması
-- ---------------------------------------------------------------------------
-- Kullanım: Supabase Dashboard > SQL Editor > New query > bu dosyayı yapıştır
--           ve "Run" ile çalıştır.
-- Not: Script idempotent'tir (IF NOT EXISTS), tekrar çalıştırılabilir.
-- ===========================================================================

-- UUID üretimi için gerekli eklenti (Supabase'de genelde kurulu gelir)
create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- 1) curriculum_plans : MEB Yıllık Planı (ünite / hafta / kazanım)
-- ---------------------------------------------------------------------------
create table if not exists public.curriculum_plans (
    id                uuid primary key default gen_random_uuid(),
    grade_level       int  not null,              -- örn: 7
    unit_no           int,                        -- ünite numarası
    unit_title        text,                       -- ünite adı
    learning_outcomes jsonb default '[]'::jsonb,  -- MEB kazanımları (dizi)
    week_no           int,                        -- yıllık plandaki hafta
    created_at        timestamptz not null default now()
);

comment on table  public.curriculum_plans is 'MEB yıllık planından türetilen ünite/hafta/kazanım kayıtları.';
comment on column public.curriculum_plans.learning_outcomes is 'Kazanım listesi. Örn: ["E7.1.L1. Öğrenciler ... anlar", "E7.1.S1. ..."]';

create index if not exists idx_curriculum_plans_grade  on public.curriculum_plans (grade_level);
create index if not exists idx_curriculum_plans_week   on public.curriculum_plans (grade_level, week_no);
create index if not exists idx_curriculum_plans_unit   on public.curriculum_plans (grade_level, unit_no);

-- ---------------------------------------------------------------------------
-- 2) meb_books : MEB ders kitabı PDF'leri ve çıkarılan ham metin
-- ---------------------------------------------------------------------------
create table if not exists public.meb_books (
    id             uuid primary key default gen_random_uuid(),
    grade_level    int  not null,
    pdf_url        text,        -- Supabase Storage public/signed URL
    extracted_text text,        -- PDF'ten çıkarılan düz metin
    created_at     timestamptz not null default now()
);

comment on table public.meb_books is 'Sınıf seviyesine göre MEB kitap PDF''leri ve OCR/parse edilmiş metinleri.';

create index if not exists idx_meb_books_grade on public.meb_books (grade_level);

-- ---------------------------------------------------------------------------
-- 3) lesson_plans : AI Studio ile üretilen ders planları
-- ---------------------------------------------------------------------------
create table if not exists public.lesson_plans (
    id                 uuid primary key default gen_random_uuid(),
    title              text not null,
    grade_level        int,
    unit_title         text,
    block_no           int,                           -- ünite içi ders bloğu no (Otonom Ünite Modu)
    duration           int  not null default 40,      -- dakika
    presentation_flow  jsonb default '{}'::jsonb,     -- PPP adımları
    listening_script   text,                          -- dinleme metni
    game_data          jsonb default '{}'::jsonb,     -- oyun konfigürasyonu
    teacher_feedback   text,                          -- öğretmen geri bildirimi
    rating             int check (rating between 1 and 5),
    created_at         timestamptz not null default now()
);

-- Var olan kurulumlarda script'i yeniden çalıştırınca kolonu ekler (idempotent).
alter table public.lesson_plans add column if not exists block_no int;

comment on column public.lesson_plans.presentation_flow is
  'PPP akışı. Örn: {"presentation":[...], "practice":[...], "production":[...]}';
comment on column public.lesson_plans.block_no is
  'Otonom Ünite Modu''nda ünitenin kaçıncı 40 dk''lık ders bloğu olduğu. Tekli ders akışında NULL kalır. (grade_level, unit_title, block_no) üçlüsü, agent''ı tekrar çağırmadan önbellekten okumak için kullanılır.';

create index if not exists idx_lesson_plans_grade   on public.lesson_plans (grade_level);
create index if not exists idx_lesson_plans_created on public.lesson_plans (created_at desc);
create index if not exists idx_lesson_plans_rating  on public.lesson_plans (rating);
create index if not exists idx_lesson_plans_block_cache
  on public.lesson_plans (grade_level, unit_title, block_no);

-- ---------------------------------------------------------------------------
-- 4) materials : Bir derse bağlı materyaller (oyun / çalışma kağıdı / slayt...)
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'material_type') then
    create type public.material_type as enum ('GAME', 'WORKSHEET', 'LISTENING', 'SLIDE');
  end if;
end
$$;

create table if not exists public.materials (
    id         uuid primary key default gen_random_uuid(),
    lesson_id  uuid references public.lesson_plans (id) on delete cascade,
    type       public.material_type not null,
    content    jsonb default '{}'::jsonb,
    created_at timestamptz not null default now()
);

comment on table public.materials is 'Ders planına bağlı üretilmiş materyaller. Hub''a aktarım bu tablodan yapılır.';

create index if not exists idx_materials_lesson on public.materials (lesson_id);
create index if not exists idx_materials_type   on public.materials (type);

-- ---------------------------------------------------------------------------
-- 5) chat_messages : Ana Sayfa'daki AI asistanının sohbet geçmişi
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'chat_role') then
    create type public.chat_role as enum ('user', 'assistant', 'tool');
  end if;
end
$$;

create table if not exists public.chat_messages (
    id         uuid primary key default gen_random_uuid(),
    role       public.chat_role not null,
    content    text,                          -- kullanıcı/asistan metni (tool mesajlarında JSON sonucu)
    tool_calls jsonb,                          -- asistanın istediği araç çağrıları (varsa)
    tool_call_id text,                         -- role='tool' ise, karşılık geldiği çağrının id'si
    tool_name  text,                           -- role='tool' ise, çalıştırılan aracın adı
    created_at timestamptz not null default now()
);

comment on table public.chat_messages is 'Ana Sayfa''daki "site asistanı" sohbet geçmişi - OpenAI tool-calling mesaj dizisiyle birebir eşlenir.';

create index if not exists idx_chat_messages_created on public.chat_messages (created_at);

-- ===========================================================================
-- Row Level Security (RLS)
-- ---------------------------------------------------------------------------
-- Uygulamanın henüz bir giriş (Supabase Auth) sistemi YOK - tek kullanıcı,
-- BYOK (kendi OpenAI anahtarını giren) bir kişisel araç olarak tasarlandı ve
-- her istek yalnızca ANON anahtarla yapılıyor. Bu yüzden anon rolüne tam CRUD
-- (select/insert/update/delete) açılır - "authenticated" politikası ileride
-- gerçek bir login akışı eklenirse (bkz. README > Sonraki adımlar) devreye
-- girecek şekilde dursun diye korunur, ama şu an hiçbir istek bu role
-- ulaşmıyor. Çok kullanıcılı bir senaryoya geçerken owner (user_id) kolonu
-- ekleyip anon politikasını daraltın/kaldırın.
-- ===========================================================================

alter table public.curriculum_plans enable row level security;
alter table public.meb_books        enable row level security;
alter table public.lesson_plans     enable row level security;
alter table public.materials        enable row level security;
alter table public.chat_messages    enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array['curriculum_plans', 'meb_books', 'lesson_plans', 'materials', 'chat_messages']
  loop
    execute format(
      'drop policy if exists "%1$s_authenticated_all" on public.%1$I', t
    );
    execute format(
      'create policy "%1$s_authenticated_all" on public.%1$I
         for all to authenticated using (true) with check (true)', t
    );

    -- Eski sürümlerde yalnızca SELECT açan politikanın kalıntısı varsa temizle.
    execute format(
      'drop policy if exists "%1$s_anon_read" on public.%1$I', t
    );

    -- Auth sistemi gelene kadar anon anahtarla tam CRUD (bkz. yukarıdaki not).
    execute format(
      'drop policy if exists "%1$s_anon_all" on public.%1$I', t
    );
    execute format(
      'create policy "%1$s_anon_all" on public.%1$I
         for all to anon using (true) with check (true)', t
    );
  end loop;
end
$$;

-- ===========================================================================
-- Storage bucket (MEB kitap PDF'leri)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('meb-books', 'meb-books', true)
on conflict (id) do nothing;
