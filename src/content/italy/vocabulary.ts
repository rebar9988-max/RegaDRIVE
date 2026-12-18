import type { ItText } from "./types.ts";

/**
 * Italian driving vocabulary (Patente B): original RegaDRIVE teaching material, like the lessons and
 * incroci. It is not examination content and carries no official status; the wording is part of the
 * same pending human review as the rest of the Italian section (docs/ITALY_CONTENT.md).
 * Every entry carries Italian, Sorani, Duhok Badini, Latin Kurmanji, German, Arabic and English.
 */
export interface ItVocabularyEntry {
  id: string;
  chapter: number;
  term: ItText;
}

export const IT_VOCABULARY: ItVocabularyEntry[] = [
  { id: "it-v-precedenza", chapter: 5, term: {"ckb": "مافی تێپەڕین", "it": "precedenza", "kmrArab": "مافێ پێشیێ", "kmr": "Mafê pêşiyê", "de": "Vorfahrt", "ar": "أولوية المرور", "en": "right of way"} },
  { id: "it-v-incrocio", chapter: 11, term: {"ckb": "چوارڕێیان", "it": "incrocio", "kmrArab": "خاچەڕێ", "kmr": "Xaçerê", "de": "Kreuzung", "ar": "تقاطع", "en": "intersection"} },
  { id: "it-v-carreggiata", chapter: 1, term: {"ckb": "بەشی ڕۆیشتنی ڕێگا", "it": "carreggiata", "kmrArab": "بەشێ چوونا ڕێکێ", "kmr": "Beşê çûna rêyê", "de": "Fahrbahn", "ar": "الطريق المعبّد للسير", "en": "carriageway"} },
  { id: "it-v-corsia", chapter: 1, term: {"ckb": "هێڵی ڕۆیشتن", "it": "corsia", "kmrArab": "هێلا چوونێ", "kmr": "Şerîd", "de": "Fahrstreifen", "ar": "حارة", "en": "lane"} },
  { id: "it-v-banchina", chapter: 1, term: {"ckb": "کەناری ڕێگا", "it": "banchina", "kmrArab": "کەنارێ ڕێکێ", "kmr": "Kinarê rêyê", "de": "Seitenstreifen", "ar": "كتف الطريق", "en": "shoulder"} },
  { id: "it-v-marciapiede", chapter: 1, term: {"ckb": "شۆستە", "it": "marciapiede", "kmrArab": "شۆستە", "kmr": "Peyarê", "de": "Gehweg", "ar": "رصيف", "en": "pavement"} },
  { id: "it-v-attraversamento-pedonale", chapter: 2, term: {"ckb": "پەڕینەوەی پیادە", "it": "attraversamento pedonale", "kmrArab": "دەربازبوونا پیادان", "kmr": "Derbasbûna peyaran", "de": "Fußgängerüberweg", "ar": "ممر المشاة", "en": "pedestrian crossing"} },
  { id: "it-v-semaforo", chapter: 7, term: {"ckb": "ترافیک لایت", "it": "semaforo", "kmrArab": "ترافیک لایت", "kmr": "Lambeya trafîkê", "de": "Ampel", "ar": "إشارة المرور الضوئية", "en": "traffic light"} },
  { id: "it-v-sorpasso", chapter: 12, term: {"ckb": "تێپەڕاندن", "it": "sorpasso", "kmrArab": "دەربازبوون", "kmr": "Derbasbûn", "de": "Überholen", "ar": "التجاوز", "en": "overtaking"} },
  { id: "it-v-divieto", chapter: 3, term: {"ckb": "قەدەغە", "it": "divieto", "kmrArab": "قەدەغە", "kmr": "Qedexe", "de": "Verbot", "ar": "منع", "en": "prohibition"} },
  { id: "it-v-obbligo", chapter: 4, term: {"ckb": "ناچاری", "it": "obbligo", "kmrArab": "نەچاری", "kmr": "Neçarî", "de": "Gebot", "ar": "إلزام", "en": "obligation"} },
  { id: "it-v-pericolo", chapter: 2, term: {"ckb": "مەترسی", "it": "pericolo", "kmrArab": "مەترسی", "kmr": "Xetere", "de": "Gefahr", "ar": "خطر", "en": "danger"} },
  { id: "it-v-limite-velocita", chapter: 9, term: {"ckb": "سنووری خێرایی", "it": "limite di velocità", "kmrArab": "سنوورێ لەزێ", "kmr": "Sînorê lezê", "de": "Geschwindigkeitsbegrenzung", "ar": "حد السرعة", "en": "speed limit"} },
  { id: "it-v-distanza-sicurezza", chapter: 10, term: {"ckb": "ماوەی سەلامەتی", "it": "distanza di sicurezza", "kmrArab": "دووریا سلامەتیێ", "kmr": "Mesafeya ewlehiyê", "de": "Sicherheitsabstand", "ar": "مسافة الأمان", "en": "safety distance"} },
  { id: "it-v-fermata", chapter: 13, term: {"ckb": "وەستانی کاتی", "it": "fermata", "kmrArab": "ڕاوەستیانا دەمکی", "kmr": "Rawestana demkî", "de": "Halten", "ar": "توقف مؤقت", "en": "stopping"} },
  { id: "it-v-sosta", chapter: 13, term: {"ckb": "پارککردن", "it": "sosta", "kmrArab": "پارککرن", "kmr": "Park kirin", "de": "Parken", "ar": "وقوف", "en": "parking"} },
  { id: "it-v-arresto", chapter: 13, term: {"ckb": "وەستانی ناچاری", "it": "arresto", "kmrArab": "ڕاوەستیانا نەچاری", "kmr": "Rawestana neçarî", "de": "Anhalten (zwangsweise)", "ar": "توقف اضطراري", "en": "forced stop"} },
  { id: "it-v-partenza", chapter: 13, term: {"ckb": "دەرچوون", "it": "partenza", "kmrArab": "دەرکەفتن", "kmr": "Destpêkirin", "de": "Anfahren", "ar": "انطلاق", "en": "moving off"} },
  { id: "it-v-rotatoria", chapter: 5, term: {"ckb": "خولگە", "it": "rotatoria", "kmrArab": "ڕۆتاتۆریا", "kmr": "Rotatoriya", "de": "Kreisverkehr", "ar": "دوار", "en": "roundabout"} },
  { id: "it-v-autostrada", chapter: 1, term: {"ckb": "ئۆتۆسترادا", "it": "autostrada", "kmrArab": "ئۆتۆسترادا", "kmr": "Otostrada", "de": "Autobahn", "ar": "طريق سريع", "en": "motorway"} },
  { id: "it-v-corsia-emergenza", chapter: 1, term: {"ckb": "هێڵی فریاگوزاری", "it": "corsia di emergenza", "kmrArab": "هێلا فریاگوزاریێ", "kmr": "Şerîdê acîl", "de": "Seitenstreifen (Notspur)", "ar": "حارة الطوارئ", "en": "emergency lane"} },
  { id: "it-v-patente", chapter: 15, term: {"ckb": "مۆڵەتی شۆفێری", "it": "patente di guida", "kmrArab": "دەستوورا شۆفێریێ", "kmr": "Destûrnameya ajotinê", "de": "Führerschein", "ar": "رخصة القيادة", "en": "driving licence"} },
  { id: "it-v-punti", chapter: 15, term: {"ckb": "خاڵەکانی مۆڵەت", "it": "punti della patente", "kmrArab": "خالێن دەستوورێ", "kmr": "Pûanên destûrnameyê", "de": "Führerscheinpunkte", "ar": "نقاط الرخصة", "en": "licence points"} },
  { id: "it-v-neopatentato", chapter: 15, term: {"ckb": "شۆفێری نوێ", "it": "neopatentato", "kmrArab": "شۆفێرێ نوی", "kmr": "Şofêrê nû", "de": "Fahranfänger", "ar": "سائق جديد", "en": "new driver"} },
  { id: "it-v-incidente", chapter: 16, term: {"ckb": "ڕووداوی هاتوچۆ", "it": "incidente stradale", "kmrArab": "ڕوودانا هاتنوچوونێ", "kmr": "Qezaya trafîkê", "de": "Verkehrsunfall", "ar": "حادث سير", "en": "road accident"} },
  { id: "it-v-primo-soccorso", chapter: 16, term: {"ckb": "فریاگوزاری سەرەتایی", "it": "primo soccorso", "kmrArab": "فریاگوزاریا دەستپێکی", "kmr": "Alîkariya yekem", "de": "Erste Hilfe", "ar": "الإسعاف الأولي", "en": "first aid"} },
  { id: "it-v-cintura", chapter: 16, term: {"ckb": "پشتێنی سەلامەتی", "it": "cintura di sicurezza", "kmrArab": "کەمەرا سلامەتیێ", "kmr": "Kembera ewlehiyê", "de": "Sicherheitsgurt", "ar": "حزام الأمان", "en": "seat belt"} },
  { id: "it-v-casco", chapter: 16, term: {"ckb": "کڵاوی سەلامەتی", "it": "casco", "kmrArab": "کولاڤێ سلامەتیێ", "kmr": "Kulavê ewlehiyê", "de": "Helm", "ar": "خوذة", "en": "helmet"} },
  { id: "it-v-luci", chapter: 14, term: {"ckb": "گڵۆپەکان", "it": "luci", "kmrArab": "گلۆپ", "kmr": "Ronahî", "de": "Beleuchtung", "ar": "الأنوار", "en": "lights"} },
  { id: "it-v-abbaglianti", chapter: 14, term: {"ckb": "گڵۆپی دوور", "it": "luci abbaglianti", "kmrArab": "گلۆپێن دوور", "kmr": "Ronahiyên dûr", "de": "Fernlicht", "ar": "الضوء العالي", "en": "main beam"} },
  { id: "it-v-anabbaglianti", chapter: 14, term: {"ckb": "گڵۆپی نزیک", "it": "luci anabbaglianti", "kmrArab": "گلۆپێن نێزیک", "kmr": "Ronahiyên nêzîk", "de": "Abblendlicht", "ar": "الضوء المنخفض", "en": "dipped beam"} },
  { id: "it-v-indicatore", chapter: 14, term: {"ckb": "ئاماژەی ئاڕاستە", "it": "indicatore di direzione", "kmrArab": "نیشانا ئاراستێ", "kmr": "Nîşana alî", "de": "Blinker", "ar": "مؤشر الاتجاه", "en": "direction indicator"} },
  { id: "it-v-clacson", chapter: 14, term: {"ckb": "هۆڕن", "it": "clacson", "kmrArab": "هۆڕن", "kmr": "Bîp", "de": "Hupe", "ar": "المنبّه", "en": "horn"} },
  { id: "it-v-freni", chapter: 16, term: {"ckb": "بریک", "it": "freni", "kmrArab": "فڕێن", "kmr": "Fren", "de": "Bremsen", "ar": "المكابح", "en": "brakes"} },
  { id: "it-v-pneumatici", chapter: 16, term: {"ckb": "تایەکان", "it": "pneumatici", "kmrArab": "تایە", "kmr": "Teker", "de": "Reifen", "ar": "الإطارات", "en": "tyres"} },
  { id: "it-v-veicolo", chapter: 1, term: {"ckb": "ئۆتۆمبێل", "it": "veicolo", "kmrArab": "ترۆمبێل", "kmr": "Wesayît", "de": "Fahrzeug", "ar": "مركبة", "en": "vehicle"} },
];
