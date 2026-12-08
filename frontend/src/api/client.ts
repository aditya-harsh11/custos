// A small fetch wrapper. Every failure becomes an ApiError whose message is
// written for a person, so a screen can show it as is (docs/spec.md: every
// screen shows a plain-language message when a request fails).

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;

/** Called when a request other than sign-in comes back 401 (the session ended). */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorized = handler;
}

const FALLBACK_MESSAGES: Record<number, string> = {
  401: "Please sign in again.",
  403: "You do not have permission to do that.",
  404: "We could not find that.",
  409: "That cannot be done right now.",
  422: "Please check what you entered and try again.",
  429: "Too many requests. Please wait a little and try again.",
};

function messageFor(status: number, body: unknown): string {
  const detail =
    typeof body === "object" && body !== null && "detail" in body
      ? (body as { detail: unknown }).detail
      : undefined;
  if (typeof detail === "string" && detail.trim() !== "") return detail;
  // FastAPI validation errors arrive as a list of { msg } objects.
  if (Array.isArray(detail)) {
    const first = detail.find(
      (d): d is { msg: string } =>
        typeof d === "object" && d !== null && typeof (d as { msg?: unknown }).msg === "string",
    );
    if (first) return `Please check what you entered: ${first.msg}`;
  }
  if (status >= 500) return "The server had a problem. Please try again in a moment.";
  return FALLBACK_MESSAGES[status] ?? "Something went wrong. Please try again.";
}

export async function request<T>(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  // The spec says every POST must have Content-Type: application/json, and
  // that the frontend sends {} when there is nothing to send.
  const sendsJson = method === "POST";
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: sendsJson ? { "Content-Type": "application/json" } : undefined,
      body: sendsJson ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch {
    throw new ApiError(0, "Cannot reach the Custos server. Check your connection and try again.");
  }

  let payload: unknown;
  const text = await response.text();
  if (text !== "") {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
  }

  if (!response.ok) {
    if (response.status === 401 && path !== "/auth/login") onUnauthorized?.();
    throw new ApiError(response.status, messageFor(response.status, payload));
  }
  return payload as T;
}
