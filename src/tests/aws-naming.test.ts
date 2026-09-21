import { describe, expect, it } from "vitest";
import { candidateNames, validateName } from "@/lib/cloud/naming";
import { pickAvailableName } from "@/lib/cloud/naming.server";

describe("S3 bucket naming", () => {
  it("produces deterministic, valid, globally-scoped candidates", () => {
    const a = candidateNames("s3-bucket", "delta-orders", "acct:orders", 4);
    const b = candidateNames("s3-bucket", "delta-orders", "acct:orders", 4);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(a.length);
    for (const name of a) expect(validateName("s3-bucket", name).ok).toBe(true);
  });

  it("separates two workspaces asking for the same project", () => {
    const one = candidateNames("s3-bucket", "delta-orders", "workspace-1", 1)[0];
    const two = candidateNames("s3-bucket", "delta-orders", "workspace-2", 1)[0];
    expect(one).not.toBe(two);
  });

  it("rejects names AWS would refuse", () => {
    expect(validateName("s3-bucket", "My_Bucket").ok).toBe(false);
    expect(validateName("s3-bucket", "ab").ok).toBe(false);
    expect(validateName("s3-bucket", "-lead").ok).toBe(false);
  });

  it("walks to the next candidate when a name is taken", async () => {
    const taken = new Set(candidateNames("s3-bucket", "delta-orders", "seed", 3).slice(0, 2));
    const picked = await pickAvailableName("s3-bucket", "delta-orders", "seed", async (name) =>
      taken.has(name) ? { available: false, reason: "the name is taken by another account" } : { available: true },
    );
    expect(picked.available).toBe(true);
    expect(taken.has(picked.name)).toBe(false);
    expect(picked.tried.length).toBe(3);
  });

  it("reports the provider reason when nothing is free", async () => {
    const picked = await pickAvailableName("s3-bucket", "delta-orders", "seed", async () => ({
      available: false,
      reason: "the name is taken by another account",
    }));
    expect(picked.available).toBe(false);
    expect(picked.reason).toContain("taken");
  });
});
