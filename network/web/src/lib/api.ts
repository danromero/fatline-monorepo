import type { Store } from "./store.ts";

/** The network answered, and refused: its status, its code (docs/NETWORK.md, Errors), and its words. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, body: unknown) {
    const fields = typeof body === "object" && body ? (body as { message?: unknown; code?: unknown }) : {};
    super(typeof fields.message === "string" ? fields.message : `The network answered ${status}.`);
    this.status = status;
    this.code = typeof fields.code === "string" ? fields.code : "";
  }
}

/** The network couldn't be reached at all. */
export class Offline extends Error {
  constructor() {
    super("You're offline.");
  }
}

/** A read, and whether the network answered it just now or it's what this computer kept. */
export interface Read<T> {
  data: T;
  live: boolean;
}

type Send = (path: string, init: RequestInit) => Promise<Response>;

/**
 * What this app can show, sent on every request (docs/NETWORK.md, Feedback): replies from feedback,
 * the admin's, which nobody signed. A network leaves them out for an app that doesn't say so.
 */
export const FEATURES = "feedback-replies";

/**
 * Talks to this page's own network. Reads are kept with the version tag the network gave them, so
 * asking again costs one small answer ("nothing new"), and a read with no connection gives what was
 * kept. Everything is same-origin: the app is served by the network it reads.
 */
export class Api {
  token: string | undefined;
  private readonly store: Store;
  private readonly send: Send;

  constructor(store: Store, send: Send = (path, init) => fetch(`/api/v1${path}`, init)) {
    this.store = store;
    this.send = send;
  }

  /** Any request. Answers the status too, since signing in means something different at 200 and 202. */
  async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T; etag: string | null }> {
    // Bytes go as they are: a signed message, or a picture, with the type its caller names.
    const raw = body instanceof Uint8Array || (typeof Blob !== "undefined" && body instanceof Blob);
    let response: Response;
    try {
      response = await this.send(path, {
        method,
        cache: "no-store",
        headers: {
          "fatline-features": FEATURES,
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}), ...(body === undefined || raw ? {} : { "content-type": "application/json" }), ...headers,
        },
        ...(body === undefined ? {} : { body: raw ? (body as BodyInit) : JSON.stringify(body) }),
      });
    } catch {
      throw new Offline();
    }
    const text = response.status === 204 || response.status === 304 ? "" : await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (response.status >= 400) throw new ApiError(response.status, data);
    return { status: response.status, data: data as T, etag: response.headers.get("etag") };
  }

  /** What this computer kept of a read, if anything. */
  async kept<T>(path: string): Promise<T | undefined> {
    return (await this.store.get<{ data: T }>(`read:${path}`))?.data;
  }

  /** A GET, asked with the kept answer's tag. Offline, the kept answer; with none kept, Offline is thrown. */
  async read<T>(path: string): Promise<Read<T>> {
    const kept = await this.store.get<{ etag: string | null; data: T }>(`read:${path}`);
    try {
      const answer = await this.request<T>("GET", path, undefined, kept?.etag ? { "if-none-match": kept.etag } : {});
      if (answer.status === 304 && kept) return { data: kept.data, live: true };
      await this.store.set(`read:${path}`, { etag: answer.etag, data: answer.data });
      return { data: answer.data, live: true };
    } catch (error) {
      if (error instanceof Offline && kept) return { data: kept.data, live: false };
      throw error;
    }
  }
}
