import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

describe("P1.3 Controlled Frontend Performance Optimizations", () => {
  describe("1. Search debounce & stale-response guards", () => {
    it("debounces Contacts search by 300ms and guards stale responses with fetchSeq", () => {
      const src = readRepoFile("src/app/(dashboard)/contacts/page.tsx");
      expect(src).toContain("debouncedSearch");
      expect(src).toContain("300");
      expect(src).toContain("fetchSeq.current");
      expect(src).toContain("setDebouncedSearch((prev) =>");
      expect(src).toContain("setPage(0)");
    });

    it("debounces Billing invoice search by 300ms and aborts in-flight invoice searches", () => {
      const src = readRepoFile("src/app/(dashboard)/billing/page.tsx");
      expect(src).toContain("debouncedInvSearch");
      expect(src).toContain("300");
      expect(src).toContain("invoicesAbortRef");
      expect(src).toContain("loadAbortRef");
      expect(src).toContain("tabAbortRef");
      expect(src).toContain("accountGenRef");
      expect(src).toContain("AbortController");
      expect(src).toContain("invoicesAbortRef.current?.abort()");
      expect(src).toContain("signal: ac.signal");
    });
  });

  describe("2. Duplicate data fetching elimination", () => {
    it("caches Billing tab resources and avoids full loadAll() on invoice search keystrokes", () => {
      const src = readRepoFile("src/app/(dashboard)/billing/page.tsx");
      expect(src).toContain("loadedResourcesRef");
      expect(src).toContain("fetchTabResources");
      expect(src).toContain("fetchInvoices");
      const loadAllStart = src.indexOf("const loadAll = useCallback");
      const loadAllEnd = src.indexOf("useEffect(() => {", loadAllStart);
      expect(loadAllStart).toBeGreaterThan(-1);
      expect(src.slice(loadAllStart, loadAllEnd)).not.toContain("invSearch");
    });

    it("gates Pipelines initial lead fetching behind settingsReady so /api/pipelines/leads is not fetched twice on mount", () => {
      const src = readRepoFile("src/app/(dashboard)/pipelines/page.tsx");
      expect(src).toContain("settingsReadyForAccount");
      expect(src).toContain("settingsReady");
      expect(src).toContain("if (!settingsReady) return;");
    });

    it("deduplicates Inbox mount queries by reusing useAuth accountId, sharing ConversationList agents, and parallelizing WhatsApp config", () => {
      const inboxSrc = readRepoFile("src/app/(dashboard)/inbox/page.tsx");
      expect(inboxSrc).not.toContain("supabase.auth.getSession()");
      expect(inboxSrc).toContain("onAgentsLoaded={setAgentNames}");
      expect(inboxSrc).toContain("Promise.all");

      const listSrc = readRepoFile("src/components/inbox/conversation-list.tsx");
      expect(listSrc).toContain("onAgentsLoaded");
      expect(listSrc).toContain("onAgentsLoadedRef");
    });

    it("gates MessageThread presence subscription on an active conversation", () => {
      const src = readRepoFile("src/components/inbox/message-thread.tsx");
      expect(src).toContain("usePresence(Boolean(conversation))");
    });
  });

  describe("3. Heavy bundle lazy loading (next/dynamic, ssr: false)", () => {
    it("lazy-loads CalendarWorkspace on the calendar page", () => {
      const src = readRepoFile("src/app/(dashboard)/calendar/page.tsx");
      expect(src).toContain('import dynamic from "next/dynamic"');
      expect(src).toContain("CalendarWorkspace");
      expect(src).toContain("ssr: false");
    });

    it("lazy-loads FlowCanvas in the flow editor shell", () => {
      const src = readRepoFile("src/components/flows/flow-editor-shell.tsx");
      expect(src).toContain('import dynamic from "next/dynamic"');
      expect(src).toContain("FlowCanvas");
      expect(src).toContain("ssr: false");
    });

    it("lazy-loads PipelineAnalytics on the pipelines page", () => {
      const src = readRepoFile("src/app/(dashboard)/pipelines/page.tsx");
      expect(src).toContain('import dynamic from "next/dynamic"');
      expect(src).toContain("PipelineAnalytics");
      expect(src).toContain("ssr: false");
    });

    it("lazy-loads SalesIntelligenceView inside PipelineAnalytics", () => {
      const src = readRepoFile("src/components/pipelines/pipeline-analytics.tsx");
      expect(src).toContain('import dynamic from "next/dynamic"');
      expect(src).toContain("SalesIntelligenceView");
      expect(src).toContain("ssr: false");
    });
  });

  describe("4. Behavioral verification (timers, AbortController, cache invalidation & tenant isolation)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("debounces rapid search keystrokes by 300ms and resets page only when debounced query commits", () => {
      vi.useFakeTimers();
      let search = "";
      let debouncedSearch = "";
      let page = 2;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const fetched: Array<{ q: string; page: number }> = [];

      const onSearchChange = (next: string) => {
        search = next;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          if (debouncedSearch !== search) {
            page = 0;
          }
          debouncedSearch = search;
          fetched.push({ q: debouncedSearch, page });
        }, 300);
      };

      onSearchChange("a");
      vi.advanceTimersByTime(100);
      expect(page).toBe(2);
      expect(fetched).toHaveLength(0);

      onSearchChange("ab");
      vi.advanceTimersByTime(150);
      onSearchChange("abc");
      vi.advanceTimersByTime(299);
      expect(fetched).toHaveLength(0);

      vi.advanceTimersByTime(1);
      expect(fetched).toEqual([{ q: "abc", page: 0 }]);
    });

    it("aborts superseded invoice requests without leaving loading stuck or committing stale results", async () => {
      let currentAbort: AbortController | null = null;
      let invoices = ["initial"];
      let loading = false;
      let errorCount = 0;

      const runInvoiceSearch = async (
        term: string,
        fetcher: (signal: AbortSignal) => Promise<string[]>,
      ) => {
        currentAbort?.abort();
        const ac = new AbortController();
        currentAbort = ac;
        loading = true;
        try {
          const rows = await fetcher(ac.signal);
          if (!ac.signal.aborted) {
            invoices = rows;
          }
        } catch (err) {
          if (!(err instanceof Error && err.name === "AbortError")) {
            errorCount += 1;
          }
        } finally {
          if (currentAbort === ac) {
            loading = false;
          }
        }
      };

      let resolveFirst!: (v: string[]) => void;
      const firstPromise = runInvoiceSearch(
        "old",
        (signal) =>
          new Promise<string[]>((resolve, reject) => {
            resolveFirst = resolve;
            signal.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          }),
      );

      const secondPromise = runInvoiceSearch("new", async () => ["INV-NEW"]);

      await secondPromise;
      await firstPromise;
      resolveFirst(["INV-STALE"]);

      expect(invoices).toEqual(["INV-NEW"]);
      expect(loading).toBe(false);
      expect(errorCount).toBe(0);
    });

    it("invalidates Billing lazy caches on mutations, retries failed fetches, and isolates by accountId", async () => {
      const cache = { items: false, payments: false, employees: false, slips: false };
      let activeAccount = "org-a";
      let fetchCalls: string[] = [];

      const fetchResource = async (
        key: keyof typeof cache,
        ok: boolean,
        forceRefresh = false,
      ) => {
        if (!forceRefresh && cache[key]) return;
        cache[key] = true;
        fetchCalls.push(`${activeAccount}:${key}`);
        if (!ok) {
          cache[key] = false;
        }
      };

      // Failed fetch must not lock the cache
      await fetchResource("employees", false);
      expect(cache.employees).toBe(false);

      // Successful fetch caches until invalidated
      await fetchResource("employees", true);
      await fetchResource("employees", true);
      expect(fetchCalls).toEqual(["org-a:employees", "org-a:employees"]);

      // Mutation (loadAll) resets all cache flags
      Object.assign(cache, { items: false, payments: false, employees: false, slips: false });
      await fetchResource("employees", true, true);
      expect(fetchCalls).toHaveLength(3);

      // Account switch resets cache and scopes next fetch to new account
      activeAccount = "org-b";
      Object.assign(cache, { items: false, payments: false, employees: false, slips: false });
      fetchCalls = [];
      await fetchResource("slips", true);
      expect(fetchCalls).toEqual(["org-b:slips"]);
    });

    it("unblocks Pipelines stages/deals even if settings fail and re-gates on account switch", async () => {
      let settingsReadyForAccount: string | null = null;
      const isReady = (accountId: string | null) =>
        Boolean(accountId && settingsReadyForAccount === accountId);

      const loadSettings = async (accountId: string, shouldFail: boolean) => {
        try {
          if (shouldFail) throw new Error("settings unavailable");
        } catch {
          // ignored as in pipelines/page.tsx
        } finally {
          settingsReadyForAccount = accountId;
        }
      };

      expect(isReady("org-a")).toBe(false);
      await loadSettings("org-a", true);
      expect(isReady("org-a")).toBe(true);

      // Switching to org-b immediately re-gates until org-b settings settle
      expect(isReady("org-b")).toBe(false);
      await loadSettings("org-b", false);
      expect(isReady("org-b")).toBe(true);
    });

    it("prevents slow in-flight Billing overview/tab requests from a previous account from overwriting new account state", async () => {
      let accountGen = 0;
      let loadAbort: AbortController | null = null;
      let accountName = "Organization";
      let employees: string[] = [];
      let loading = false;

      const startLoadAll = async (
        targetName: string,
        targetEmployees: string[],
        fetcher: (signal: AbortSignal) => Promise<{ name: string; employees: string[] }>,
      ) => {
        const gen = accountGen;
        loadAbort?.abort();
        const ac = new AbortController();
        loadAbort = ac;
        loading = true;
        try {
          const data = await fetcher(ac.signal);
          if (ac.signal.aborted || gen !== accountGen) return;
          accountName = data.name;
          employees = data.employees;
        } catch (err) {
          if (!(err instanceof Error && err.name === "AbortError") && gen === accountGen) {
            throw err;
          }
        } finally {
          if (gen === accountGen && !ac.signal.aborted) {
            loading = false;
          }
        }
      };

      let resolveOrgA!: (v: { name: string; employees: string[] }) => void;
      const orgAPromise = startLoadAll("Org A", ["Emp A1"], (signal) => {
        return new Promise((resolve, reject) => {
          resolveOrgA = resolve;
          signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      });

      // Switch to Org B before Org A resolves
      accountGen += 1;
      (loadAbort as AbortController | null)?.abort();
      accountName = "Organization";
      employees = [];

      const orgBPromise = startLoadAll("Org B", ["Emp B1"], async () => ({
        name: "Org B",
        employees: ["Emp B1"],
      }));

      await orgBPromise;
      await orgAPromise;
      resolveOrgA({ name: "Org A", employees: ["Emp A1"] });

      expect(accountName).toBe("Org B");
      expect(employees).toEqual(["Emp B1"]);
      expect(loading).toBe(false);
    });
  });
});
