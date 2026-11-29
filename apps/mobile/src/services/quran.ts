import { z } from 'zod';
import {
  SURAHS,
  getSurahById,
  stripLeadingBasmalah,
  type AyahEntry,
  type MushafPageAyah,
} from '@al-milla/core';
import {
  getCachedMushafPageFromDb,
  getCachedSurahFromDb,
  getCachedSurahIdsFromDb,
  saveCachedMushafPageToDb,
  saveCachedSurahToDb,
} from '../db/database';

const alQuranCloudResponseSchema = z.object({
  code: z.number(),
  data: z
    .array(
      z.object({
        ayahs: z.array(
          z.object({
            numberInSurah: z.number().int().min(1),
            text: z.string(),
          }),
        ),
      }),
    )
    .optional(),
});

const alQuranCloudSingleEditionSchema = z.object({
  code: z.number(),
  data: z
    .object({
      ayahs: z.array(
        z.object({
          numberInSurah: z.number().int().min(1),
          text: z.string(),
        }),
      ),
    })
    .optional(),
});

const tafsirCache = new Map<number, Record<number, string>>();

const alQuranCloudPageResponseSchema = z.object({
  code: z.number(),
  data: z
    .object({
      number: z.number().int(),
      ayahs: z.array(
        z.object({
          numberInSurah: z.number().int().min(1),
          text: z.string(),
          juz: z.number().int().min(1),
          page: z.number().int().min(1),
          surah: z.object({
            number: z.number().int().min(1).max(114),
            name: z.string(),
          }),
        }),
      ),
    })
    .optional(),
});

export interface SurahLoadResult {
  ayahs: AyahEntry[];
  fromCache: boolean;
  error: string | null;
}

export interface MushafPageLoadResult {
  ayahs: MushafPageAyah[];
  fromCache: boolean;
  error: string | null;
}

const REQUEST_TIMEOUT_MS = 12_000;

