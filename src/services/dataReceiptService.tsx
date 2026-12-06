import React from 'react';
import { View, Text, StyleSheet, Image, Platform } from 'react-native';
import { captureRef } from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { TransactionRecord } from '@/constants/mockData';
import { getCachedPlans, DataPlan } from '@/services/dataService';
import { SCREEN_ASSETS } from '../../assets/screenAssets';

export interface DataBundleDetailsInput {
  rawLabel?: string | null;
  category?: string | null;
  fallbackDuration?: string | null;
  network?: string | null;
  planCode?: string | null;
  providerResponse?: Record<string, any> | null;
  cachedPlans?: DataPlan[] | null;
}

export interface ResolvedDataBundleDetails {
  network: string;
  capacity: string;
  bundleType: string;
  duration: string;
  headline: string;
  planDisplay: string;
}

const GENERIC_LABELS = new Set([
  '',
  'data',
  'data bundle',
  'data purchase',
  'purchase',
  'mtn data',
  'airtel data',
  'glo data',
  '9mobile data',
  'mtn data (bundle)',
  'airtel data (bundle)',
  'glo data (bundle)',
  '9mobile data (bundle)',
]);

export function stripPriceText(value: string): string {
  return value
    .replace(/[-–—•|]?\s*(?:₦|NGN)\s*[\d,]+(?:\.\d+)?/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeCapacity(raw: string): string {
  const speedMatch = raw.match(/(\d+(?:\.\d+)?)\s*(MBPS|GBPS|KBPS)/i);
  if (speedMatch) {
    const num = speedMatch[1].replace(/\.0+$/, '');
    return `${num} ${speedMatch[2].toUpperCase()}`;
  }
  const sizeMatch = raw.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB)/i);
  if (sizeMatch) {
    const num = sizeMatch[1].replace(/\.0+$/, '');
    return `${num}${sizeMatch[2].toUpperCase()}`;
  }
  return '';
}

function normalizeDurationToken(raw: string): string {
  const cleaned = raw.trim().replace(/^[-–—•(\s]+|[-–—•)\s]+$/g, '').trim();
  if (!cleaned) return '';

  const numUnit = cleaned.match(
    /^(\d+)\s*(hrs?|hours?|days?|wks?|weeks?|months?|yrs?|years?)$/i,
  );
  if (numUnit) {
    const count = Number(numUnit[1]);
    const unitRaw = numUnit[2].toLowerCase();
    let unit = 'Days';
    if (unitRaw.startsWith('h')) unit = count === 1 ? 'Hour' : 'Hours';
    else if (unitRaw.startsWith('d')) unit = count === 1 ? 'Day' : 'Days';
    else if (unitRaw.startsWith('w')) unit = count === 1 ? 'Week' : 'Weeks';
    else if (unitRaw.startsWith('m')) unit = count === 1 ? 'Month' : 'Months';
    else if (unitRaw.startsWith('y')) unit = count === 1 ? 'Year' : 'Years';
    return `${count} ${unit}`;
  }

  const wordMatch = cleaned.match(
    /^(hourly|daily|weekly|bi-?weekly|monthly|quarterly|yearly|annual|weekend|night|sunday|2-?days?)$/i,
  );
  if (wordMatch) {
    const word = wordMatch[1].toLowerCase();
    if (word === 'biweekly' || word === 'bi-weekly') return 'Bi-Weekly';
    if (word === '2days' || word === '2-days' || word === '2-day') return '2 Days';
    return word.charAt(0).toUpperCase() + word.slice(1);
  }

  return '';
}

export function extractPlanDuration(rawLabel: string, fallbackDuration?: string | null): string {
  const label = stripPriceText(rawLabel || '');

  const numericDuration = label.match(
    /\b(\d+\s*(?:hrs?|hours?|days?|wks?|weeks?|months?|yrs?|years?))\b/i,
  );
  if (numericDuration) {
    const normalized = normalizeDurationToken(numericDuration[1]);
    if (normalized) return normalized;
  }

  const wordDuration = label.match(
    /\b(hourly|daily|weekly|bi-?weekly|monthly|quarterly|yearly|annual|weekend|night|sunday)\b/i,
  );
  if (wordDuration) {
    const normalized = normalizeDurationToken(wordDuration[1]);
    if (normalized) return normalized;
  }

  if (label.includes(' - ')) {
    const parts = label.split(' - ');
    const tail = parts[parts.length - 1]?.trim() || '';
    const normalizedTail = normalizeDurationToken(tail);
    if (normalizedTail) return normalizedTail;
    if (tail && tail.length <= 24 && !/\b(sme|gifting|corporate|direct|general)\b/i.test(tail)) {
      return tail;
    }
  }

  if (fallbackDuration && fallbackDuration.toLowerCase() !== 'available') {
    const normFallback = normalizeDurationToken(fallbackDuration);
    if (normFallback) return normFallback;
    return stripPriceText(fallbackDuration);
  }

  return '';
}

