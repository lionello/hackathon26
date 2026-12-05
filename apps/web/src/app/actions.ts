"use server";

import {
  addWatchItem as insertWatchItem,
  enqueueWarmUserJob,
  getUser,
  removeWatchItem as deleteWatchItem,
  saveOnboarding as storeOnboarding,
  sendTestEmail,
  setUserEmail,
  updateWatchItem as renameWatchItem
} from "@flyer-watch/core";
import { revalidatePath } from "next/cache";
import { requireSession } from "./session";

export async function addWatchItem(formData: FormData): Promise<void> {
  const session = await requireSession();
  const query = String(formData.get("query") ?? "").trim();
  if (!query) return;
  insertWatchItem(session.userId, query);
  enqueueWarmUserJob(session.userId);
  revalidatePath("/");
}

export async function removeWatchItem(formData: FormData): Promise<void> {
  const session = await requireSession();
  const id = String(formData.get("id") ?? "");
  deleteWatchItem(session.userId, id);
  enqueueWarmUserJob(session.userId);
  revalidatePath("/");
  revalidatePath("/settings");
}

export async function updateWatchItem(formData: FormData): Promise<void> {
  const session = await requireSession();
  const id = String(formData.get("id") ?? "");
  const query = String(formData.get("query") ?? "").trim();
  if (!id || !query) return;
  renameWatchItem(session.userId, id, query);
  enqueueWarmUserJob(session.userId);
  revalidatePath("/");
}

export async function saveOnboarding(formData: FormData): Promise<void> {
  const session = await requireSession();
  storeOnboarding(session.userId, {
    postalCode: String(formData.get("postalCode") ?? "V6B 1A1").trim(),
    wholeFoodsStore: String(formData.get("wholeFoodsStore") ?? "10244").trim(),
    sungivenStore: String(formData.get("sungivenStore") ?? "vancouver").trim()
  });
  enqueueWarmUserJob(session.userId);
  revalidatePath("/");
  revalidatePath("/settings");
}

export async function saveEmailAddress(formData: FormData): Promise<void> {
  const session = await requireSession();
  const email = String(formData.get("email") ?? "").trim();
  if (!email || !email.includes("@")) {
    return;
  }
  setUserEmail(session.userId, email);
  revalidatePath("/");
  revalidatePath("/settings");
}

export async function triggerFetchForCurrentUser(): Promise<void> {
  const session = await requireSession();
  enqueueWarmUserJob(session.userId);
  revalidatePath("/");
  revalidatePath("/admin");
}

export async function sendTestEmailForCurrentUser(): Promise<void> {
  const session = await requireSession();
  const user = getUser(session.userId);
  if (!user) {
    return;
  }
  await sendTestEmail(user);
  revalidatePath("/settings");
}
