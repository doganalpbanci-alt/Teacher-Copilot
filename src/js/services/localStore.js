/**
 * localStore.js
 * ---------------------------------------------------------------------------
 * Supabase yapılandırılmadığında devreye giren yerel yedek depo (demo mod).
 * localStorage üzerinde Supabase tablolarının basit bir taklidini yapar; bu
 * sayede arayüz, veritabanı bağlanmadan da uçtan uca denenebilir.
 */

const PREFIX = 'ai-lesson-studio:';

/** @param {string} table */
function read(table) {
  try {
    return JSON.parse(localStorage.getItem(PREFIX + table) || '[]');
  } catch {
    return [];
  }
}

/** @param {string} table @param {object[]} rows */
function write(table, rows) {
  localStorage.setItem(PREFIX + table, JSON.stringify(rows));
}

function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export const localStore = {
  /**
   * @param {string} table
   * @param {(row: object) => boolean} [filter]
   */
  list(table, filter) {
    const rows = read(table).sort(
      (a, b) => new Date(b.created_at) - new Date(a.created_at)
    );
    return filter ? rows.filter(filter) : rows;
  },

  get(table, id) {
    return read(table).find((row) => row.id === id) ?? null;
  },

  insert(table, payload) {
    const rows = read(table);
    const record = {
      id: uuid(),
      created_at: new Date().toISOString(),
      ...payload,
    };
    rows.push(record);
    write(table, rows);
    return record;
  },

  insertMany(table, payloads) {
    return payloads.map((payload) => this.insert(table, payload));
  },

  update(table, id, patch) {
    const rows = read(table);
    const index = rows.findIndex((row) => row.id === id);
    if (index === -1) return null;
    rows[index] = { ...rows[index], ...patch };
    write(table, rows);
    return rows[index];
  },

  remove(table, id) {
    write(
      table,
      read(table).filter((row) => row.id !== id)
    );
  },

  clear(table) {
    localStorage.removeItem(PREFIX + table);
  },
};
