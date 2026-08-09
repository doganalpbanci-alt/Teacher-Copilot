/**
 * chatService.js
 * ---------------------------------------------------------------------------
 * `chat_messages` tablosu için veri erişim katmanı - Ana Sayfa'daki site
 * asistanının sohbet geçmişini kalıcı tutar (Supabase varsa veritabanında,
 * yoksa localStore ile demo modda). Satırlar, normalize edilmiş (OpenAI
 * tarzı) tool-calling mesaj formatına (`agentEngine.js#runAssistantTurn`,
 * içeride Claude'un tool_use şemasına çevrilir) birebir eşlenecek şekilde
 * tutulur.
 */

import { supabase, hasSupabase, TABLES } from '../supabaseClient.js';
import { localStore } from './localStore.js';

const TABLE = TABLES.CHAT_MESSAGES;

/**
 * @typedef {Object} ChatMessageRow
 * @property {string} id
 * @property {'user'|'assistant'|'tool'} role
 * @property {string|null} content
 * @property {Array<object>|null} tool_calls
 * @property {string|null} tool_call_id
 * @property {string|null} tool_name
 * @property {string} created_at
 */

/** @returns {Promise<ChatMessageRow[]>} kronolojik sırayla (eskiden yeniye) */
export async function listMessages() {
  if (!hasSupabase()) {
    return [...localStore.list(TABLE)].sort(
      (a, b) => new Date(a.created_at) - new Date(b.created_at)
    );
  }

  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .order('created_at', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

/**
 * @param {{ role: 'user'|'assistant'|'tool', content?: string|null,
 *   tool_calls?: object[]|null, tool_call_id?: string|null, tool_name?: string|null }} message
 * @returns {Promise<ChatMessageRow>}
 */
export async function appendMessage(message) {
  const payload = {
    role: message.role,
    content: message.content ?? null,
    tool_calls: message.tool_calls ?? null,
    tool_call_id: message.tool_call_id ?? null,
    tool_name: message.tool_name ?? null,
  };

  if (!hasSupabase()) return localStore.insert(TABLE, payload);

  const { data, error } = await supabase.from(TABLE).insert(payload).select().single();
  if (error) throw error;
  return data;
}

/** Sohbet geçmişini tamamen temizler ("🗑️ Sohbeti Temizle"). */
export async function clearHistory() {
  if (!hasSupabase()) {
    localStore.clear(TABLE);
    return;
  }

  const { error } = await supabase.from(TABLE).delete().not('id', 'is', null);
  if (error) throw error;
}

/**
 * Bir DB satırını, agentEngine.js'in beklediği normalize edilmiş (OpenAI
 * tarzı) mesaj biçimine çevirir (bkz. agentEngine.js#runAssistantTurn).
 * @param {ChatMessageRow} row
 * @returns {object}
 */
export function toApiMessage(row) {
  if (row.role === 'tool') {
    return { role: 'tool', tool_call_id: row.tool_call_id, content: row.content ?? '' };
  }
  if (row.role === 'assistant' && row.tool_calls?.length) {
    return { role: 'assistant', content: row.content, tool_calls: row.tool_calls };
  }
  return { role: row.role, content: row.content ?? '' };
}
