// One toast at a time: the newest replaces the current one. 6 s by default, 30 s for proposals.
// Rendered by components/toast.tsx above the dock (orb column) or above the floating caption / composer.
import { useSyncExternalStore } from "react";

export type ToastAction = { label: string; kind: "undo" | "show" | "plain"; run: () => void };
export type Toast = { id: number; who?: string; text: string; action?: ToastAction; duration: number; tone?: "error" };

let current: Toast | null = null;
let n = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function showToast(t: Omit<Toast, "id" | "duration"> & { duration?: number }) {
  clearTimeout(timer);
  current = { ...t, id: ++n, duration: t.duration ?? 6000 };
  const id = current.id;
  timer = setTimeout(() => dismissToast(id), current.duration);
  emit();
  return id;
}

export function dismissToast(id?: number) {
  if (id !== undefined && current?.id !== id) return;
  clearTimeout(timer);
  current = null;
  emit();
}

export function useToast(): Toast | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => current,
    () => current,
  );
}
