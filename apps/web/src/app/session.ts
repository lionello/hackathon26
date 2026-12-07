import { getUser, sessionCookieName, verifySession, type Session } from "@flyer-watch/core";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export async function getSession(): Promise<Session | null> {
  const jar = await cookies();
  const session = verifySession(jar.get(sessionCookieName)?.value);
  // A validly signed cookie can outlive its user (e.g. a database reset); treat that as signed out.
  return session && getUser(session.userId) ? session : null;
}

export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) {
    redirect("/auth/login");
  }
  return session;
}
