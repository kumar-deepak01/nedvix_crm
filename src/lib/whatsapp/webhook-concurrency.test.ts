import { describe, expect, it } from "vitest";
import {
  buildBsuidToPhoneAliasMap,
  buildInboundCustomerGroupKey,
  groupItemsByKey,
  MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
  MAX_WEBHOOK_STATUS_CONCURRENCY,
  planInboundExecutionGroups,
  planStatusExecutionGroups,
  runBoundedConcurrentGroups,
} from "./webhook-concurrency";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("WhatsApp webhook bounded multi-customer concurrency", () => {
  it("groups phone and BSUID aliases to the same customer while isolating cross-account keys", () => {
    const items = [
      {
        accountId: "acc-1",
        identity: {
          phone: "919876543210",
          waUserId: "bsuid-1",
          waParentUserId: null,
          waUsername: null,
          name: "A",
        },
        id: "m1",
      },
      {
        accountId: "acc-1",
        identity: {
          phone: "",
          waUserId: "bsuid-1",
          waParentUserId: null,
          waUsername: "userA",
          name: "A",
        },
        id: "m2",
      },
      {
        accountId: "acc-1",
        identity: {
          phone: "+91 98765 43210",
          waUserId: null,
          waParentUserId: null,
          waUsername: null,
          name: "A",
        },
        id: "m3",
      },
      {
        accountId: "acc-2",
        identity: {
          phone: "919876543210",
          waUserId: "bsuid-1",
          waParentUserId: null,
          waUsername: null,
          name: "A",
        },
        id: "m4",
      },
    ];

    const aliases = buildBsuidToPhoneAliasMap(items);
    const keys = items.map((i) =>
      buildInboundCustomerGroupKey({
        accountId: i.accountId,
        identity: i.identity,
        fallbackMessageId: i.id,
        bsuidToPhoneAlias: aliases,
      }),
    );

    // m1 (phone+bsuid), m2 (bsuid-only), and m3 (formatted phone-only) unify in acc-1
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).toBe(keys[2]);
    // acc-2 stays isolated
    expect(keys[0]).not.toBe(keys[3]);
  });

  it("processes 3 independent customers concurrently (simulated speedup) and enforces max concurrency of 3", async () => {
    const items = [
      { id: "c1-m1", key: "c1" },
      { id: "c2-m1", key: "c2" },
      { id: "c3-m1", key: "c3" },
      { id: "c4-m1", key: "c4" },
      { id: "c5-m1", key: "c5" },
      { id: "c6-m1", key: "c6" },
    ];
    const groups = groupItemsByKey(items, (i) => i.key);

    // Measure sequential baseline for 3 customers (60ms each -> ~180ms)
    const threeGroups = groups.slice(0, 3);
    const seqStart = performance.now();
    for (const g of threeGroups) {
      await sleep(60);
      expect(g.length).toBe(1);
    }
    const seqMs = performance.now() - seqStart;

    // Measure bounded-concurrent execution for 3 customers (~60ms)
    let inFlight = 0;
    let maxInFlight = 0;
    const concStart = performance.now();
    await runBoundedConcurrentGroups(
      threeGroups,
      MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
      async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await sleep(60);
        inFlight -= 1;
      },
    );
    const concMs = performance.now() - concStart;

    expect(maxInFlight).toBe(3);
    expect(concMs).toBeLessThan(seqMs * 0.75);

    // Verify 6 customers never exceed MAX_WEBHOOK_CUSTOMER_CONCURRENCY (3)
    inFlight = 0;
    maxInFlight = 0;
    const completed: string[] = [];
    await runBoundedConcurrentGroups(
      groups,
      MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
      async (group) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await sleep(25);
        completed.push(group[0].id);
        inFlight -= 1;
      },
    );
    expect(maxInFlight).toBeLessThanOrEqual(MAX_WEBHOOK_CUSTOMER_CONCURRENCY);
    expect(maxInFlight).toBe(3);
    expect(completed).toHaveLength(6);
  });

  it("preserves strict sequential order within each customer group", async () => {
    const items = [
      { id: "c1-m1", key: "acc1::phone:9111" },
      { id: "c2-m1", key: "acc1::phone:9222" },
      { id: "c1-m2", key: "acc1::phone:9111" },
      { id: "c1-m3", key: "acc1::phone:9111" },
    ];
    const groups = groupItemsByKey(items, (i) => i.key);
    expect(groups).toHaveLength(2);

    const c1Order: string[] = [];
    const c2Order: string[] = [];
    await runBoundedConcurrentGroups(
      groups,
      MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
      async (group) => {
        for (const item of group) {
          await sleep(item.id.endsWith("m1") ? 35 : 5);
          if (item.key.includes("9111")) c1Order.push(item.id);
          else c2Order.push(item.id);
        }
      },
    );

    expect(c1Order).toEqual(["c1-m1", "c1-m2", "c1-m3"]);
    expect(c2Order).toEqual(["c2-m1"]);
  });

  it("isolates failures so one failing customer does not block unrelated customers", async () => {
    const groups = groupItemsByKey(
      [
        { id: "c1", key: "c1" },
        { id: "c2-boom", key: "c2" },
        { id: "c3", key: "c3" },
      ],
      (i) => i.key,
    );

    const succeeded: string[] = [];
    const errors: unknown[] = [];

    await runBoundedConcurrentGroups(
      groups,
      MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
      async (group) => {
        if (group[0].id === "c2-boom") {
          throw new Error("simulated customer failure");
        }
        await sleep(10);
        succeeded.push(group[0].id);
      },
      (err) => {
        errors.push(err);
      },
    );

    expect(succeeded.sort()).toEqual(["c1", "c3"]);
    expect(errors).toHaveLength(1);
  });

  it("falls back to conservative sequential order when phone-only and unaliased BSUID-only messages mix in one account", () => {
    const mixedItems = [
      {
        accountId: "acc-1",
        message: { id: "m1" },
        identity: {
          phone: "919876543210",
          waUserId: null,
          waParentUserId: null,
          waUsername: null,
          name: "Phone Only",
        },
      },
      {
        accountId: "acc-1",
        message: { id: "m2" },
        identity: {
          phone: "",
          waUserId: "bsuid-unknown",
          waParentUserId: null,
          waUsername: "anon",
          name: "BSUID Only",
        },
      },
      {
        accountId: "acc-1",
        message: { id: "m3" },
        identity: {
          phone: "919876543299",
          waUserId: null,
          waParentUserId: null,
          waUsername: null,
          name: "Other Phone",
        },
      },
    ];

    const groups = planInboundExecutionGroups(
      mixedItems,
      MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
    );
    // Single sequential group preserving exact payload order m1 -> m2 -> m3
    expect(groups).toHaveLength(1);
    expect(groups[0].map((i) => i.message.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("bypasses grouping when maxConcurrency is 1 so interleaved A1, B1, A2 preserves exact payload order", async () => {
    const interleaved = [
      {
        accountId: "acc-1",
        message: { id: "A1" },
        identity: {
          phone: "919876543210",
          waUserId: null,
          waParentUserId: null,
          waUsername: null,
          name: "A",
        },
      },
      {
        accountId: "acc-1",
        message: { id: "B1" },
        identity: {
          phone: "919876543211",
          waUserId: null,
          waParentUserId: null,
          waUsername: null,
          name: "B",
        },
      },
      {
        accountId: "acc-1",
        message: { id: "A2" },
        identity: {
          phone: "919876543210",
          waUserId: null,
          waParentUserId: null,
          waUsername: null,
          name: "A",
        },
      },
    ];

    const groups = planInboundExecutionGroups(interleaved, 1);
    expect(groups).toHaveLength(1);

    const executed: string[] = [];
    await runBoundedConcurrentGroups(groups, 1, async (group) => {
      for (const item of group) {
        await sleep(5);
        executed.push(item.message.id);
      }
    });

    expect(executed).toEqual(["A1", "B1", "A2"]);
  });

  it("groups status updates by wamid for bounded concurrency and bypasses grouping when maxConcurrency is 1", () => {
    const statuses = [
      { id: "wamid.1", status: "sent" },
      { id: "wamid.2", status: "delivered" },
      { id: "wamid.1", status: "delivered" },
      { id: "wamid.3", status: "read" },
    ];

    const grouped = planStatusExecutionGroups(statuses, MAX_WEBHOOK_STATUS_CONCURRENCY);
    expect(grouped).toHaveLength(3);
    expect(grouped[0].map((s) => `${s.id}:${s.status}`)).toEqual([
      "wamid.1:sent",
      "wamid.1:delivered",
    ]);

    const rollback = planStatusExecutionGroups(statuses, 1);
    expect(rollback).toHaveLength(1);
    expect(rollback[0].map((s) => `${s.id}:${s.status}`)).toEqual([
      "wamid.1:sent",
      "wamid.2:delivered",
      "wamid.1:delivered",
      "wamid.3:read",
    ]);
  });
});
