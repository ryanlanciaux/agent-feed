import { randomUUID, createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Schema } from "effect";
import { capabilities, defaultWeights, Preferences, weights, type Capability } from "../src/shared/intelligence.ts";
import { HttpError } from "./db.ts";
import { EMBED_MODEL, embedder, l2, type EmbedFn } from "./embed.ts";

type Provider = {
  type: "ollama" | "openai-compatible" | "transformers";
  baseUrl: string;
  apiKeyEnv?: string;
  remoteFor?: Capability[];
};
const disabled = { provider: "off", model: "" };
const defaults = (): Preferences => ({
  intelligence: {
    embeddings: { provider: "transformers", model: EMBED_MODEL },
    synthesis: process.env.FEED_ASK_MODEL === "off" ? disabled : { provider: "local", model: process.env.FEED_ASK_MODEL || "auto" },
    extraction: disabled, summaries: disabled,
  },
  retrieval: defaultWeights,
});
const invalid = (message: string): never => { throw new HttpError(400, message); };
const isRemote = (p: Provider) => p.type !== "transformers" && !["127.0.0.1", "[::1]", "localhost"].includes(new URL(p.baseUrl).hostname);
function allowed(p: Provider, cap: Capability) {
  if (p.type === "transformers") return cap === "embeddings";
  return !isRemote(p) || p.remoteFor?.includes(cap) === true;
}
const modelName = /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,159}$/;
const digest = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);

