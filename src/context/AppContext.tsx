import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { Appearance, AppState, AppStateStatus } from 'react-native';
import {
  VirtualAccount,
  TransactionRecord,
  KycTierInfo,
  MOCK_KYC_TIERS,
} from '@/constants/mockData';
import { getPalette, setActiveThemeMode, PaletteType } from '@/constants/theme';
import { supabase, extractFunctionError } from '@/lib/supabase';
import { getCachedPlans, preloadDataPlans } from '@/services/dataService';
import { formatExactTimestamp, resolveDataBundleDetails } from '@/services/dataReceiptService';
import { useAuth, AuthUser } from './AuthContext';

export type ThemePreference = 'system' | 'dark' | 'light';

interface AppContextType {
  user: AuthUser;
  mainBalance: number;
  setMainBalance: React.Dispatch<React.SetStateAction<number>>;
  referralCommissionBalance: number;
  isBalanceMasked: boolean;
  toggleBalanceMask: () => void;
  virtualAccounts: VirtualAccount[];
  loadVirtualAccounts: () => Promise<void>;
  requiresNin: boolean;
  generateVirtualAccountsWithNin: (nin: string) => Promise<{ success: boolean; accounts?: VirtualAccount[]; error?: string }>;
  transactions: TransactionRecord[];
  kycTiers: KycTierInfo[];
  refreshData: (force?: boolean) => Promise<void>;
  withdrawCommission: () => Promise<boolean>;
  updateKycTier: (tier: KycTierInfo | KycTierInfo['tier']) => void;
  unreadNotifications: number;
  clearNotifications: () => void;
  // Theme
  themePreference: ThemePreference;
  effectiveTheme: 'dark' | 'light';
  isDark: boolean;
  setThemePreference: (pref: ThemePreference) => void;
  cycleTheme: () => void;
  theme: PaletteType;
}

export function formatBeneficiaryAccountName(rawAccountName?: string, userFullName?: string): string {
  const PREFIX = 'ABBA KANO INVESTMENTS LMITED- ';
  const raw = (rawAccountName || '').trim();
  if (raw) {
    const namePart = raw
      .replace(/^ABBA\s*KANO\s*INVESTMENTS?\s*(?:LIMITED|LMITED)?\s*[-–:]*\s*/i, '')
      .replace(/^AbbaKano\s*[-–:]*\s*/i, '')
      .replace(/\s*\([^)]*\)$/, '')
      .trim();
    const first = namePart.split(/\s+/)[0] || '';
    if (first) {
      return `${PREFIX}${first.toUpperCase()}`;
    }
  }
  const fallbackFirst = (userFullName || 'CUSTOMER').trim().split(/\s+/)[0] || 'CUSTOMER';
  return `${PREFIX}${fallbackFirst.toUpperCase()}`;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

