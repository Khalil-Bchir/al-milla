import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SURAHS, getSurahById, toArabicDigits } from '@al-milla/core';

type SurahItem = (typeof SURAHS)[number];
import { useMilla } from '../../context/MillaContext';
import {
  downloadSurahsForOffline,
  getAvailableOfflineSurahIds,
  type OfflineDownloadProgress,
} from '../../services/quran';
import { MIN_TOUCH_TARGET, RADII, SPACING } from '../../theme/tokens';

interface OfflineSurahsModalProps {
  visible: boolean;
  onClose: () => void;
  downloadedIds: ReadonlySet<number>;
  onDownloadedIdsChange: (nextIds: number[]) => void;
}

export function OfflineSurahsModal({
  visible,
  onClose,
  downloadedIds,
  onDownloadedIdsChange,
}: OfflineSurahsModalProps) {
  const { theme } = useMilla();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [isDownloading, setIsDownloading] = useState(false);
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [feedbackTone, setFeedbackTone] = useState<'success' | 'neutral' | 'error'>('neutral');
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!visible) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      setIsDownloading(false);
      setProgress(null);
      return;
    }
    setFeedbackMessage(null);
    setSearchQuery('');
    setSelectedIds(new Set());
  }, [visible]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const filteredSurahs = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return SURAHS;
    return SURAHS.filter((s) => {
      const arabicNum = toArabicDigits(s.id);
      return (
        s.nameAr.includes(q) ||
        String(s.id) === q ||
        arabicNum.includes(q)
      );
    });
  }, [searchQuery]);

  const notDownloadedIds = useMemo(
    () => SURAHS.filter((s) => !downloadedIds.has(s.id)).map((s) => s.id),
    [downloadedIds],
  );

  const juzAmmaPendingIds = useMemo(
    () => SURAHS.filter((s) => s.id >= 78 && !downloadedIds.has(s.id)).map((s) => s.id),
    [downloadedIds],
  );

  const toggleSurahSelection = (surahId: number) => {
    if (isDownloading || downloadedIds.has(surahId)) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(surahId)) {
        next.delete(surahId);
      } else {
        next.add(surahId);
      }
      return next;
    });
  };

  const handleSelectJuzAmma = () => {
    if (isDownloading) return;
    setSelectedIds(new Set(juzAmmaPendingIds));
    setFeedbackMessage(null);
  };

  const handleSelectAll = () => {
    if (isDownloading) return;
    setSelectedIds(new Set(notDownloadedIds));
    setFeedbackMessage(null);
  };

  const handleClearSelection = () => {
    if (isDownloading) return;
    setSelectedIds(new Set());
  };

  const handleClose = () => {
    if (isDownloading) {
      abortControllerRef.current?.abort();
    }
    onClose();
  };

  const handleCancelDownload = () => {
    abortControllerRef.current?.abort();
  };

  const handleStartDownload = async () => {
    if (isDownloading || selectedIds.size === 0) return;

    const idsToDownload = Array.from(selectedIds).sort((a, b) => a - b);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsDownloading(true);
    setFeedbackMessage(null);
    setProgress({
      completed: 0,
      total: idsToDownload.length,
      currentSurahId: idsToDownload[0] ?? 1,
      failedCount: 0,
    });

    try {
      const summary = await downloadSurahsForOffline(idsToDownload, {
        signal: controller.signal,
        onProgress: (nextProgress) => {
          setProgress(nextProgress);
          if (nextProgress.completed > 0) {
            void getAvailableOfflineSurahIds().then((latestIds) => {
              onDownloadedIdsChange(latestIds);
            });
          }
        },
      });

      const refreshedIds = await getAvailableOfflineSurahIds();
      onDownloadedIdsChange(refreshedIds);
      const refreshedSet = new Set(refreshedIds);
      setSelectedIds((prev) => {
        const next = new Set<number>();
        for (const id of prev) {
          if (!refreshedSet.has(id)) next.add(id);
        }
        return next;
      });

      if (summary.cancelled) {
        setFeedbackTone('neutral');
        setFeedbackMessage('تم إيقاف التحميل. السور المكتملة محفوظة على جهازك.');
      } else if (summary.failedIds.length > 0) {
        setFeedbackTone('error');
        setFeedbackMessage(
          'تعذّر تحميل بعض السور. تحقّق من اتصالك بالإنترنت وحاول مرة أخرى.',
        );
      } else {
        setFeedbackTone('success');
        setFeedbackMessage('تم تحميل السور المحددة بنجاح — أصبحت جاهزة دون اتصال.');
      }
    } finally {
      abortControllerRef.current = null;
      setIsDownloading(false);
      setProgress(null);
    }
  };

  const currentDownloadingSurahName = progress
    ? getSurahById(progress.currentSurahId).nameAr
    : '';
  const progressRatio =
    progress && progress.total > 0
      ? Math.min(1, Math.max(0, progress.completed / progress.total))
      : 0;

  const renderSurahItem = ({ item }: { item: SurahItem }) => {
    const isDownloaded = downloadedIds.has(item.id);
    const isSelected = selectedIds.has(item.id);

    return (
      <Pressable
        disabled={isDownloading || isDownloaded}
        onPress={() => toggleSurahSelection(item.id)}
        style={[
          styles.surahRow,
          {
            backgroundColor: isSelected ? `${theme.primary}12` : theme.background,
            borderColor: isSelected ? theme.primary : theme.border,
          },
        ]}
        accessibilityRole="button"
      >
        <View style={[styles.surahNumBadge, { backgroundColor: theme.secondary }]}>
          <Text style={[styles.surahNumText, { color: theme.primary }]}>
            {toArabicDigits(item.id)}
          </Text>
        </View>

        <View style={styles.surahMeta}>
          <Text style={[styles.surahName, { color: theme.foreground }]}>{item.nameAr}</Text>
          <Text style={[styles.surahAyahs, { color: theme.mutedForeground }]}>
            {toArabicDigits(item.totalAyahs)} آية
          </Text>
        </View>

        {isDownloaded ? (
          <View style={[styles.downloadedPill, { backgroundColor: theme.secondary }]}>
            <Ionicons name="checkmark-circle" size={16} color={theme.primary} />
            <Text style={[styles.downloadedText, { color: theme.primary }]}>محمّلة</Text>
          </View>
        ) : (
          <Ionicons
            name={isSelected ? 'checkbox' : 'square-outline'}
            size={22}
            color={isSelected ? theme.primary : theme.mutedForeground}
          />
        )}
      </Pressable>
    );
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.card, borderColor: theme.border },
          ]}
        >
          <View style={styles.headerRow}>
            <View style={{ flex: 1, alignItems: 'flex-end', gap: 2 }}>
              <Text style={[styles.title, { color: theme.foreground }]}>
                تحميل السور دون اتصال
              </Text>
              <Text style={[styles.subtitle, { color: theme.mutedForeground }]}>
                تم تحميل {toArabicDigits(downloadedIds.size)} من ١١٤ سورة
              </Text>
            </View>
            <Pressable
              onPress={handleClose}
              style={[
                styles.closeBtn,
                { borderColor: theme.border, backgroundColor: theme.background },
              ]}
              accessibilityRole="button"
              accessibilityLabel="إغلاق"
            >
              <Ionicons name="close" size={18} color={theme.foreground} />
            </Pressable>
          </View>

          <View
            style={[
              styles.searchWrap,
              { borderColor: theme.border, backgroundColor: theme.background },
            ]}
          >
            <Ionicons name="search-outline" size={18} color={theme.mutedForeground} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="ابحث عن سورة..."
              placeholderTextColor={theme.mutedForeground}
              style={[styles.searchInput, { color: theme.foreground }]}
              textAlign="right"
            />
          </View>

          <View style={styles.quickRow}>
            <Pressable
              disabled={isDownloading || juzAmmaPendingIds.length === 0}
              onPress={handleSelectJuzAmma}
              style={[
                styles.quickPill,
                {
                  borderColor: theme.border,
                  backgroundColor: theme.secondary,
                  opacity: isDownloading || juzAmmaPendingIds.length === 0 ? 0.45 : 1,
                },
              ]}
              accessibilityRole="button"
            >
              <Text style={[styles.quickPillText, { color: theme.primary }]}>جزء عمّ</Text>
            </Pressable>

            <Pressable
              disabled={isDownloading || notDownloadedIds.length === 0}
              onPress={handleSelectAll}
              style={[
                styles.quickPill,
                {
                  borderColor: theme.border,
                  backgroundColor: theme.secondary,
                  opacity: isDownloading || notDownloadedIds.length === 0 ? 0.45 : 1,
                },
              ]}
              accessibilityRole="button"
            >
              <Text style={[styles.quickPillText, { color: theme.primary }]}>تحديد الكل</Text>
            </Pressable>

            {selectedIds.size > 0 ? (
              <Pressable
                disabled={isDownloading}
                onPress={handleClearSelection}
                style={[
                  styles.quickPill,
                  {
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                    opacity: isDownloading ? 0.45 : 1,
                  },
                ]}
                accessibilityRole="button"
              >
                <Text style={[styles.quickPillText, { color: theme.mutedForeground }]}>
                  إلغاء التحديد
                </Text>
              </Pressable>
            ) : null}
          </View>

          <FlatList
            data={filteredSurahs}
            keyExtractor={(item) => String(item.id)}
            renderItem={renderSurahItem}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
          />

          <View style={[styles.footer, { borderTopColor: theme.border }]}>
            {feedbackMessage ? (
              <View
                style={[
                  styles.feedbackBanner,
                  {
                    backgroundColor:
                      feedbackTone === 'error' ? `${theme.destructive}14` : theme.secondary,
                    borderColor: feedbackTone === 'error' ? theme.destructive : theme.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.feedbackText,
                    {
                      color:
                        feedbackTone === 'error' ? theme.destructive : theme.foreground,
                    },
                  ]}
                >
                  {feedbackMessage}
                </Text>
              </View>
            ) : null}

            {isDownloading && progress ? (
              <View style={styles.progressBox}>
                <View style={styles.progressHeader}>
                  <ActivityIndicator size="small" color={theme.primary} />
                  <Text style={[styles.progressLabel, { color: theme.foreground }]}>
                    جاري تحميل سورة {currentDownloadingSurahName} (
                    {toArabicDigits(progress.completed)} من {toArabicDigits(progress.total)})...
                  </Text>
                </View>

                <View style={[styles.progressTrack, { backgroundColor: theme.muted }]}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        backgroundColor: theme.primary,
                        width: `${Math.round(progressRatio * 100)}%`,
                      },
                    ]}
                  />
                </View>

                <Pressable
                  onPress={handleCancelDownload}
                  style={[
                    styles.stopBtn,
                    { borderColor: theme.border, backgroundColor: theme.background },
                  ]}
                  accessibilityRole="button"
                >
                  <Ionicons name="stop-circle-outline" size={18} color={theme.destructive} />
                  <Text style={[styles.stopBtnText, { color: theme.destructive }]}>إيقاف</Text>
                </Pressable>
              </View>
            ) : (
              <Pressable
                disabled={selectedIds.size === 0}
                onPress={() => void handleStartDownload()}
                style={[
                  styles.primaryBtn,
                  {
                    backgroundColor: theme.primary,
                    opacity: selectedIds.size === 0 ? 0.45 : 1,
                  },
                ]}
                accessibilityRole="button"
              >
                <Ionicons
                  name="cloud-download-outline"
                  size={20}
                  color={theme.primaryForeground}
                />
                <Text style={[styles.primaryBtnText, { color: theme.primaryForeground }]}>
                  تحميل المحدد ({toArabicDigits(selectedIds.size)})
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: RADII.hero,
    borderTopRightRadius: RADII.hero,
    borderWidth: 1,
    padding: SPACING.xl,
    maxHeight: '88%',
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  title: { fontSize: 17, fontWeight: '700' },
  subtitle: { fontSize: 12 },
  closeBtn: {
    width: MIN_TOUCH_TARGET,
    height: MIN_TOUCH_TARGET,
    borderRadius: RADII.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: MIN_TOUCH_TARGET,
    borderRadius: RADII.control,
    borderWidth: 1,
    paddingHorizontal: 12,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 8,
  },
  quickRow: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 8,
  },
  quickPill: {
    minHeight: 36,
    borderRadius: RADII.pill,
    borderWidth: 1,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickPillText: { fontSize: 12, fontWeight: '700' },
  listContent: { gap: 8, paddingVertical: 4 },
  surahRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    borderRadius: RADII.control,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 54,
  },
  surahNumBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  surahNumText: { fontSize: 12, fontWeight: '700' },
  surahMeta: { flex: 1, alignItems: 'flex-end', gap: 2 },
  surahName: { fontSize: 14, fontWeight: '700' },
  surahAyahs: { fontSize: 11 },
  downloadedPill: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    borderRadius: RADII.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  downloadedText: { fontSize: 11, fontWeight: '700' },
  footer: {
    borderTopWidth: 1,
    paddingTop: 12,
    gap: 10,
  },
  feedbackBanner: {
    borderRadius: RADII.control,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  feedbackText: { fontSize: 12, textAlign: 'center', lineHeight: 18 },
  progressBox: { gap: 10 },
  progressHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
  },
  progressLabel: { flex: 1, fontSize: 13, fontWeight: '600', textAlign: 'right' },
  progressTrack: { height: 7, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  stopBtn: {
    minHeight: MIN_TOUCH_TARGET,
    borderRadius: RADII.control,
    borderWidth: 1,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  stopBtnText: { fontSize: 13, fontWeight: '700' },
  primaryBtn: {
    minHeight: 50,
    borderRadius: RADII.control,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700' },
});
