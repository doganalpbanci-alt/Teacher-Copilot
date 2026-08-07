/**
 * fileParser.js
 * ---------------------------------------------------------------------------
 * MEB yıllık planı için CSV/JSON okuma yardımcıları ve MEB kitabı PDF'lerinden
 * tarayıcı içinde (pdf.js ile) metin ayıklama.
 */

/** @param {File} file @returns {Promise<string>} */
export function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file, 'utf-8');
  });
}

/**
 * Basit CSV ayrıştırıcı: tırnaklı alanları ve gömülü ayırıcıları destekler.
 * İlk satır başlık kabul edilir.
 *
 * @param {string} text
 * @param {string} [delimiter] Verilmezse ilk satıra bakılarak tahmin edilir.
 * @returns {Record<string, string>[]}
 */
export function parseCsv(text, delimiter) {
  const clean = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (!clean.trim()) return [];

  const sep = delimiter ?? guessDelimiter(clean.split('\n')[0]);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i];

    if (inQuotes) {
      if (char === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') inQuotes = true;
    else if (char === sep) {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }

  const [header, ...body] = rows;
  if (!header) return [];

  const keys = header.map((key) => key.trim());
  return body
    .filter((cells) => cells.some((cell) => cell.trim() !== ''))
    .map((cells) =>
      Object.fromEntries(keys.map((key, index) => [key, (cells[index] ?? '').trim()]))
    );
}

function guessDelimiter(line) {
  const candidates = [',', ';', '\t', '|'];
  return candidates.reduce(
    (best, candidate) =>
      line.split(candidate).length > line.split(best).length ? candidate : best,
    ','
  );
}

/**
 * CSV/JSON satırlarını `curriculum_plans` alan adlarına eşler.
 * Türkçe ve İngilizce başlıkların ikisini de tanır.
 *
 * @param {Record<string, any>} row
 */
export function mapCurriculumRow(row) {
  const pick = (...names) => {
    for (const name of names) {
      const key = Object.keys(row).find(
        (candidate) => candidate.toLowerCase().trim() === name.toLowerCase()
      );
      if (key != null && row[key] !== '') return row[key];
    }
    return undefined;
  };

  return {
    grade_level: pick('grade_level', 'sinif', 'sınıf', 'sinif_duzeyi', 'grade'),
    unit_no: pick('unit_no', 'unite_no', 'ünite_no', 'unite', 'ünite'),
    unit_title: pick('unit_title', 'unite_adi', 'ünite_adı', 'tema', 'konu'),
    learning_outcomes: pick('learning_outcomes', 'kazanimlar', 'kazanımlar', 'kazanim', 'kazanım'),
    week_no: pick('week_no', 'hafta', 'hafta_no'),
  };
}

/**
 * MEB kitap PDF'inden, dosyayı hiçbir yere yüklemeden/saklamadan, tarayıcı
 * içinde (pdf.js) metin ayıklar. Veritabanına yalnızca çıkan düz metin
 * yazılır - PDF'in kendisi bir yerde tutulmaz, böylece veritabanı boyutu
 * kilobayt seviyesinde kalır.
 *
 * @param {File} file
 * @param {(progress: { page: number, totalPages: number }) => void} [onProgress]
 * @returns {Promise<string>}
 */
export async function extractPdfText(file, onProgress) {
  const pdfjsLib = globalThis.pdfjsLib;
  if (!pdfjsLib) {
    throw new Error(
      'PDF kütüphanesi (pdf.js) yüklenemedi. Sayfayı yenileyip tekrar deneyin.'
    );
  }

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;

  const pages = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
    onProgress?.({ page: pageNum, totalPages: pdf.numPages });
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => item.str).join(' '));
  }

  return pages.join('\n\n').trim();
}
