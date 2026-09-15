import { describe, expect, it } from "vitest";
import { checkTenantPin, tenantMatchesPin } from "@/lib/cloud/tenant-pin";

const T1 = "11111111-1111-1111-1111-111111111111";
const T2 = "22222222-2222-2222-2222-222222222222";
const S1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const S2 = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

describe("azure directory pinning", () => {
  it("pins the tenant and subscription on first save", () => {
    const res = checkTenantPin({ tenantId: null, subscriptionId: null }, { tenantId: T1, subscriptionId: S1 });
    expect(res).toMatchObject({ ok: true, changed: false, pin: { tenantId: T1, subscriptionId: S1 } });
  });

  it("allows re-saving the same directory, ignoring case and spacing", () => {
    const res = checkTenantPin({ tenantId: T1, subscriptionId: S1 }, { tenantId: ` ${T1.toUpperCase()} ` });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.pin.subscriptionId).toBe(S1);
  });

  it("blocks a different tenant unless the change is confirmed", () => {
    const blocked = checkTenantPin({ tenantId: T1, subscriptionId: S1 }, { tenantId: T2 });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.message).toContain("pinned to a different");

    const allowed = checkTenantPin({ tenantId: T1, subscriptionId: S1 }, { tenantId: T2 }, { allowChange: true });
    expect(allowed).toMatchObject({ ok: true, changed: true, pin: { tenantId: T2 } });
  });

  it("blocks a subscription move too", () => {
    expect(checkTenantPin({ tenantId: T1, subscriptionId: S1 }, { subscriptionId: S2 }).ok).toBe(false);
  });

  it("keeps the pin when a partial edit omits the tenant", () => {
    const res = checkTenantPin({ tenantId: T1, subscriptionId: S1 }, { subscriptionId: S1 });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.pin.tenantId).toBe(T1);
  });

  it("verifies stored credentials against the pin", () => {
    expect(tenantMatchesPin({ tenantId: T1, subscriptionId: S1 }, { tenantId: T1 })).toBe(true);
    expect(tenantMatchesPin({ tenantId: T1, subscriptionId: S1 }, { tenantId: T2 })).toBe(false);
    expect(tenantMatchesPin({ tenantId: null, subscriptionId: null }, { tenantId: T2 })).toBe(true);
  });
});