export class Intelligence {
  readonly file: string;
  readonly providers = new Map<string, Provider>();
  preferences: Preferences;
  private source: string;
  private readonly raw: Record<string, unknown>;
  constructor(file = process.env.NODE_TEST_CONTEXT ? ":memory:" :
    process.env.FEED_INTELLIGENCE_CONFIG ?? resolve(import.meta.dirname, "../intelligence.local.json")) {
    this.file = file;
    this.source = existsSync(file) ? readFileSync(file, "utf8") : "";
    try { this.raw = this.source ? JSON.parse(this.source) : {}; }
    catch { throw new Error("Invalid JSON in intelligence configuration."); }
    const raw = this.raw;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid("Expected an intelligence configuration object.");
    this.providers.set("transformers", { type: "transformers", baseUrl: "" });
    this.providers.set("local", { type: "ollama", baseUrl: "http://127.0.0.1:11434" });
    for (const [name, value] of Object.entries(raw.providers ?? {})) {
      const p = value as Provider;
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || ["off", "transformers"].includes(name) ||
          !p || !["ollama", "openai-compatible"].includes(p.type) || typeof p.baseUrl !== "string") invalid("Invalid provider.");
      if (Object.keys(p).some(k => !["type", "baseUrl", "apiKeyEnv", "remoteFor"].includes(k))) invalid("Unknown provider field. Use apiKeyEnv for credentials.");
      if (!URL.canParse(p.baseUrl)) invalid("Invalid provider URL.");
      const url = new URL(p.baseUrl);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        invalid("Use an HTTP(S) endpoint without embedded credentials, queries or fragments.");
      if (p.apiKeyEnv !== undefined && (typeof p.apiKeyEnv !== "string" || !/^[A-Z_][A-Z0-9_]*$/.test(p.apiKeyEnv)))
        invalid("Use an environment variable name for apiKeyEnv.");
      if (p.remoteFor !== undefined && (!Array.isArray(p.remoteFor) || !p.remoteFor.every(c => capabilities.includes(c))))
        invalid("remoteFor must list known capabilities.");
      this.providers.set(name, { ...p, baseUrl: url.href.replace(/\/+$/, "") });
    }
    const base = defaults();
    if (isRemote(this.providers.get("local")!)) invalid("Use a separate name for remote providers.");
    this.preferences = this.validate({
      intelligence: { ...base.intelligence, ...Object(raw.intelligence) },
      retrieval: { ...base.retrieval, ...Object(raw.retrieval) },
    });
  }

  validate(input: unknown): Preferences {
    let prefs: Preferences;
    try { prefs = Schema.decodeUnknownSync(Preferences, { onExcessProperty: "error" })(input); }
    catch { return invalid("Invalid model choices or retrieval weights."); }
    for (const key of capabilities) {
      const { provider, model } = prefs.intelligence[key];
      if (provider === "off" && !model) continue;
      const p = this.providers.get(provider);
      if (!p || !allowed(p, key)) return invalid(`Provider not approved for ${key}.`);
      if (!modelName.test(model) || model.includes("/./") || model.endsWith("/.") || model.includes("..") || model.includes("://") ||
          (model === "auto" && (p.type !== "ollama" || key === "embeddings")) ||
          (p.type === "transformers" && !/^[\w.-]+\/[\w.-]+$/.test(model))) invalid(`Invalid model for ${key}.`);
      if (p.type === "ollama" && /cloud/i.test(model)) invalid("Cloud models cannot be routed through Ollama.");
    }
    if (weights.some(k => !Number.isFinite(prefs.retrieval[k]) || prefs.retrieval[k] < 0 || prefs.retrieval[k] > 100) ||
      !(prefs.retrieval.keyword || prefs.retrieval.semantic)) invalid("Use weights from 0 to 100 and enable keyword or semantic search.");
    return prefs;
  }

  save(input: unknown) {
    const prefs = this.validate(input);
    if (this.file === ":memory:") {
      this.preferences = prefs;
      return;
    }
    if ((existsSync(this.file) ? readFileSync(this.file, "utf8") : "") !== this.source)
      throw new HttpError(409, "The provider file changed. Restart the API to load it.");
    const next = JSON.stringify({ ...this.raw, ...prefs }, null, 2) + "\n";
    const tmp = this.file + "." + randomUUID() + ".local.json";
    writeFileSync(tmp, next, { mode: 0o600, flag: "wx" });
    renameSync(tmp, this.file);
    this.source = next;
    this.preferences = prefs;
  }

  describe() {
    return [...this.providers].map(([name, p]) => ({
      name, type: p.type, remote: isRemote(p), capabilities: capabilities.filter(c => allowed(p, c)),
      authenticated: !p.apiKeyEnv || Boolean(process.env[p.apiKeyEnv]),
    }));
  }

  version(cap: Capability) {
    const { provider, model } = this.preferences.intelligence[cap];
    const p = this.providers.get(provider);
    if (!p) return "off";
    if (cap === "embeddings" && process.env.FEED_SKIP_EMBED === "1") return "stub:v1";
    return digest(JSON.stringify([1, p.type, p.baseUrl, model]));
  }

  private async request<T>(p: Provider, path: string, body?: object): Promise<T> {
    const key = p.apiKeyEnv && process.env[p.apiKeyEnv];
    if (p.apiKeyEnv && !key) throw new Error("Missing provider credential.");
    const response = await fetch(p.baseUrl + "/" + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(body ? 90000 : 3000),
      headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error("Provider unavailable.");
    return await response.json() as T;
  }

  private async ollamaModel(p: Provider, name: string, capability: "completion" | "embedding") {
    const candidates = name === "auto"
      ? (await this.request<{models: { name: string }[]}>(p, "api/tags")).models.map(m => m.name)
      : [name];
    for (const model of candidates.slice(0, 20)) {
      if (!modelName.test(model) || /cloud/i.test(model)) continue;
      const info = await this.request<{remote_host?: string; remote_model?: string; capabilities?: string[]; model_info?: object}>(p, "api/show", { model });
      if (info.model_info && !info.remote_host && !info.remote_model && info.capabilities?.includes(capability)) return model;
    }
    throw new Error("No compatible local Ollama model.");
  }

  embeddings(prefs = this.preferences): EmbedFn {
    const choice = prefs.intelligence.embeddings;
    const p = this.providers.get(choice.provider);
    if (!p) return async () => [];
    if (p.type === "transformers" || process.env.FEED_SKIP_EMBED === "1") return embedder(choice.model);
    return async texts => {
      const input = texts.map(t => t.slice(0, 2000) || " ");
      let vectors: number[][];
      if (p.type === "ollama") {
        const model = await this.ollamaModel(p, choice.model, "embedding");
        vectors = (await this.request<{embeddings:number[][]}>(p, "api/embed", { model, input })).embeddings;
      } else {
        const { data } = await this.request<{data: { index:number; embedding:number[] }[]}>(p, "embeddings", { model: choice.model, input });
        vectors = data.sort((a,b) => a.index - b.index).map((v,i) => {
          if (i !== v.index) throw new Error("Missing embedding.");
          return v.embedding;
        });
      }
      if (vectors.length !== input.length) throw new Error("Incomplete batch.");
      return vectors.map(v => {
        if (!Array.isArray(v) || !v.length || v.length !== vectors[0]?.length || !v.every(Number.isFinite)) throw new Error("Invalid vector.");
        return l2(Float32Array.from(v));
      });
    };
  }

  async generate(cap: Exclude<Capability, "embeddings">, system: string, content: string, format: object, prefs = this.preferences) {
    const choice = prefs.intelligence[cap];
    const p = this.providers.get(choice.provider);
    if (!p) throw new Error("Disabled.");
    const messages = [{ role: "system", content: system }, { role: "user", content }];
    if (p.type === "ollama") {
      const model = await this.ollamaModel(p, choice.model, "completion");
      const reply = await this.request<{message: {content: string}}>(p, "api/chat", {
        model, messages, format, stream: false, think: false, keep_alive: "2m",
        options: { temperature: 0, num_predict: 400, num_ctx: 8192 },
      });
      return reply.message.content;
    }
    const reply = await this.request<{choices: {message: { content: string }}[]}>(p, "chat/completions", {
      model: choice.model, messages: [{role: "system", content: system + " Return JSON matching " + JSON.stringify(format)}, messages[1]],
      response_format: { type: "json_object" }, temperature: 0, stream: false,
    });
    return reply.choices[0]!.message.content;
  }
}
