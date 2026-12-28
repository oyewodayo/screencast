// src/utils/deliverProfileStore.ts
//
// Lightweight store for the active Deliver mastering codec profile (e.g. default MP4 H.264,
// H.265 10-bit, Apple ProRes 422 HQ 10-bit, ProRes 4444 12-bit Alpha, Avid DNxHR HQX 10-bit).

let selectedDeliverProfileId: string | null = null;

export function setSelectedDeliverProfileId(id: string | null): void {
  selectedDeliverProfileId = id && id !== "default-mp4" ? id : null;
}

export function getSelectedDeliverProfileId(): string | null {
  return selectedDeliverProfileId;
}
