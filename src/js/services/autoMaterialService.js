/**
 * autoMaterialService.js
 * ---------------------------------------------------------------------------
 * Öğretmenin dersten önce dışarıdan materyal aramaya vakit harcamaması için:
 * Playful Summer School modunda (grade_level 0) bir ders kaydedildiğinde,
 * o dersin sunum slaytını OTOMATİK üretir ve derse bağlar - öğretmenin ayrıca
 * "🖼️ Ders Sunumu Üret" butonuna basmasını beklemez.
 *
 * NEDEN SADECE SUMMER SCHOOL MODU: AG-2'nin bu moddaki sistem talimatı zaten
 * "Ders MUTLAKA bir SUNUM (slayt/görsel gösterim) akışı üzerinden ilerlesin"
 * diyor ve teacher_script'ler "🖼️ Slayt X: ..." referanslarıyla dolu - yani
 * sunum bu moddaki HER ders için zaten VAAT EDİLMİŞ bir bileşen, opsiyonel
 * değil. LGS Mastery/Communicative modlarında script bu şekilde slayt
 * akışına göre yazılmadığından, orada otomatik üretim gereksiz bir OpenAI
 * çağrısı (maliyet + gecikme) olurdu - o modlarda sunum hâlâ manuel butonla
 * (isteğe bağlı) üretiliyor.
 */

import { generateSlidePresentation, modeForGrade, PEDAGOGY_MODES } from '../agentEngine.js';
import { createMaterial } from './materialService.js';

/**
 * @param {{ lessonId: string, plan: object, gradeLevel: number }} input
 * @returns {Promise<object|null>} kaydedilen materyal, ya da mod uygun değilse null
 */
export async function autoGenerateSlideForLesson({ lessonId, plan, gradeLevel }) {
  if (modeForGrade(gradeLevel) !== PEDAGOGY_MODES.SUMMER_SCHOOL) return null;

  const slides = await generateSlidePresentation({ plan, gradeLevel });
  if (!slides.html) throw new Error('Sunum üretilemedi (agent boş döndü).');

  return createMaterial({ lesson_id: lessonId, type: 'SLIDE', content: slides });
}
