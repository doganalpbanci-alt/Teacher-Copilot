/**
 * homeView.js - 🏠 Ana Sayfa
 * ---------------------------------------------------------------------------
 * Uygulamanın açılış ekranı: öğretmenle serbest metinle konuşan, gerektiğinde
 * gerçek ajanları/servisleri OpenAI tool-calling ile çağırıp veriyi yöneten
 * (ders/materyal üretme, arama-listeleme, silme) bir "site asistanı" sohbeti.
 * Geçmiş kalıcıdır (bkz. services/chatService.js - Supabase varsa veritabanında,
 * yoksa demo modda localStorage'da).
 *
 * Araçların TANIMI agentEngine.js'te (ASSISTANT_TOOLS); gerçek YÜRÜTÜLMESİ
 * (hangi serviste hangi fonksiyon çağrılacak) burada, TOOL_EXECUTORS'ta.
 */

import { qs, esc, toast } from '../dom.js';
import {
  runAssistantTurn,
  ASSISTANT_SYSTEM_PROMPT,
  ASSISTANT_TOOLS,
  generateLessonPlan,
  runUnitPipeline,
  generateGameCode,
  generateListeningMaterial,
  generateSlidePresentation,
  generateWorksheet,
} from '../../agentEngine.js';
import { hasApiKey } from '../../services/apiKeyStore.js';
import { openApiSettingsModal } from '../apiSettingsModal.js';
import * as chat from '../../services/chatService.js';
import * as curriculum from '../../services/curriculumService.js';
import * as lessons from '../../services/lessonService.js';
import * as materials from '../../services/materialService.js';
import { autoGenerateSlideForLesson } from '../../services/autoMaterialService.js';

export const meta = {
  title: 'Ana Sayfa',
  subtitle: 'Site asistanınızla konuşun - ders/ünite/materyal üretin, arayın, yönetin.',
};

/** Bir sohbet turunda ardışık araç çağrısı döngüsüne üst sınır (sonsuz döngü/maliyet koruması). */
const MAX_TOOL_LOOP = 6;

