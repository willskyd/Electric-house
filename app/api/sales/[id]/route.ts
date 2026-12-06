import { DB_NAME as ELECTRIC_HOUSE_DB } from "@/lib/database";
import type { Document } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";

const DB_NAME = ELECTRIC_HOUSE_DB;
const COLLECTION = "sales";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type SaleDocument = Document & { _id: string; requestHash?: string };

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const authSession = await resolveRequestSession(request);
    if (!authSession) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(authSession, ["admin", "manager", "salesperson"])) {
      return NextResponse.json({ message: "Access denied" }, { status: 403 });
    }

    const { id } = await params;
    if (!UUID_PATTERN.test(id)) {
      return NextResponse.json({ message: "Invalid sale reference" }, { status: 400 });
    }

    const client = await clientPromise();
    const sale = await client.db(DB_NAME).collection<SaleDocument>(COLLECTION)
      .findOne({
        _id: id,
        ...(authSession.role === "salesperson" ? { createdByUserId: authSession.userId } : {}),
      }, { projection: { requestHash: 0 } });
    if (!sale) {
      return NextResponse.json({ message: "Sale not found" }, { status: 404 });
    }

    const { _id, ...publicSale } = sale;
    return NextResponse.json(publicSale);
  } catch (error) {
    console.error("Failed to load POS sale:", error);
    return NextResponse.json({ message: "Sale receipt is unavailable" }, { status: 500 });
  }
}