export function extractBundleType(
  rawLabel: string,
  category?: string | null,
  providerType?: string | null,
): string {
  const combined = `${rawLabel || ''} ${providerType || ''} ${category || ''}`.trim();

  if (/corporate\s*gifting|corp\s*gifting|\bcg\b/i.test(combined)) return 'Corporate Gifting';
  if (/\bsme\s*2\b/i.test(combined)) return 'SME 2 Data';
  if (/\bsme\b/i.test(combined)) return 'SME Data';
  if (/gifting/i.test(combined)) return 'Gifting Data';
  if (/direct/i.test(combined)) return 'Direct Data';
  if (/awoof/i.test(combined)) return 'Awoof Data';
  if (/data\s*share|\bshare\b/i.test(combined)) return 'Data Share';
  if (/broad\s*band|router|mifi|\bodu\b/i.test(combined)) return 'Broadband Data';
  if (/social/i.test(combined)) return 'Social Bundle';
  if (/general/i.test(combined)) return 'General Data';

  return 'Standard Data';
}

function isMeaningfulLabel(label?: string | null): boolean {
  if (!label) return false;
  const cleaned = stripPriceText(label).toLowerCase();
  if (!cleaned || GENERIC_LABELS.has(cleaned)) return false;
  if (/^(mtn|airtel|glo|9mobile)\s+data(\s*\((bundle|general|sme|gifting|corporate|direct)\))?$/i.test(cleaned)) {
    return false;
  }
  return true;
}

export function resolveDataBundleDetails(input: DataBundleDetailsInput): ResolvedDataBundleDetails {
  const pr = (input.providerResponse && typeof input.providerResponse === 'object'
    ? input.providerResponse
    : {}) as Record<string, any>;
  const prData = (pr.data && typeof pr.data === 'object' ? pr.data : {}) as Record<string, any>;

  const rawNet = String(
    input.network ||
      pr.network_name ||
      prData.network_name ||
      (typeof input.rawLabel === 'string' ? input.rawLabel.match(/\b(MTN|AIRTEL|GLO|9MOBILE)\b/i)?.[1] : '') ||
      'DATA',
  )
    .trim()
    .toUpperCase();

  let chosenLabel = isMeaningfulLabel(input.rawLabel) ? stripPriceText(String(input.rawLabel)) : '';
  let chosenCategory = input.category || '';
  let chosenFallbackDuration = input.fallbackDuration || '';

  const cachedList = input.cachedPlans ?? (rawNet ? getCachedPlans(rawNet) : null);

  if (!chosenLabel && input.planCode && Array.isArray(cachedList) && cachedList.length > 0) {
    const codeStr = String(input.planCode).trim();
    const codeSuffix = codeStr.includes(':') ? codeStr.split(':').pop()! : codeStr;
    const matched = cachedList.find(
      (p) =>
        p.id === codeStr ||
        p.id.endsWith(`:${codeSuffix}`) ||
        p.id.endsWith(`-${codeSuffix}`),
    );
    if (matched) {
      chosenLabel = stripPriceText(matched.dataAmount);
      chosenCategory = chosenCategory || matched.planType || matched.type || '';
      chosenFallbackDuration = chosenFallbackDuration || matched.validity || '';
    }
  }

  if (!chosenLabel) {
    const prPlanCandidate = [
      pr.plan_label,
      pr.plan_name,
      pr.dataplan,
      pr.plan,
      pr.package,
      prData.plan_label,
      prData.plan_name,
      prData.dataplan,
      prData.plan,
      prData.package,
    ].find((v) => typeof v === 'string' && isMeaningfulLabel(v)) as string | undefined;

    if (prPlanCandidate) {
      chosenLabel = stripPriceText(prPlanCandidate);
    } else {
      const apiText = String(
        pr.api_response || pr.message || pr.msg || pr.response_description || prData.api_response || prData.message || '',
      );
      const capFromText = normalizeCapacity(apiText);
      const durFromText = extractPlanDuration(apiText);
      if (capFromText) {
        chosenLabel = durFromText ? `${capFromText} - ${durFromText}` : capFromText;
      }
    }
  }

  const prDurationCandidate = [
    pr.month_validate,
    pr.validity,
    pr.duration,
    prData.month_validate,
    prData.validity,
    prData.duration,
  ].find((v) => typeof v === 'string' && v.trim().length > 0) as string | undefined;

  const prTypeCandidate = [
    pr.plan_type,
    pr.data_type,
    prData.plan_type,
    prData.data_type,
  ].find((v) => typeof v === 'string' && v.trim().length > 0) as string | undefined;

  const capacity = normalizeCapacity(chosenLabel);
  const rawDuration = extractPlanDuration(chosenLabel, chosenFallbackDuration || prDurationCandidate);
  const duration = rawDuration || (capacity ? '30 Days' : 'As per plan');
  const bundleType = extractBundleType(chosenLabel, chosenCategory, prTypeCandidate);

  let headline = '';
  if (capacity && rawDuration) {
    headline = /^\d/.test(rawDuration) ? `${capacity} • ${rawDuration}` : `${capacity} ${rawDuration}`;
  } else if (capacity) {
    headline = `${capacity} • ${duration}`;
  } else if (chosenLabel) {
    headline = chosenLabel;
  } else {
    headline = `${rawNet} Data Bundle`;
  }

  const planDisplay = chosenLabel || (capacity ? `${capacity} (${duration})` : `${rawNet} ${bundleType}`);

  return {
    network: rawNet,
    capacity,
    bundleType,
    duration,
    headline,
    planDisplay,
  };
}