export async function render(root) {
  root.innerHTML = template();

  const messageList = qs('#chat-messages', root);
  const form = qs('#chat-form', root);
  const input = qs('#chat-input', root);
  const sendBtn = qs('#chat-send', root);
  const clearBtn = qs('#chat-clear', root);
  const typingEl = qs('#chat-typing', root);

  /** @type {object[]} chatService satırları (kronolojik) */
  let history = [];
  let busy = false;

  await loadHistory();
  form.addEventListener('submit', handleSubmit);
  clearBtn.addEventListener('click', handleClear);

  async function loadHistory() {
    try {
      history = await chat.listMessages();
    } catch (error) {
      console.error(error);
      toast(`Sohbet geçmişi yüklenemedi: ${error.message}`, 'error');
      history = [];
    }
    renderMessages();
  }

  function renderMessages() {
    const bubbles = history.map(renderRow).filter(Boolean).join('');
    messageList.innerHTML = bubbles || emptyStateHTML();
    messageList.scrollTop = messageList.scrollHeight;
  }

  function setBusy(value) {
    busy = value;
    input.disabled = value;
    sendBtn.disabled = value;
    typingEl.classList.toggle('is-visible', value);
    if (!value) input.focus();
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;

    if (!hasApiKey()) {
      toast('Önce sağ üstteki "⚙️ API Ayarları" ile OpenAI anahtarınızı girin.', 'error');
      openApiSettingsModal();
      return;
    }

    input.value = '';
    setBusy(true);

    try {
      const userRow = await chat.appendMessage({ role: 'user', content: text });
      history.push(userRow);
      renderMessages();
      await runTurnLoop();
    } catch (error) {
      console.error(error);
      toast(`Asistan hatası: ${error.message}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runTurnLoop() {
    for (let step = 0; step < MAX_TOOL_LOOP; step += 1) {
      const apiMessages = [
        { role: 'system', content: ASSISTANT_SYSTEM_PROMPT },
        ...history.map(chat.toApiMessage),
      ];

      const assistantMsg = await runAssistantTurn({ messages: apiMessages, tools: ASSISTANT_TOOLS });

      const assistantRow = await chat.appendMessage({
        role: 'assistant',
        content: assistantMsg.content ?? null,
        tool_calls: assistantMsg.tool_calls ?? null,
      });
      history.push(assistantRow);
      renderMessages();

      if (!assistantMsg.tool_calls?.length) return;

      for (const call of assistantMsg.tool_calls) {
        const result = await executeTool(call);
        const toolRow = await chat.appendMessage({
          role: 'tool',
          tool_call_id: call.id,
          tool_name: call.function?.name,
          content: JSON.stringify(result),
        });
        history.push(toolRow);
        renderMessages();
      }
    }

    toast('Asistan art arda çok fazla işlem denedi, döngü güvenlik için durduruldu.', 'error');
  }

  async function handleClear() {
    if (busy) return;
    if (!confirm('Sohbet geçmişi tamamen silinecek. Bu işlem geri alınamaz. Emin misiniz?')) return;
    try {
      await chat.clearHistory();
      history = [];
      renderMessages();
      toast('Sohbet geçmişi temizlendi.', 'success');
    } catch (error) {
      console.error(error);
      toast(`Temizlenemedi: ${error.message}`, 'error');
    }
  }
}

// ===========================================================================
// Araç yürütücüleri - agentEngine.js#ASSISTANT_TOOLS ile isim/parametre
// bazında birebir eşleşir. Her biri { summary, ...data } döner: "summary"
// hem sohbet balonunda gösterilir hem modele geri beslenir.
// ===========================================================================

async function executeTool(call) {
  const name = call.function?.name;
  let args = {};
  try {
    args = JSON.parse(call.function?.arguments || '{}');
  } catch {
    return { summary: '⚠️ Araç argümanları ayrıştırılamadı.' };
  }

  try {
    const executor = TOOL_EXECUTORS[name];
    if (!executor) return { summary: `⚠️ Bilinmeyen araç: ${name}` };
    return await executor(args);
  } catch (error) {
    console.error(error);
    return { summary: `⚠️ Hata: ${error.message}` };
  }
}

const TOOL_EXECUTORS = {
  async search_curriculum(args) {
    const rows = await curriculum.listPlans({ gradeLevel: args.grade_level, unitTitle: args.unit_title });
    return {
      summary: `🔍 ${rows.length} müfredat kaydı bulundu${args.unit_title ? ` ("${args.unit_title}")` : ''}.`,
      rows: rows.slice(0, 20).map((r) => ({
        unit_title: r.unit_title,
        unit_no: r.unit_no,
        week_no: r.week_no,
        learning_outcomes: r.learning_outcomes,
      })),
    };
  },

  async list_lessons(args) {
    const rows = await lessons.listLessons({ gradeLevel: args.grade_level, search: args.search });
    return {
      summary: `📚 ${rows.length} ders bulundu.`,
      lessons: rows.slice(0, 20).map(summarizeLesson),
    };
  },

  async list_materials(args) {
    const rows = await materials.listMaterials({ lessonId: args.lesson_id, type: args.type });
    return {
      summary: `🧪 ${rows.length} materyal bulundu.`,
      materials: rows.slice(0, 20).map(summarizeMaterial),
    };
  },

  async generate_lesson(args) {
    const duration = args.duration || 40;
    const plan = await generateLessonPlan({
      gradeLevel: args.grade_level,
      unitTitle: args.unit_title,
      duration,
      teacherNote: args.teacher_note || '',
    });
    const saved = await lessons.createLesson({
      title: plan.title,
      grade_level: args.grade_level,
      unit_title: args.unit_title,
      duration,
      presentation_flow: plan,
      listening_script: plan.practice.reading_listening_task || null,
      game_data: { recommended_hub_game: plan.wrap_up_hub.recommended_hub_game || null },
    });
    return {
      summary: `✅ "${saved.title}" üretildi ve kaydedildi.`,
      lesson_id: saved.id,
      title: saved.title,
    };
  },

  async plan_unit(args) {
    const result = await runUnitPipeline({
      gradeLevel: args.grade_level,
      unitTitle: args.unit_title,
      freeformInput: args.freeform_input,
      blockNo: args.block_no,
      findCachedBlock: lessons.findCachedBlock,
      maxRevisions: 2,
    });

    let slideNote = '';
    let savedId;
    if (result.fromCache) {
      savedId = result.cachedLessonId;
    } else {
      const saved = await lessons.createLesson({
        title: result.plan.title,
        grade_level: result.gradeLevel,
        unit_title: result.unitTitle,
        block_no: result.targetBlockNo,
        duration: 40,
        presentation_flow: result.plan,
        listening_script: result.plan.practice.reading_listening_task || null,
        game_data: { recommended_hub_game: result.plan.wrap_up_hub.recommended_hub_game || null },
      });
      savedId = saved.id;

      // Yaz Okulu modunda her dersin script'i zaten bir slayt akışı vaat
      // ediyor - öğretmen ayrıca istemesin diye sunum burada otomatik üretilir.
      try {
        const slide = await autoGenerateSlideForLesson({ lessonId: savedId, plan: result.plan, gradeLevel: result.gradeLevel });
        if (slide) slideNote = ' + ders sunumu otomatik üretildi';
      } catch (slideError) {
        console.error(slideError);
        slideNote = ' (⚠️ ders sunumu otomatik üretilemedi, "Ders Sunumu Üret" ile elle deneyebilirsiniz)';
      }
    }

    return {
      summary: `✅ "${result.unitTitle}" · ${result.targetBlockNo}. Ders üretildi ve kaydedildi${slideNote}${
        result.critique ? ` (Pedagoji Puanı: ${result.critique.score}/100)` : result.fromCache ? ' (önbellekten)' : ''
      }.`,
      lesson_id: savedId,
      block_map: result.blocks.map((b) => `${b.block_no}. ${b.title}`),
    };
  },

  async generate_material(args) {
    const lesson = await lessons.getLesson(args.lesson_id);
    if (!lesson) return { summary: `⚠️ Ders bulunamadı (id: ${args.lesson_id}).` };

    const plan = lesson.presentation_flow;
    const gradeLevel = lesson.grade_level;
    let content;

    if (args.material_type === 'GAME') {
      content = await generateGameCode({ plan, gradeLevel, gameType: args.game_type || 'matching' });
    } else if (args.material_type === 'LISTENING') {
      content = await generateListeningMaterial({ plan, gradeLevel });
    } else if (args.material_type === 'SLIDE') {
      content = await generateSlidePresentation({ plan, gradeLevel });
    } else if (args.material_type === 'WORKSHEET') {
      content = await generateWorksheet({ plan, gradeLevel });
    } else {
      return { summary: `⚠️ Geçersiz materyal tipi: ${args.material_type}` };
    }

    const saved = await materials.createMaterial({ lesson_id: args.lesson_id, type: args.material_type, content });
    return { summary: `✅ ${args.material_type} materyali üretildi ve kaydedildi.`, material_id: saved.id };
  },

  async delete_lesson(args) {
    if (!confirm(`"${args.lesson_id}" id'li ders KALICI olarak silinecek. Bu işlem geri alınamaz. Emin misiniz?`)) {
      return { summary: '❌ Kullanıcı silme işlemini onaylamadı, işlem iptal edildi.' };
    }
    await lessons.deleteLesson(args.lesson_id);
    return { summary: `🗑️ Ders silindi.` };
  },

  async delete_material(args) {
    if (!confirm(`"${args.material_id}" id'li materyal KALICI olarak silinecek. Bu işlem geri alınamaz. Emin misiniz?`)) {
      return { summary: '❌ Kullanıcı silme işlemini onaylamadı, işlem iptal edildi.' };
    }
    await materials.deleteMaterial(args.material_id);
    return { summary: `🗑️ Materyal silindi.` };
  },
};

function summarizeLesson(row) {
  return {
    id: row.id,
    title: row.title,
    grade_level: row.grade_level,
    unit_title: row.unit_title,
    block_no: row.block_no,
    rating: row.rating,
  };
}

function summarizeMaterial(row) {
  return {
    id: row.id,
    type: row.type,
    lesson_id: row.lesson_id,
    title: row.content?.title ?? row.content?.name ?? null,
  };
}

// ===========================================================================
// Render yardımcıları
// ===========================================================================

function renderRow(row) {
  if (row.role === 'user') {
    return `<div class="chat-bubble chat-bubble--user">${escMultiline(row.content)}</div>`;
  }

  if (row.role === 'assistant') {
    if (!row.content) return ''; // yalnızca araç çağıran "sessiz" adım - gösterilecek metni yok
    return `<div class="chat-bubble chat-bubble--assistant">${escMultiline(row.content)}</div>`;
  }

  if (row.role === 'tool') {
    let summary = row.content ?? '';
    try {
      const parsed = JSON.parse(row.content);
      summary = parsed?.summary ?? summary;
    } catch {
      /* ham metin olarak göster */
    }
    const isWarn = summary.startsWith('⚠️') || summary.startsWith('❌');
    return `<div class="chat-action${isWarn ? ' chat-action--warn' : ''}">${esc(summary)}</div>`;
  }

  return '';
}

function escMultiline(text) {
  return esc(text).replaceAll('\n', '<br/>');
}

function emptyStateHTML() {
  return `
    <div class="empty">
      <span class="empty__icon">👋</span>
      <span>Merhaba! Ben site asistanınızım.</span>
      <span class="muted">Ders/ünite/materyal üretebilir, kaydettiklerinizi arayıp listeleyebilir, gerektiğinde silebilirim.
      Örnekler: <em>"8. sınıf Family ünitesinden bir ders üret ve kaydet"</em> ·
      <em>"7. sınıf derslerimi listele"</em> ·
      <em>"Yaz okulu için 4 gün 2'şer ders planla, ilk derste tanışma olsun"</em></span>
    </div>`;
}

function template() {
  return `
    <div class="chat-shell">
      <div class="chat-messages" id="chat-messages"></div>
      <div class="chat-typing" id="chat-typing"><span></span><span></span><span></span></div>
      <form class="chat-inputbar" id="chat-form">
        <input
          class="input chat-inputbar__input"
          id="chat-input"
          type="text"
          placeholder="Örn: 7. sınıf Appearance ünitesi için bir ders üret ve kaydet"
          autocomplete="off"
        />
        <button class="btn btn--ghost btn--sm" type="button" id="chat-clear" title="Sohbeti temizle">🗑️</button>
        <button class="btn btn--primary" type="submit" id="chat-send">Gönder</button>
      </form>
    </div>
  `;
}
