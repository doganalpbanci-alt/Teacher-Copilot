/**
 * exportService.js - ders planı + materyalleri tek bir .zip paketi olarak
 * indirir. JSZip'e bağımlı olan TEK katman burasıdır (bkz. utils/packageExport.js
 * için dosya üretimi, o katman JSZip'ten habersizdir).
 */

import JSZip from 'jszip';
import { downloadBlob, slugify } from '../utils/download.js';
import { lessonFileSet } from '../utils/packageExport.js';
import * as materials from './materialService.js';

/**
 * Tek bir dersin planını + o derse bağlı tüm materyalleri indirir.
 * @param {object} lesson Supabase `lesson_plans` satırı (veya eşdeğer localStore kaydı)
 */
export async function downloadLessonZip(lesson) {
  const lessonMaterials = await materials.listMaterials({ lessonId: lesson.id });
  const zip = new JSZip();
  for (const { path, content } of lessonFileSet(lesson, lessonMaterials)) {
    zip.file(path, content);
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  downloadBlob(blob, `${slugify(lesson.title, 'ders')}.zip`);
}

/**
 * Birden çok dersi (her biri kendi alt klasöründe, planı + materyalleriyle)
 * TEK bir .zip paketinde indirir - örn. Arşiv'deki filtreye uyan TÜM dersler.
 * @param {object[]} lessonList
 * @param {(done: number, total: number) => void} [onProgress]
 */
export async function downloadLessonsZip(lessonList, onProgress) {
  const zip = new JSZip();

  for (let i = 0; i < lessonList.length; i += 1) {
    const lesson = lessonList[i];
    const lessonMaterials = await materials.listMaterials({ lessonId: lesson.id });
    const folder = zip.folder(`${String(i + 1).padStart(2, '0')}-${slugify(lesson.title, 'ders')}`);
    for (const { path, content } of lessonFileSet(lesson, lessonMaterials)) {
      folder.file(path, content);
    }
    onProgress?.(i + 1, lessonList.length);
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const packageName =
    lessonList.length && new Set(lessonList.map((l) => l.unit_title)).size === 1 && lessonList[0].unit_title
      ? lessonList[0].unit_title
      : 'ders-paketi';
  downloadBlob(blob, `${slugify(packageName, 'ders-paketi')}.zip`);
}
