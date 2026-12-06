import { ObjectId } from "mongodb";
import { DB_NAME } from "@/lib/database";
import {
  ADMIN_SESSION_COOKIE,
  readSession,
  type SessionPayload,
} from "@/lib/admin-auth";
import clientPromise from "@/lib/mongodb";

export type AuthenticatedSession = SessionPayload;

type StaffUserDocument = {
  _id: ObjectId;
  email: string;
  role: "manager" | "salesperson";
  status: "active" | "disabled";
  sessionVersion?: number;
};

export async function resolveAuthenticatedSession(
  token: string | undefined,
): Promise<AuthenticatedSession | null> {
  const session = readSession(token);

  if (!session) return null;

  // The environment-configured admin remains the permanent recovery account.
  if (session.source === "env-admin") return session;

  try {
    const client = await clientPromise();
    const user = await client
      .db(DB_NAME)
      .collection<StaffUserDocument>("users")
      .findOne({
        _id: new ObjectId(session.userId),
        email: session.email,
        role: session.role,
        status: "active",
      });

    if (!user) return null;

    const currentVersion = Number.isSafeInteger(user.sessionVersion)
      ? user.sessionVersion!
      : 0;

    if (currentVersion !== session.sessionVersion) return null;

    return session;
  } catch (error) {
    console.error("Could not resolve authenticated staff session:", error);
    return null;
  }
}

export async function resolveRequestSession(
  request: Request & {
    cookies?: { get(name: string): { value: string } | undefined };
  },
): Promise<AuthenticatedSession | null> {
  const token = request.cookies?.get(ADMIN_SESSION_COOKIE)?.value;

  return resolveAuthenticatedSession(token);
}

export function hasRole(
  session: AuthenticatedSession | null,
  roles: readonly ("admin" | "manager" | "salesperson")[],
): boolean {
  return !!session && roles.includes(session.role);
}
