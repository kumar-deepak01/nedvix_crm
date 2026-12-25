import { normalizePhone } from "@/lib/whatsapp/phone-utils";
import { hasUsableIdentity, type WaIdentity } from "@/lib/whatsapp/wa-identity";

export const MAX_WEBHOOK_CUSTOMER_CONCURRENCY = 3;
export const MAX_WEBHOOK_STATUS_CONCURRENCY = 5;

/**
 * Plans execution groups for status updates:
 * - When `maxConcurrency <= 1`, bypasses grouping and preserves exact payload order.
 * - Otherwise groups by `wamid` (`status.id`) so status progressions for the same
 *   message remain sequential while independent messages update concurrently.
 */
export function planStatusExecutionGroups<T extends { id: string }>(
  statuses: readonly T[],
  maxConcurrency: number = MAX_WEBHOOK_STATUS_CONCURRENCY,
): T[][] {
  if (statuses.length === 0) return [];
  if (maxConcurrency <= 1) {
    return [Array.from(statuses)];
  }
  return groupItemsByKey(statuses, (s) => s.id);
}

/**
 * Builds a canonical grouping key for an inbound WhatsApp message so that:
 * - Different accounts and customers run concurrently (up to the cap).
 * - Multiple messages for the same customer (even across configs) stay sequential
 *   because conversations are scoped by (account_id, contact_id).
 */
export function buildInboundCustomerGroupKey(params: {
  accountId: string;
  identity: WaIdentity;
  fallbackMessageId: string;
  bsuidToPhoneAlias?: ReadonlyMap<string, string>;
}): string {
  const normalizedPhone = params.identity.phone
    ? normalizePhone(params.identity.phone) || params.identity.phone
    : params.identity.waUserId && params.bsuidToPhoneAlias
      ? params.bsuidToPhoneAlias.get(`${params.accountId}::${params.identity.waUserId}`) ?? ""
      : "";
  const customerKey = normalizedPhone
    ? `phone:${normalizedPhone}`
    : params.identity.waUserId
      ? `bsuid:${params.identity.waUserId}`
      : `msg:${params.fallbackMessageId}`;

  return `${params.accountId}::${customerKey}`;
}

/**
 * Builds a per-account map from `waUserId` -> normalized `phone` for any
 * messages in the same batch that carry both identifiers, so a BSUID-only
 * message and a phone-only message for the same customer serialize together.
 */
export function buildBsuidToPhoneAliasMap(
  items: readonly { accountId: string; identity: WaIdentity }[],
): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const item of items) {
    const normalizedPhone = item.identity.phone
      ? normalizePhone(item.identity.phone) || item.identity.phone
      : "";
    if (normalizedPhone && item.identity.waUserId) {
      aliases.set(`${item.accountId}::${item.identity.waUserId}`, normalizedPhone);
    }
  }
  return aliases;
}

/**
 * Returns true when an account in the batch has both a phone-resolved message
 * and an unresolved BSUID-only message (without an in-payload alias), or an
 * unusable identity — in which case they could map to the same existing DB
 * contact and must fall back to conservative sequential payload order.
 */
export function hasAmbiguousCustomerIdentities(
  items: readonly { accountId: string; identity: WaIdentity }[],
  bsuidToPhoneAlias: ReadonlyMap<string, string>,
): boolean {
  const perAccount = new Map<
    string,
    { hasPhone: boolean; hasUnresolvedBsuidOnly: boolean }
  >();

  for (const item of items) {
    if (!hasUsableIdentity(item.identity)) return true;

    const state = perAccount.get(item.accountId) ?? {
      hasPhone: false,
      hasUnresolvedBsuidOnly: false,
    };

    const normalizedPhone = item.identity.phone
      ? normalizePhone(item.identity.phone) || item.identity.phone
      : item.identity.waUserId
        ? bsuidToPhoneAlias.get(`${item.accountId}::${item.identity.waUserId}`) ?? ""
        : "";

    if (normalizedPhone) {
      state.hasPhone = true;
    } else if (item.identity.waUserId) {
      state.hasUnresolvedBsuidOnly = true;
    }

    if (state.hasPhone && state.hasUnresolvedBsuidOnly) {
      return true;
    }
    perAccount.set(item.accountId, state);
  }

  return false;
}

/**
 * Groups items by key while preserving:
 * - Group insertion order (first appearance in payload)
 * - Item order within each group
 */
export function groupItemsByKey<T>(
  items: readonly T[],
  getKey: (item: T) => string,
): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = getKey(item);
    const existing = groups.get(key);
    if (existing) {
      existing.push(item);
    } else {
      groups.set(key, [item]);
    }
  }
  return Array.from(groups.values());
}

/**
 * Plans execution groups for inbound items:
 * - When `maxConcurrency <= 1` or ambiguous identities exist, bypasses grouping
 *   and returns a single group in exact original payload order (`A1, B1, A2`).
 * - Otherwise groups by canonical customer key for bounded concurrency.
 */
export function planInboundExecutionGroups<
  T extends { accountId: string; identity: WaIdentity; message: { id: string } },
>(
  items: readonly T[],
  maxConcurrency: number = MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
): T[][] {
  if (items.length === 0) return [];
  if (maxConcurrency <= 1) {
    return [Array.from(items)];
  }
  const bsuidToPhoneAlias = buildBsuidToPhoneAliasMap(items);
  if (hasAmbiguousCustomerIdentities(items, bsuidToPhoneAlias)) {
    return [Array.from(items)];
  }
  return groupItemsByKey(items, (item) =>
    buildInboundCustomerGroupKey({
      accountId: item.accountId,
      identity: item.identity,
      fallbackMessageId: item.message.id,
      bsuidToPhoneAlias,
    }),
  );
}

/**
 * Executes per-group async work with a strict upper bound on concurrent groups.
 * Never throws: individual group failures are caught and reported via `onGroupError`
 * so one customer failure never blocks unrelated customers.
 */
export async function runBoundedConcurrentGroups<T>(
  groups: readonly (readonly T[])[],
  maxConcurrency: number,
  processGroup: (group: readonly T[]) => Promise<void>,
  onGroupError?: (error: unknown, group: readonly T[]) => void,
): Promise<void> {
  if (groups.length === 0) return;

  const limit = Math.max(1, Math.min(maxConcurrency, groups.length));
  let nextIndex = 0;

  const worker = async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= groups.length) return;
      const group = groups[idx];
      try {
        await processGroup(group);
      } catch (err) {
        onGroupError?.(err, group);
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));
}
