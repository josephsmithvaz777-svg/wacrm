import { createClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const mergeSchema = z.object({
  primaryId: z.string().uuid(),
  secondaryId: z.string().uuid(),
});

/**
 * POST /api/contacts/merge
 *
 * Merge secondary contact into primary. Moves all relationships
 * (conversations, deals, tags, notes, meta_lead_links, etc.) from
 * secondary → primary, then deletes secondary.
 *
 * Body:
 *   - primaryId: UUID of the contact to keep
 *   - secondaryId: UUID of the contact to merge and delete
 *
 * Returns:
 *   - success: boolean
 *   - primary_id: UUID (on success)
 *   - moved: object with counts of moved entities
 *   - error: string (on failure)
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();

    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const body = await req.json();
    const parsed = mergeSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid input",
          details: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const { primaryId, secondaryId } = parsed.data;

    // Call the merge_contacts Postgres function
    const { data, error } = await supabase.rpc("merge_contacts", {
      p_primary_id: primaryId,
      p_secondary_id: secondaryId,
    });

    if (error) {
      console.error("merge_contacts RPC error:", error);
      return NextResponse.json(
        {
          success: false,
          error: error.message || "Database error",
        },
        { status: 500 }
      );
    }

    // The function returns JSON with { success, ... }
    if (!data || !data.success) {
      return NextResponse.json(
        {
          success: false,
          error: data?.error || "Merge failed",
        },
        { status: 400 }
      );
    }

    return NextResponse.json(data, { status: 200 });
  } catch (err) {
    console.error("Merge contacts API error:", err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Internal server error",
      },
      { status: 500 }
    );
  }
}
