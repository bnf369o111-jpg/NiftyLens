import { create } from "zustand";
import type { Feature } from "@/lib/plans";

interface UpgradeModalState {
  open: boolean;
  feature: Feature | null;
  show: (feature?: Feature | null) => void;
  close: () => void;
}

export const useUpgradeModal = create<UpgradeModalState>((set) => ({
  open: false,
  feature: null,
  show: (feature = null) => set({ open: true, feature }),
  close: () => set({ open: false }),
}));