export function getTransactionDataDetails(tx: TransactionRecord): ResolvedDataBundleDetails {
  const meta = tx.metadata || {};
  return resolveDataBundleDetails({
    rawLabel: tx.planName || meta.plan_label || tx.title,
    category: tx.bundleType || meta.bundle_type || meta.category,
    fallbackDuration: tx.duration || meta.duration,
    network: tx.network ? String(tx.network) : meta.network,
    planCode: meta.plan_code,
    providerResponse: tx.providerResponse || meta.provider_response,
  });
}

export function formatExactTimestamp(value?: string | number | Date | null): string {
  const dateObj =
    value instanceof Date
      ? value
      : value != null && value !== ''
        ? new Date(value)
        : new Date();

  if (Number.isNaN(dateObj.getTime())) {
    return typeof value === 'string' && value.trim() ? value : new Date().toLocaleString('en-GB');
  }

  const datePart = dateObj.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timePart = dateObj.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

  return `${datePart} • ${timePart}`;
}

function getCarrierLogoAndColor(network: string) {
  const net = network.toUpperCase();
  if (net.includes('MTN')) return { color: '#FFCC00', logo: SCREEN_ASSETS.mtnLogo };
  if (net.includes('AIRTEL')) return { color: '#E60000', logo: SCREEN_ASSETS.airtelLogo };
  if (net.includes('GLO')) return { color: '#00843D', logo: SCREEN_ASSETS.gloLogo };
  if (net.includes('9MOBILE')) return { color: '#84BD00', logo: SCREEN_ASSETS.ninemobileLogo };
  return { color: '#2563EB', logo: SCREEN_ASSETS.logoEmblem };
}

export type DataReceiptViewHandle = React.ComponentRef<typeof View>;

export interface DataReceiptCaptureViewProps {
  transaction: TransactionRecord;
}

/**
 * High-contrast printable Data Bundle Receipt Card (Strictly NO Price).
 * Designed to be captured into a PNG image via react-native-view-shot.
 */
