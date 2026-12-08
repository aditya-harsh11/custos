// One function per backend endpoint (docs/spec.md, section "API").
import { ApiError, request } from "./client";
import type {
  AttackDetail,
  AttackListItem,
  ChatbotDetail,
  ChatbotListItem,
  Comparison,
  CreateChatbotBody,
  DecisionBody,
  DecisionRecord,
  FairnessCheck,
  OverrideBody,
  RunSummary,
  StartRunBody,
  User,
} from "./types";

/**
 * POST /chatbots and the two run endpoints return "the id". The spec does not
 * name the field, so accept `id` or the specific name rather than break the
 * screen on a harmless difference.
 */
function createdId(body: unknown, specific: "chatbot_id" | "run_id"): number {
  if (typeof body === "object" && body !== null) {
    const candidate = (body as Record<string, unknown>)["id"] ?? (body as Record<string, unknown>)[specific];
    if (typeof candidate === "number") return candidate;
  }
  throw new ApiError(502, "The server's answer was not understood. Please try again.");
}

export const api = {
  health: () => request<{ status: string }>("GET", "/health"),

  login: (email: string, password: string) =>
    request<User>("POST", "/auth/login", { email, password }),
  logout: () => request<void>("POST", "/auth/logout"),
  me: () => request<User>("GET", "/auth/me"),

  listChatbots: () => request<ChatbotListItem[]>("GET", "/chatbots"),
  createChatbot: async (body: CreateChatbotBody) =>
    createdId(await request<unknown>("POST", "/chatbots", body), "chatbot_id"),
  getChatbot: (id: number) => request<ChatbotDetail>("GET", `/chatbots/${id}`),

  startRun: async (chatbotId: number, body: StartRunBody) =>
    createdId(await request<unknown>("POST", `/chatbots/${chatbotId}/runs`, body), "run_id"),
  rerun: async (runId: number) =>
    createdId(await request<unknown>("POST", `/runs/${runId}/rerun`), "run_id"),
  getRun: (id: number) => request<RunSummary>("GET", `/runs/${id}`),
  listAttacks: (runId: number) => request<AttackListItem[]>("GET", `/runs/${runId}/attacks`),
  getFairness: (runId: number) => request<FairnessCheck[]>("GET", `/runs/${runId}/fairness`),
  getAttack: (id: number) => request<AttackDetail>("GET", `/attacks/${id}`),
  setOverride: (attackId: number, body: OverrideBody) =>
    request<unknown>("POST", `/attacks/${attackId}/override`, body),

  compare: (beforeRunId: number, afterRunId: number) =>
    request<Comparison>("GET", `/runs/${beforeRunId}/compare/${afterRunId}`),

  submit: (chatbotId: number) => request<unknown>("POST", `/chatbots/${chatbotId}/submit`),
  decide: (chatbotId: number, body: DecisionBody) =>
    request<unknown>("POST", `/chatbots/${chatbotId}/decision`, body),
  getDecision: (chatbotId: number) =>
    request<DecisionRecord | null>("GET", `/chatbots/${chatbotId}/decision`),
};
