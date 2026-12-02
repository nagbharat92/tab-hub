export const SCREENSHOT_STATUS_PREFIX = "screenshot:status:";

export interface ScreenshotState {
  state: "pending" | "captured" | "failed" | "blocked";
  updatedAt: number;
  error?: string;
}