export const DataReceiptCaptureView = React.forwardRef<DataReceiptViewHandle, DataReceiptCaptureViewProps>(
  ({ transaction }, ref) => {
    const details = getTransactionDataDetails(transaction);
    const carrier = getCarrierLogoAndColor(details.network);
    const exactDate =
      transaction.date && transaction.date.includes('•')
        ? transaction.date
        : formatExactTimestamp(transaction.timestamp || Date.now());

    const statusBadge =
      transaction.status === 'SUCCESSFUL'
        ? { bg: '#DCFCE7', color: '#15803D', label: 'DELIVERED' }
        : transaction.status === 'PENDING'
          ? { bg: '#FEF3C7', color: '#B45309', label: 'PROCESSING' }
          : { bg: '#FFE4E6', color: '#BE123C', label: 'FAILED' };

    const rows = [
      { label: 'Network Operator', value: details.network },
      { label: 'Data Plan', value: details.planDisplay },
      { label: 'Bundle Type', value: details.bundleType },
      { label: 'Duration / Validity', value: details.duration, accent: true },
      { label: 'Recipient Number', value: transaction.recipient || 'N/A', highlight: true, mono: true },
      { label: 'Status', value: transaction.status || 'SUCCESSFUL' },
      { label: 'Reference ID', value: String(transaction.reference || transaction.id || 'N/A'), mono: true },
      { label: 'Date & Time', value: exactDate },
    ];

    return (
      <View ref={ref} collapsable={false} style={captureStyles.outerFrame}>
        <View collapsable={false} style={captureStyles.card}>
          {/* Top Accent Bar */}
          <View style={captureStyles.topAccentBar} />

          {/* Header */}
          <View style={captureStyles.headerRow}>
            <View style={captureStyles.brandLeft}>
              <View style={captureStyles.brandLogoBox}>
                <Image source={SCREEN_ASSETS.logoEmblem} style={captureStyles.brandLogo} resizeMode="contain" />
              </View>
              <View>
                <Text style={captureStyles.brandTitle}>ABBAKANO DATA SUB</Text>
                <Text style={captureStyles.brandSub}>Data Bundle Delivery Receipt</Text>
              </View>
            </View>
            <View style={[captureStyles.statusPill, { backgroundColor: statusBadge.bg }]}>
              <Text style={[captureStyles.statusPillText, { color: statusBadge.color }]}>
                {statusBadge.label}
              </Text>
            </View>
          </View>

          {/* Hero Bundle Callout (Strictly NO Price!) */}
          <View style={captureStyles.heroBox}>
            <View style={[captureStyles.carrierCircle, { backgroundColor: carrier.color }]}>
              <Image source={carrier.logo} style={captureStyles.carrierLogo} resizeMode="contain" />
            </View>
            <Text style={captureStyles.heroEyebrow}>{details.network} DATA BUNDLE</Text>
            <Text style={captureStyles.heroHeadline} numberOfLines={2}>
              {details.headline}
            </Text>
            <Text style={captureStyles.heroMeta}>
              {details.bundleType}  •  Validity: {details.duration}
            </Text>
          </View>

          {/* Perforated Divider */}
          <View style={captureStyles.dashedDivider} />

          {/* Details Table */}
          <View style={captureStyles.rowsContainer}>
            {rows.map((row, index) => (
              <View
                key={row.label}
                style={[
                  captureStyles.row,
                  index < rows.length - 1 && captureStyles.rowBorder,
                ]}
              >
                <Text style={captureStyles.rowLabel}>{row.label}</Text>
                <Text
                  style={[
                    captureStyles.rowValue,
                    row.highlight && { color: '#1D4ED8' },
                    row.accent && { color: '#15803D' },
                    row.mono && captureStyles.monoText,
                  ]}
                  numberOfLines={2}
                >
                  {row.value}
                </Text>
              </View>
            ))}
          </View>

          {/* Footer */}
          <View style={captureStyles.footer}>
            <Text style={captureStyles.footerTitle}>
              Verified Instant Delivery  •  AbbaKano DataSub Portal
            </Text>
            <Text style={captureStyles.footerSub}>
              Thank you for choosing AbbaKano Investments Limited
            </Text>
          </View>
        </View>
      </View>
    );
  },
);
DataReceiptCaptureView.displayName = 'DataReceiptCaptureView';