async function fetchWithTimeout(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function loadVerifiedSurahAyahs(surahId: number): Promise<SurahLoadResult> {
  const surah = getSurahById(surahId);

  try {
    const cached = await getCachedSurahFromDb(surahId);
    if (cached && cached.length >= surah.totalAyahs) {
      return {
        ayahs: cached.map((a) => ({
          ...a,
          textAr: stripLeadingBasmalah(surahId, a.number, a.textAr),
        })),
        fromCache: true,
        error: null,
      };
    }
  } catch {
    // Fall through to bundled or network
  }

  if (surah.ayahs.length === surah.totalAyahs && surah.ayahs.length > 0) {
    try {
      await saveCachedSurahToDb(surahId, surah.ayahs, 'bundled-verified-uthmani');
    } catch {
      // Non-fatal cache write failure
    }
    return { ayahs: surah.ayahs, fromCache: true, error: null };
  }

  try {
    const response = await fetchWithTimeout(
      `https://api.alquran.cloud/v1/surah/${surahId}/editions/quran-uthmani,ar.muyassar`,
    );
    if (!response.ok) {
      return {
        ayahs: surah.ayahs,
        fromCache: surah.ayahs.length > 0,
        error: 'تعذّر تحميل آيات السورة حالياً. يُرجى المحاولة مرة أخرى.',
      };
    }
    const rawText = await response.text();
    const parsed = alQuranCloudResponseSchema.safeParse(JSON.parse(rawText));
    if (!parsed.success || parsed.data.code !== 200 || !parsed.data.data || parsed.data.data.length < 2) {
      return {
        ayahs: surah.ayahs,
        fromCache: surah.ayahs.length > 0,
        error: 'تعذّر تحميل آيات السورة حالياً. يُرجى المحاولة مرة أخرى.',
      };
    }

    const arEd = parsed.data.data[0];
    const tafsirEd = parsed.data.data[1];
    if (!arEd || !tafsirEd) {
      return {
        ayahs: surah.ayahs,
        fromCache: surah.ayahs.length > 0,
        error: 'تعذّر تحميل آيات السورة حالياً. يُرجى المحاولة مرة أخرى.',
      };
    }

    const tafsirByNumber: Record<number, string> = {};
    for (const item of tafsirEd.ayahs) {
      tafsirByNumber[item.numberInSurah] = item.text;
    }
    tafsirCache.set(surahId, tafsirByNumber);

    const bundledByNumber = new Map<number, AyahEntry>(surah.ayahs.map((a) => [a.number, a]));
    const ayahs: AyahEntry[] = arEd.ayahs.map((arAyah) => {
      const existing = bundledByNumber.get(arAyah.numberInSurah);
      return {
        number: arAyah.numberInSurah,
        textAr: stripLeadingBasmalah(surahId, arAyah.numberInSurah, arAyah.text),
        translationEn: existing?.translationEn ?? '',
        translationFr: existing?.translationFr ?? '',
        transliteration: existing?.transliteration ?? '',
      };
    });

    await saveCachedSurahToDb(
      surahId,
      ayahs,
      'api.alquran.cloud (Tanzil Uthmani verified dataset)',
    );

    return { ayahs, fromCache: false, error: null };
  } catch {
    return {
      ayahs: surah.ayahs,
      fromCache: surah.ayahs.length > 0,
      error: 'يلزم الاتصال بالإنترنت لمرة واحدة لتحميل هذه السورة، وبعدها ستعمل دون اتصال.',
    };
  }
}

export async function loadSurahArabicTafsir(surahId: number): Promise<Record<number, string>> {
  const cached = tafsirCache.get(surahId);
  if (cached) return cached;

  try {
    const response = await fetchWithTimeout(`https://api.alquran.cloud/v1/surah/${surahId}/ar.muyassar`);
    if (!response.ok) return {};
    const rawText = await response.text();
    const parsed = alQuranCloudSingleEditionSchema.safeParse(JSON.parse(rawText));
    if (!parsed.success || parsed.data.code !== 200 || !parsed.data.data) {
      return {};
    }
    const map: Record<number, string> = {};
    for (const ayah of parsed.data.data.ayahs) {
      map[ayah.numberInSurah] = ayah.text;
    }
    tafsirCache.set(surahId, map);
    return map;
  } catch {
    return {};
  }
}

export async function loadMushafPage(pageNumber: number): Promise<MushafPageLoadResult> {
  const clampedPage = Math.max(1, Math.min(604, pageNumber));

  try {
    const cached = await getCachedMushafPageFromDb(clampedPage);
    if (cached && cached.length > 0) {
      return {
        ayahs: cached.map((a) => ({
          ...a,
          textAr: stripLeadingBasmalah(a.surahId, a.ayahNumber, a.textAr),
        })),
        fromCache: true,
        error: null,
      };
    }
  } catch {
    // Fall through to network
  }

  try {
    const response = await fetchWithTimeout(
      `https://api.alquran.cloud/v1/page/${clampedPage}/quran-uthmani`,
    );
    if (!response.ok) {
      return {
        ayahs: [],
        fromCache: false,
        error: 'تعذّر تحميل الصفحة حالياً. يُرجى المحاولة مرة أخرى.',
      };
    }
    const rawText = await response.text();
    const parsed = alQuranCloudPageResponseSchema.safeParse(JSON.parse(rawText));
    if (!parsed.success || parsed.data.code !== 200 || !parsed.data.data) {
      return {
        ayahs: [],
        fromCache: false,
        error: 'تعذّر تحميل الصفحة حالياً. يُرجى المحاولة مرة أخرى.',
      };
    }

    const ayahs: MushafPageAyah[] = parsed.data.data.ayahs.map((a) => ({
      surahId: a.surah.number,
      surahNameAr: a.surah.name,
      ayahNumber: a.numberInSurah,
      textAr: stripLeadingBasmalah(a.surah.number, a.numberInSurah, a.text),
      juz: a.juz,
      page: a.page,
    }));

    await saveCachedMushafPageToDb(
      clampedPage,
      ayahs,
      'api.alquran.cloud (Madinah Mushaf 1-604 Uthmani)',
    );

    return { ayahs, fromCache: false, error: null };
  } catch {
    return {
      ayahs: [],
      fromCache: false,
      error: 'يلزم الاتصال بالإنترنت لتحميل هذه الصفحة.',
    };
  }
}

export interface OfflineDownloadProgress {
  completed: number;
  total: number;
  currentSurahId: number;
  failedCount: number;
}

export interface OfflineDownloadSummary {
  downloadedIds: number[];
  failedIds: number[];
  cancelled: boolean;
}

export async function getAvailableOfflineSurahIds(): Promise<number[]> {
  const bundledIds = SURAHS.filter(
    (s) => s.ayahs.length === s.totalAyahs && s.ayahs.length > 0,
  ).map((s) => s.id);
  const cachedIds = await getCachedSurahIdsFromDb();
  return Array.from(new Set([...bundledIds, ...cachedIds])).sort((a, b) => a - b);
}

export async function downloadSurahsForOffline(
  surahIds: readonly number[],
  options?: {
    onProgress?: (progress: OfflineDownloadProgress) => void;
    signal?: AbortSignal;
  },
): Promise<OfflineDownloadSummary> {
  const uniqueIds = Array.from(new Set(surahIds));
  const total = uniqueIds.length;
  const downloadedIds: number[] = [];
  const failedIds: number[] = [];

  for (let i = 0; i < total; i += 1) {
    if (options?.signal?.aborted) {
      return { downloadedIds, failedIds, cancelled: true };
    }
    const surahId = uniqueIds[i]!;
    options?.onProgress?.({
      completed: i,
      total,
      currentSurahId: surahId,
      failedCount: failedIds.length,
    });

    const res = await loadVerifiedSurahAyahs(surahId);
    if (!res.error && res.ayahs.length > 0) {
      downloadedIds.push(surahId);
    } else {
      failedIds.push(surahId);
    }

    options?.onProgress?.({
      completed: i + 1,
      total,
      currentSurahId: surahId,
      failedCount: failedIds.length,
    });
  }

  return {
    downloadedIds,
    failedIds,
    cancelled: Boolean(options?.signal?.aborted),
  };
}
