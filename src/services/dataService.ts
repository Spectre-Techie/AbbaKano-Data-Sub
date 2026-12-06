import { supabase } from '@/lib/supabase';
import { ApiError } from '@/lib/api';

export interface DataPlan {
  id: string;
  network: string;
  dataAmount: string;
  price: number;
  validity: string;
  planType: string;
  type?: string;
  purchaseAvailable?: boolean;
  planToken?: string;
  fetchedAt?: number;
}

// Keep client cache safely below the backend selectionToken 15-minute (900s) TTL
const PLAN_CACHE_TTL_MS = 5 * 60 * 1000;

const planCache = new Map<string, { plans: DataPlan[]; fetchedAt: number; expiresAt: number }>();
const planRequests = new Map<string, Promise<DataPlan[]>>();

function planCapacity(label: string) {
  const match = label.match(/(\d+(?:\.\d+)?)\s*(KB|MB|GB|TB)/i);
  if (!match) return Number.POSITIVE_INFINITY;
  const amount = Number(match[1]);
  const unit = match[2].toUpperCase();
  return amount * (unit === 'KB' ? 1 / 1024 : unit === 'GB' ? 1024 : unit === 'TB' ? 1024 * 1024 : 1);
}

function sortPlans(plans: DataPlan[]) {
  return [...plans].sort((a, b) => {
    const capacityDifference = planCapacity(a.dataAmount) - planCapacity(b.dataAmount);
    if (capacityDifference !== 0) return capacityDifference;
    const priceDifference = a.price - b.price;
    if (priceDifference !== 0) return priceDifference;
    return a.dataAmount.localeCompare(b.dataAmount, undefined, { numeric: true, sensitivity: 'base' });
  });
}

export function invalidateDataPlansCache(network?: string): void {
  if (network) {
    planCache.delete(network.toUpperCase());
  } else {
    planCache.clear();
  }
}

export function isDataPlansStale(plans: DataPlan[], maxAgeMs = PLAN_CACHE_TTL_MS): boolean {
  if (!plans || plans.length === 0) return true;
  const fetchedAt = plans[0]?.fetchedAt;
  if (!fetchedAt) return true;
  return Date.now() - fetchedAt >= maxAgeMs;
}

export const fetchDataPlans = async (
  network = 'MTN',
  category?: 'GENERAL' | 'SME' | 'GIFTING' | 'DIRECT',
  forceRefresh = false,
): Promise<DataPlan[]> => {
  const cacheKey = network.toUpperCase();
  if (forceRefresh) {
    planCache.delete(cacheKey);
  }
  const cached = planCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return category
      ? cached.plans.filter((plan) => plan.planType.toUpperCase() === category)
      : cached.plans;
  }
  if (cached) {
    planCache.delete(cacheKey);
  }
  const pending = !forceRefresh ? planRequests.get(cacheKey) : undefined;
  if (pending) {
    const plans = await pending;
    return category
      ? plans.filter((plan) => plan.planType.toUpperCase() === category)
      : plans;
  }

  const executeRequest = async (): Promise<DataPlan[]> => {
    try {
      const { data, error } = await supabase.functions.invoke<{
        plans?: {
          label: string;
          price: number;
          code: string;
          category?: string;
          selectionToken?: string;
          purchaseAvailable?: boolean;
        }[];
        message?: string;
      }>('data-services', {
        body: { network: cacheKey },
      });

      if (error) {
        let msg = 'Could not load data plans right now.';
        if ('context' in error && (error as any).context instanceof Response) {
          try {
            const body = await (error as any).context.clone().json();
            if (body?.message) msg = body.message;
          } catch {}
        } else if (error.message) {
          msg = error.message;
        }
        throw new ApiError(msg, 400);
      }

      if (!data) throw new ApiError('We could not load data plans right now. Please try again.', 400);
      const now = Date.now();
      const plans = sortPlans((data.plans || []).map((plan) => ({
        id: `${cacheKey}-${plan.code}`,
        network: cacheKey,
        dataAmount: plan.label,
        price: Number(plan.price),
        validity: '',
        planType: plan.category || 'GENERAL',
        type: plan.category || 'GENERAL',
        planToken: plan.selectionToken,
        purchaseAvailable: plan.purchaseAvailable !== false,
        fetchedAt: now,
      })));
      planCache.set(cacheKey, { plans, fetchedAt: now, expiresAt: now + PLAN_CACHE_TTL_MS });
      return plans;
    } finally {
      planRequests.delete(cacheKey);
    }
  };

  const request = executeRequest();
  planRequests.set(cacheKey, request);
  const plans = await request;
  return category
    ? plans.filter((plan) => plan.planType.toUpperCase() === category)
    : plans;
};

export const getCachedPlans = (
  network = 'MTN',
  category?: 'GENERAL' | 'SME' | 'GIFTING' | 'DIRECT',
): DataPlan[] | null => {
  const cacheKey = network.toUpperCase();
  const cached = planCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() && cached.plans.length > 0) {
    return category
      ? cached.plans.filter((plan) => plan.planType.toUpperCase() === category)
      : cached.plans;
  }
  if (cached && cached.expiresAt <= Date.now()) {
    planCache.delete(cacheKey);
  }
  return null;
};

export const preloadDataPlans = async (): Promise<void> => {
  const networks = ['MTN', 'AIRTEL', 'GLO', '9MOBILE'];
  await Promise.allSettled(networks.map((net) => fetchDataPlans(net)));
};