export async function shareDataReceiptAsImage(
  viewRef: React.RefObject<DataReceiptViewHandle | null>,
  transaction: TransactionRecord,
): Promise<void> {
  if (!viewRef.current) {
    throw new Error('Receipt view is still preparing. Please try again.');
  }

  const uri = await captureRef(viewRef as any, {
    format: 'png',
    quality: 1,
    result: 'tmpfile',
  });

  const available = await Sharing.isAvailableAsync();
  if (!available) {
    throw new Error('Image sharing is not available on this device.');
  }

  await Sharing.shareAsync(uri, {
    mimeType: 'image/png',
    dialogTitle: `Share ${transaction.network || 'Data'} Bundle Receipt`,
    UTI: 'public.png',
  });
}

export async function downloadDataReceiptAsImage(
  viewRef: React.RefObject<DataReceiptViewHandle | null>,
  transaction: TransactionRecord,
): Promise<{ saved: boolean; message: string }> {
  if (!viewRef.current) {
    throw new Error('Receipt view is still preparing. Please try again.');
  }

  const safeRef = String(transaction.reference || transaction.id || Date.now()).replace(
    /[^A-Za-z0-9_-]/g,
    '',
  );
  const fileName = `AbbaKano_Data_Receipt_${safeRef}`;

  if (Platform.OS === 'android' && FileSystem.StorageAccessFramework) {
    const base64 = await captureRef(viewRef as any, {
      format: 'png',
      quality: 1,
      result: 'base64',
    });

    const initialDir = FileSystem.StorageAccessFramework.getUriForDirectoryInRoot('Download');
    const permissions = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync(
      initialDir,
    );

    if (!permissions.granted) {
      return { saved: false, message: '' };
    }

    const fileUri = await FileSystem.StorageAccessFramework.createFileAsync(
      permissions.directoryUri,
      fileName,
      'image/png',
    );
    await FileSystem.StorageAccessFramework.writeAsStringAsync(fileUri, base64, {
      encoding: FileSystem.EncodingType.Base64,
    });

    return { saved: true, message: 'Receipt image saved to device!' };
  }

  // On iOS (or fallback), open native share sheet where "Save Image" / "Save to Files" is native
  const uri = await captureRef(viewRef as any, {
    format: 'png',
    quality: 1,
    result: 'tmpfile',
  });
  await Sharing.shareAsync(uri, {
    mimeType: 'image/png',
    dialogTitle: 'Save Data Receipt Image',
    UTI: 'public.png',
  });
  return { saved: true, message: 'Receipt image ready!' };
}

const captureStyles = StyleSheet.create({
  outerFrame: {
    width: 400,
    backgroundColor: '#F1F5F9',
    padding: 16,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    overflow: 'hidden',
    paddingBottom: 18,
  },
  topAccentBar: {
    height: 6,
    width: '100%',
    backgroundColor: '#2563EB',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 14,
  },
  brandLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  brandLogoBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandLogo: {
    width: 28,
    height: 28,
  },
  brandTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: 0.2,
  },
  brandSub: {
    fontSize: 10.5,
    fontWeight: '600',
    color: '#64748B',
    marginTop: 1,
  },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statusPillText: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  heroBox: {
    marginHorizontal: 20,
    backgroundColor: '#F8FAFC',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 16,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  carrierCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 6,
    marginBottom: 8,
  },
  carrierLogo: {
    width: 24,
    height: 24,
  },
  heroEyebrow: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748B',
    letterSpacing: 0.8,
  },
  heroHeadline: {
    fontSize: 22,
    fontWeight: '800',
    color: '#0F172A',
    marginTop: 4,
    textAlign: 'center',
  },
  heroMeta: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563EB',
    marginTop: 5,
    textAlign: 'center',
  },
  dashedDivider: {
    marginHorizontal: 20,
    marginVertical: 16,
    borderBottomWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: '#CBD5E1',
  },
  rowsContainer: {
    paddingHorizontal: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    gap: 12,
  },
  rowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  rowLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#64748B',
    flexShrink: 0,
  },
  rowValue: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0F172A',
    textAlign: 'right',
    flex: 1,
  },
  monoText: {
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    fontSize: 11.5,
  },
  footer: {
    marginTop: 14,
    marginHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    alignItems: 'center',
  },
  footerTitle: {
    fontSize: 10,
    fontWeight: '700',
    color: '#475569',
    textAlign: 'center',
  },
  footerSub: {
    fontSize: 9.5,
    fontWeight: '500',
    color: '#94A3B8',
    marginTop: 2,
    textAlign: 'center',
  },
});