function mapServerTx(tx: any): TransactionRecord {
  const typeMap: Record<string, string> = {
    deposit: 'FUND_WALLET',
    data: 'DATA',
    airtime: 'AIRTIME',
    electricity: 'ELECTRICITY',
    cable_tv: 'CABLE_TV',
    commission: 'FUND_WALLET',
  };
  const rawStatus = String(tx.status || '').toLowerCase().trim();
  const txType = (typeMap[tx.type] || 'DATA') as any;
  const isDataTx = txType === 'DATA' || String(tx.transaction_type || '').toLowerCase() === 'data';

  let status: 'SUCCESSFUL' | 'PENDING' | 'FAILED' = 'PENDING';
  if (['success', 'successful', 'completed', 'delivered'].includes(rawStatus)) {
    status = 'SUCCESSFUL';
  } else if (['failed', 'rejected', 'reversed', 'cancelled'].includes(rawStatus)) {
    status = 'FAILED';
  } else if (rawStatus === 'processing' || rawStatus === 'pending') {
    const createdAtTime = tx.created_at ? new Date(tx.created_at).getTime() : 0;
    const isPastOneMinute = createdAtTime > 0 && (Date.now() - createdAtTime > 60_000);

    if (
      tx.provider_reference ||
      tx.provider_response?.status === true ||
      tx.provider_response?.status === 'success' ||
      (isDataTx && isPastOneMinute)
    ) {
      status = 'SUCCESSFUL';
    } else {
      status = 'PENDING';
    }
  }

  const rawRef = tx.reference ?? tx.id;
  const refString = rawRef != null ? String(rawRef) : `TX-${Date.now()}`;

  // Robust extraction of token, units, and details for electricity and education
  const pr = tx.provider_response && typeof tx.provider_response === 'object' ? tx.provider_response : {};
  const prData = pr.data && typeof pr.data === 'object' ? pr.data : {};
  const meta = tx.metadata && typeof tx.metadata === 'object' ? tx.metadata : {};

  const token = (
    meta.token ||
    meta.meter_token ||
    meta.electricity_token ||
    meta.pin ||
    pr.token ||
    prData.token ||
    pr.token_code ||
    prData.token_code ||
    pr.pin ||
    prData.pin ||
    ''
  ).toString().trim();

  const rawUnits = (
    meta.units ||
    meta.token_units ||
    meta.purchased_units ||
    meta.kwh ||
    pr.units ||
    prData.units ||
    pr.unit ||
    prData.unit ||
    pr.token_units ||
    prData.token_units ||
    pr.purchased_units ||
    prData.purchased_units ||
    pr.kwh ||
    prData.kwh ||
    ''
  ).toString().trim();
  const units = rawUnits ? (rawUnits.toLowerCase().includes('kwh') ? rawUnits : `${rawUnits} kWh`) : undefined;

  const serialNumber = (
    meta.serialNumber ||
    meta.serial ||
    pr.serialNumber ||
    prData.serialNumber ||
    pr.serial ||
    prData.serial ||
    ''
  ).toString().trim();

  const billerName = (
    tx.network ||
    meta.disco ||
    meta.discoName ||
    meta.biller_name ||
    meta.billerName ||
    pr.disco ||
    prData.disco ||
    pr.operator ||
    prData.operator ||
    ''
  ).toString().trim();

  const dataDetails = isDataTx
    ? resolveDataBundleDetails({
        rawLabel: tx.planLabel || meta.plan_label || tx.label,
        category: meta.category || meta.bundle_type,
        fallbackDuration: meta.duration,
        network: tx.network,
        planCode: tx.planCode || meta.plan_code,
        providerResponse: pr,
        cachedPlans: tx.network ? getCachedPlans(String(tx.network)) : null,
      })
    : null;

  const resolvedTitle = dataDetails
    ? `${dataDetails.network} ${dataDetails.headline}`
    : String(tx.label || tx.type || 'Transaction');

  return {
    id: String(tx.id ?? refString),
    reference: refString,
    type: txType,
    title: resolvedTitle,
    description: dataDetails ? dataDetails.planDisplay : String(tx.label || ''),
    amount: Number(tx.amount || 0),
    fee: 0,
    status,
    date: tx.created_at ? formatExactTimestamp(tx.created_at) : formatExactTimestamp(new Date()),
    timestamp: tx.created_at ? new Date(tx.created_at).getTime() : Date.now(),
    network: tx.network || undefined,
    recipient: String(tx.recipient || tx.account_number || ''),
    planName: dataDetails?.planDisplay,
    bundleType: dataDetails?.bundleType,
    duration: dataDetails?.duration,
    token: token || undefined,
    units,
    serialNumber: serialNumber || undefined,
    billerName: billerName || undefined,
    providerResponse: pr,
    metadata: dataDetails
      ? {
          ...meta,
          plan_label: dataDetails.planDisplay,
          bundle_type: dataDetails.bundleType,
          duration: dataDetails.duration,
          plan_code: tx.planCode || meta.plan_code,
        }
      : meta,
  };
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const contextUser: AuthUser = user || { id: 'guest', name: 'Guest', phone: '', email: null, role: 'user' };

  const [mainBalance, setMainBalance] = useState<number>(0);
  const [referralCommissionBalance, setReferralCommissionBalance] = useState<number>(0);
  const [isBalanceMasked, setIsBalanceMasked] = useState<boolean>(false);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [virtualAccounts, setVirtualAccounts] = useState<VirtualAccount[]>([]);
  const [requiresNin, setRequiresNin] = useState<boolean>(false);
  const [kycTiers, setKycTiers] = useState<KycTierInfo[]>(MOCK_KYC_TIERS);
  const [unreadNotifications, setUnreadNotifications] = useState<number>(0);

  // ── Theme State ──────────────────────────────────────────────────────────
  const [themePreference, setThemePreference] = useState<ThemePreference>('system');
  const [systemScheme, setSystemScheme] = useState<'dark' | 'light'>(
    Appearance.getColorScheme() === 'light' ? 'light' : 'dark'
  );

  useEffect(() => {
    const subscription = Appearance.addChangeListener(({ colorScheme }) => {
      setSystemScheme(colorScheme === 'light' ? 'light' : 'dark');
    });
    return () => subscription.remove();
  }, []);

  const effectiveTheme: 'dark' | 'light' =
    themePreference === 'system' ? systemScheme : themePreference;
  setActiveThemeMode(effectiveTheme);
  const theme = getPalette(effectiveTheme);

  const cycleTheme = () => {
    setThemePreference((curr) => {
      if (curr === 'system') return 'dark';
      if (curr === 'dark') return 'light';
      return 'system';
    });
  };

  // ── Battery & Performance Throttle Refs ─────────────────────────────────
  const lastRefreshRef = useRef<number>(0);
  const refreshInFlightRef = useRef<boolean>(false);
  const cancelledDepositIdsRef = useRef<Set<string>>(new Set());

  // ── Fetch Virtual Accounts (Monnify, PalmPay, etc.) with Dynamic Gateways ──
  const loadVirtualAccounts = useCallback(async () => {
    if (!user?.id) return;
    try {
      let rawAccounts: any[] = [];

      // 1. Invoke edge function
      try {
        const { data: edgeData, error: edgeError } = await supabase.functions.invoke('virtual-accounts', { body: {} });
        if (!edgeError && edgeData && Array.isArray((edgeData as any).accounts)) {
          rawAccounts.push(...(edgeData as any).accounts);
        } else if (edgeData && (edgeData as any).requiresIdentity) {
          setRequiresNin(true);
        }
      } catch (e) {
        console.warn('Edge virtual-accounts error, falling back to direct table query:', e);
      }

      // 2. Query user_virtual_accounts table directly to include all newly added gateways
      try {
        const { data: tableData } = await supabase
          .from('user_virtual_accounts')
          .select('bank_name, account_number, account_name, provider')
          .eq('user_id', user.id);

        if (Array.isArray(tableData) && tableData.length > 0) {
          const seen = new Set(
            rawAccounts.map((a: any) => String(a.accountNumber || a.account_number || '').trim())
          );
          for (const row of tableData) {
            const accNo = String(row.account_number || '').trim();
            if (accNo && !seen.has(accNo)) {
              rawAccounts.push(row);
              seen.add(accNo);
            }
          }
        }
      } catch (tableErr) {
        console.warn('Error reading user_virtual_accounts table:', tableErr);
      }

      if (rawAccounts.length > 0) {
        const userFullName = (user.fullName || user.name || 'Customer').trim();
        const mapped: VirtualAccount[] = [];
        for (const raw of rawAccounts) {
          const bankName = String(raw.bankName || raw.bank_name || 'Bank').trim();
          const accountNumber = String(raw.accountNumber || raw.account_number || '').trim();
          if (!bankName || !accountNumber) continue;
          const accountName = formatBeneficiaryAccountName(raw.accountName || raw.account_name, userFullName);
          mapped.push({
            bankName,
            accountNumber,
            accountName,
            recommended: true,
          });
        }

        if (mapped.length > 0) {
          setVirtualAccounts(mapped);
          setRequiresNin(false);
          return;
        }
      }
    } catch (err) {
      console.warn('Failed to load virtual accounts:', err);
    }
  }, [user]);

  const generateVirtualAccountsWithNin = useCallback(async (nin: string): Promise<{ success: boolean; accounts?: VirtualAccount[]; error?: string }> => {
    if (!user?.id) return { success: false, error: 'User is not authenticated.' };
    const cleanNin = nin.replace(/\D/g, '');
    if (cleanNin.length !== 11) {
      return { success: false, error: 'Please enter a valid 11-digit National Identity Number (NIN).' };
    }

    try {
      const { data, error } = await supabase.functions.invoke('virtual-accounts', {
        body: { nin: cleanNin },
      });

      if (error) {
        const readable = await extractFunctionError(error, 'Could not generate virtual accounts. Please verify your NIN.');
        return { success: false, error: readable };
      }

      const rawAccounts = (data as any)?.accounts;
      if (Array.isArray(rawAccounts) && rawAccounts.length > 0) {
        const userFullName = (user.fullName || user.name || 'Customer').trim();
        const mapped: VirtualAccount[] = [];
        for (const raw of rawAccounts) {
          const bankName = String(raw.bankName || raw.bank_name || 'Bank').trim();
          const accountNumber = String(raw.accountNumber || raw.account_number || '').trim();
          if (!bankName || !accountNumber) continue;
          const accountName = formatBeneficiaryAccountName(raw.accountName || raw.account_name, userFullName);
          mapped.push({
            bankName,
            accountNumber,
            accountName,
            recommended: true,
          });
        }
        if (mapped.length > 0) {
          setVirtualAccounts(mapped);
          setRequiresNin(false);
          return { success: true, accounts: mapped };
        }
      }

      const errMsg = (data as any)?.message || 'No virtual accounts were generated. Please check your NIN details.';
      return { success: false, error: errMsg };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to generate accounts with NIN.' };
    }
  }, [user]);

  // ── Fetch live data from backend (throttled) ─────────────────────────────
  const refreshData = useCallback(async (force = false) => {
    if (!user) return;
    const now = Date.now();
    if (!force && now - lastRefreshRef.current < 2500) {
      return; // throttle rapid requests to preserve battery & CPU
    }
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    lastRefreshRef.current = now;

    try {
      const [walletRes, txRes, depositRes, referralRes, resvRes, ledgerRes] = await Promise.allSettled([
        supabase.from('wallets').select('balance_kobo').eq('user_id', user.id).maybeSingle(),
        supabase.from('vtu_transactions').select('id, transaction_type, amount_kobo, status, created_at, account_number, phone_number, network, provider_reference, provider_response, metadata').eq('user_id', user.id).order('created_at', { ascending: false }).limit(100),
        supabase.from('deposits').select('id, amount_kobo, status, created_at, reference').eq('user_id', user.id).order('created_at', { ascending: false }).limit(100),
        supabase.functions.invoke('referral-services', { body: { action: 'summary' } }),
        supabase.from('wallet_reservations').select('amount_kobo').eq('user_id', user.id).eq('status', 'held'),
        supabase.from('wallet_ledger').select('transaction_id, description, metadata').eq('user_id', user.id).order('created_at', { ascending: false }).limit(150),
      ]);

      const ONE_HOUR_MS = 60 * 60 * 1000;

      const isPendingExpired = (status?: string, createdAt?: string | number) => {
        const s = String(status || '').toLowerCase();
        if (s !== 'pending') return false;
        if (!createdAt) return false;
        const time = typeof createdAt === 'number' ? createdAt : new Date(createdAt).getTime();
        return !isNaN(time) && now - time > ONE_HOUR_MS;
      };

      if (walletRes.status === 'fulfilled' && !walletRes.value.error) {
        const rawBalanceKobo = Number(walletRes.value.data?.balance_kobo || 0);
        let heldKobo = 0;
        if (resvRes.status === 'fulfilled' && !resvRes.value.error && Array.isArray(resvRes.value.data)) {
          heldKobo = resvRes.value.data.reduce((acc, row) => acc + Number(row.amount_kobo || 0), 0);
        }
        const availableKobo = Math.max(0, rawBalanceKobo - heldKobo);
        setMainBalance(availableKobo / 100);
      }

      if (txRes.status === 'fulfilled' && !txRes.value.error) {
        const ledgerByTxId = new Map<string, { planLabel?: string; planCode?: string }>();
        if (ledgerRes.status === 'fulfilled' && !ledgerRes.value.error && Array.isArray(ledgerRes.value.data)) {
          for (const entry of ledgerRes.value.data) {
            if (entry.transaction_id != null) {
              const metaObj = (entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}) as Record<string, any>;
              const planLabel = typeof metaObj.plan_label === 'string' && metaObj.plan_label.trim()
                ? metaObj.plan_label.trim()
                : (typeof entry.description === 'string' && entry.description.trim() ? entry.description.trim() : undefined);
              const planCode = typeof metaObj.plan_code === 'string' ? metaObj.plan_code : undefined;
              ledgerByTxId.set(String(entry.transaction_id), { planLabel, planCode });
            }
          }
        }

        const vtuTransactions = (txRes.value.data || [])
          .filter((tx) => !isPendingExpired(tx.status, tx.created_at))
          .map((tx) => {
            const networkLabel = tx.network ? `${tx.network} ` : '';
            const typeLabel = String(tx.transaction_type || '').toUpperCase();
            const ledgerInfo = ledgerByTxId.get(String(tx.id));
            return mapServerTx({
              ...tx,
              type: String(tx.transaction_type || '').toLowerCase(),
              amount: Number(tx.amount_kobo || 0) / 100,
              label: `${networkLabel}${typeLabel}`.trim() || tx.account_number || tx.transaction_type,
              recipient: tx.phone_number || tx.account_number || '',
              reference: tx.provider_reference || String(tx.id),
              network: tx.network,
              planLabel: ledgerInfo?.planLabel,
              planCode: ledgerInfo?.planCode,
              provider_response: tx.provider_response,
              metadata: tx.metadata,
            });
          });

        const rawDeposits = depositRes.status === 'fulfilled' && !depositRes.value.error
          ? (depositRes.value.data || [])
          : [];

        // Any pending deposit older than 1 hour is considered abandoned/cancelled
        const deposits = rawDeposits
          .filter((deposit) => !isPendingExpired(deposit.status, deposit.created_at))
          .map((deposit) => mapServerTx({
            ...deposit,
            type: 'deposit',
            amount: Number(deposit.amount_kobo || 0) / 100,
            label: deposit.reference ? `Deposit (${deposit.reference})` : 'Wallet funding',
            reference: deposit.reference || deposit.id,
          }));

        // Proactively update expired pending deposits once (deduplicated to avoid infinite Realtime loops)
        const expiredDepositIds = rawDeposits
          .filter((d) => isPendingExpired(d.status, d.created_at) && !cancelledDepositIdsRef.current.has(String(d.id)))
          .map((d) => String(d.id));
        if (expiredDepositIds.length > 0) {
          for (const id of expiredDepositIds) {
            cancelledDepositIdsRef.current.add(id);
          }
          supabase.from('deposits').update({ status: 'cancelled' }).in('id', expiredDepositIds).then(undefined, () => {});
        }

        setTransactions([...vtuTransactions, ...deposits].sort((a, b) => b.timestamp - a.timestamp));
      }

      if (referralRes.status === 'fulfilled' && !referralRes.value.error) {
        const referralData = referralRes.value.data as { referralCommissionBalance?: number } | null;
        setReferralCommissionBalance(Number(referralData?.referralCommissionBalance || 0));
      }
    } catch {
      // Keep previous state on error
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [user]);

  // Stable reference to refreshData for subscriptions
  const refreshDataRef = useRef(refreshData);
  useEffect(() => {
    refreshDataRef.current = refreshData;
  }, [refreshData]);

  // Preload data bundle plans, virtual accounts, and refresh on user login
  useEffect(() => {
    let isSubscribed = true;
    if (user) {
      queueMicrotask(() => {
        if (!isSubscribed) return;
        void refreshData(true);
        void loadVirtualAccounts();
        void preloadDataPlans();
      });
    } else {
      setMainBalance(0);
      setTransactions([]);
      setVirtualAccounts([]);
    }
    return () => {
      isSubscribed = false;
    };
  }, [user, refreshData, loadVirtualAccounts]);

  // Realtime balance and transaction sync with AppState lifecycle management
  // Teardown WebSockets when backgrounded to prevent background battery drain & crashes
  useEffect(() => {
    if (!user?.id) return;

    let channel: ReturnType<typeof supabase.channel> | null = null;

    const subscribeChannel = () => {
      if (channel) return;
      channel = supabase
        .channel(`realtime-user-${user.id}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'wallets', filter: `user_id=eq.${user.id}` },
          () => {
            void refreshDataRef.current?.();
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'vtu_transactions', filter: `user_id=eq.${user.id}` },
          () => {
            void refreshDataRef.current?.();
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'deposits', filter: `user_id=eq.${user.id}` },
          () => {
            void refreshDataRef.current?.();
          }
        )
        .subscribe();
    };

    const unsubscribeChannel = () => {
      if (channel) {
        void supabase.removeChannel(channel);
        channel = null;
      }
    };

    if (AppState.currentState === 'active') {
      subscribeChannel();
    }

    const appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        subscribeChannel();
        void refreshDataRef.current?.(true);
      } else {
        unsubscribeChannel();
      }
    });

    return () => {
      appStateSub.remove();
      unsubscribeChannel();
    };
  }, [user?.id]);

  const toggleBalanceMask = () => setIsBalanceMasked((prev) => !prev);
  const clearNotifications = () => setUnreadNotifications(0);
  const withdrawCommission = useCallback(async () => {
    const { data, error } = await supabase.functions.invoke('referral-services', {
      body: { action: 'withdraw' },
    });
    if (error) return false;
    const result = data as { walletBalance?: number };
    setReferralCommissionBalance(0);
    if (typeof result?.walletBalance === 'number') setMainBalance(result.walletBalance);
    return true;
  }, []);
  const updateKycTier = useCallback((tier: KycTierInfo | KycTierInfo['tier']) => {
    setKycTiers((current) => typeof tier === 'string'
      ? current.map((item) => item.tier === tier ? { ...item, status: 'active' } : item)
      : current.map((item) => item.tier === tier.tier ? tier : item));
  }, []);

  return (
    <AppContext.Provider
      value={{
        user: contextUser,
        mainBalance,
        setMainBalance,
        referralCommissionBalance,
        isBalanceMasked,
        toggleBalanceMask,
        virtualAccounts,
        loadVirtualAccounts,
        requiresNin,
        generateVirtualAccountsWithNin,
        transactions,
        kycTiers,
        refreshData,
        withdrawCommission,
        updateKycTier,
        unreadNotifications,
        clearNotifications,
        themePreference,
        effectiveTheme,
        isDark: effectiveTheme === 'dark',
        setThemePreference,
        cycleTheme,
        theme,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp() {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within an AppProvider');
  return context;
}

export function useTheme() {
  return useApp().theme;
}
