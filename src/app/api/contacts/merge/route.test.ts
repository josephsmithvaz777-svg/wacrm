import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "./route";
import { NextRequest } from "next/server";

// Mock Supabase client
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(() => ({
    auth: {
      getSession: vi.fn(),
    },
    rpc: vi.fn(),
  })),
}));

describe("/api/contacts/merge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return 401 when not authenticated", async () => {
    const { createClient } = await import("@/lib/supabase/server");
    const mockSupabase = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      },
      rpc: vi.fn(),
    };
    vi.mocked(createClient).mockResolvedValue(mockSupabase as never);

    const req = new NextRequest("http://localhost/api/contacts/merge", {
      method: "POST",
      body: JSON.stringify({
        primaryId: "00000000-0000-0000-0000-000000000001",
        secondaryId: "00000000-0000-0000-0000-000000000002",
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(401);
    expect(data.success).toBe(false);
    expect(data.error).toBe("Unauthorized");
  });

  it("should return 400 for invalid input", async () => {
    const { createClient } = await import("@/lib/supabase/server");
    const mockSupabase = {
      auth: {
        getSession: vi
          .fn()
          .mockResolvedValue({ data: { session: { user: { id: "user1" } } } }),
      },
      rpc: vi.fn(),
    };
    vi.mocked(createClient).mockResolvedValue(mockSupabase as never);

    const req = new NextRequest("http://localhost/api/contacts/merge", {
      method: "POST",
      body: JSON.stringify({
        primaryId: "not-a-uuid",
        secondaryId: "also-not-a-uuid",
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data.success).toBe(false);
    expect(data.error).toBe("Invalid input");
  });

  it("should call merge_contacts RPC and return result on success", async () => {
    const { createClient } = await import("@/lib/supabase/server");
    const mockRpcResult = {
      success: true,
      primary_id: "00000000-0000-0000-0000-000000000001",
      secondary_id: "00000000-0000-0000-0000-000000000002",
      moved: {
        conversations: 2,
        deals: 1,
        notes: 3,
        tags: 1,
        custom_values: 0,
        meta_lead_links: 1,
        lead_tasks: 0,
        lead_imports: 0,
      },
    };

    const mockSupabase = {
      auth: {
        getSession: vi
          .fn()
          .mockResolvedValue({ data: { session: { user: { id: "user1" } } } }),
      },
      rpc: vi.fn().mockResolvedValue({ data: mockRpcResult, error: null }),
    };
    vi.mocked(createClient).mockResolvedValue(mockSupabase as never);

    const req = new NextRequest("http://localhost/api/contacts/merge", {
      method: "POST",
      body: JSON.stringify({
        primaryId: "00000000-0000-0000-0000-000000000001",
        secondaryId: "00000000-0000-0000-0000-000000000002",
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.moved.conversations).toBe(2);
    expect(data.moved.deals).toBe(1);
    expect(mockSupabase.rpc).toHaveBeenCalledWith("merge_contacts", {
      p_primary_id: "00000000-0000-0000-0000-000000000001",
      p_secondary_id: "00000000-0000-0000-0000-000000000002",
    });
  });

  it("should return error when RPC fails", async () => {
    const { createClient } = await import("@/lib/supabase/server");
    const mockSupabase = {
      auth: {
        getSession: vi
          .fn()
          .mockResolvedValue({ data: { session: { user: { id: "user1" } } } }),
      },
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { message: "Database error" },
      }),
    };
    vi.mocked(createClient).mockResolvedValue(mockSupabase as never);

    const req = new NextRequest("http://localhost/api/contacts/merge", {
      method: "POST",
      body: JSON.stringify({
        primaryId: "00000000-0000-0000-0000-000000000001",
        secondaryId: "00000000-0000-0000-0000-000000000002",
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(500);
    expect(data.success).toBe(false);
    expect(data.error).toBe("Database error");
  });

  it("should return 400 when merge function reports failure", async () => {
    const { createClient } = await import("@/lib/supabase/server");
    const mockRpcResult = {
      success: false,
      error: "Cannot merge contact with itself",
    };

    const mockSupabase = {
      auth: {
        getSession: vi
          .fn()
          .mockResolvedValue({ data: { session: { user: { id: "user1" } } } }),
      },
      rpc: vi.fn().mockResolvedValue({ data: mockRpcResult, error: null }),
    };
    vi.mocked(createClient).mockResolvedValue(mockSupabase as never);

    const req = new NextRequest("http://localhost/api/contacts/merge", {
      method: "POST",
      body: JSON.stringify({
        primaryId: "00000000-0000-0000-0000-000000000001",
        secondaryId: "00000000-0000-0000-0000-000000000001",
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data.success).toBe(false);
    expect(data.error).toBe("Cannot merge contact with itself");
  });
});
